/**
 * src/ts/apps/terminal/terminal-shell.ts
 * POSIX-inspired shell tokenizer, command-list splitter, variable/command expander, and globbing.
 */

export type ShellOperator = '&&' | '||' | ';' | '|' | '<' | '>' | '>>' | '2>' | '2>>' | '2>&1';

export interface ShellTokenPart {
    text: string;
    quote: 'none' | 'single' | 'double' | 'escaped';
}

export type ShellToken =
    { kind: 'operator'; op: ShellOperator } | { kind: 'word'; parts: ShellTokenPart[] };

export interface CommandListEntry {
    connector: 'start' | ';' | '&&' | '||';
    tokens: ShellToken[];
}

export interface ExpandedWord {
    value: string;
    globSegments: Array<{ text: string; isGlob: boolean }>;
    hasGlob: boolean;
}

export interface ParsedRedirection {
    argv: ExpandedWord[];
    inputPath?: string;
    outputPath?: string;
    append?: boolean;
    stderrPath?: string;
    stderrAppend?: boolean;
    stderrToStdout?: boolean;
    error?: string;
}

const DOUBLE_QUOTE_ESCAPABLES = new Set(['"', '\\', '$', '`']);

function pushPart(parts: ShellTokenPart[], text: string, quote: ShellTokenPart['quote']): void {
    if (!text) return;
    const last = parts[parts.length - 1];
    if (last && last.quote === quote) {
        last.text += text;
    } else {
        parts.push({ text, quote });
    }
}

/**
 * Scan a balanced $(...) command substitution starting at index `start` (pointing at '$').
 * Returns the full `$(...)` text and the next index after the closing ')'.
 */
function scanCommandSubstitution(
    input: string,
    start: number
): { text: string; endIndex: number; closed: boolean } {
    let depth = 0;
    let quote: 'single' | 'double' | null = null;
    let i = start + 2; // skip '$('

    while (i < input.length) {
        const ch = input[i] ?? '';

        if (quote === 'single') {
            if (ch === "'") quote = null;
            i++;
            continue;
        }

        if (ch === '\\' && i + 1 < input.length) {
            i += 2;
            continue;
        }

        if (quote === 'double') {
            if (ch === '"') quote = null;
            else if (ch === '$' && input[i + 1] === '(') {
                const nested = scanCommandSubstitution(input, i);
                i = nested.endIndex;
                continue;
            }
            i++;
            continue;
        }

        if (ch === "'") {
            quote = 'single';
            i++;
            continue;
        }
        if (ch === '"') {
            quote = 'double';
            i++;
            continue;
        }
        if (ch === '$' && input[i + 1] === '(') {
            depth++;
            i += 2;
            continue;
        }
        if (ch === '(') {
            depth++;
            i++;
            continue;
        }
        if (ch === ')') {
            if (depth === 0) {
                return { text: input.slice(start, i + 1), endIndex: i + 1, closed: true };
            }
            depth--;
            i++;
            continue;
        }
        i++;
    }

    return { text: input.slice(start), endIndex: input.length, closed: false };
}

/**
 * Tokenize a raw shell command line into words (with per-segment quote metadata) and operators.
 */
export function tokenizeShell(input: string): { tokens: ShellToken[]; error?: string } {
    const tokens: ShellToken[] = [];
    let parts: ShellTokenPart[] = [];
    let hasWord = false;
    let quote: 'single' | 'double' | null = null;

    const flushWord = (): void => {
        if (hasWord) {
            tokens.push({ kind: 'word', parts });
            parts = [];
            hasWord = false;
        }
    };

    let i = 0;
    while (i < input.length) {
        const ch = input[i] ?? '';

        if (quote === 'single') {
            if (ch === "'") {
                quote = null;
            } else {
                pushPart(parts, ch, 'single');
            }
            i++;
            continue;
        }

        if (quote === 'double') {
            if (ch === '"') {
                quote = null;
                i++;
                continue;
            }
            if (ch === '\\' && i + 1 < input.length) {
                const next = input[i + 1] ?? '';
                if (DOUBLE_QUOTE_ESCAPABLES.has(next)) {
                    pushPart(parts, next, 'escaped');
                } else {
                    pushPart(parts, `\\${next}`, 'double');
                }
                i += 2;
                continue;
            }
            if (ch === '$' && input[i + 1] === '(') {
                const sub = scanCommandSubstitution(input, i);
                if (!sub.closed) {
                    return { tokens: [], error: 'Syntaxfehler: nicht geschlossenes $(...)' };
                }
                pushPart(parts, sub.text, 'double');
                i = sub.endIndex;
                continue;
            }
            pushPart(parts, ch, 'double');
            i++;
            continue;
        }

        // Unquoted context
        if (ch === '#') {
            // Treat '#' as comment only at word boundary (start of line or after whitespace/operator)
            if (!hasWord) break;
        }

        if (ch === '\\') {
            if (i + 1 < input.length) {
                hasWord = true;
                pushPart(parts, input[i + 1] ?? '', 'escaped');
                i += 2;
            } else {
                hasWord = true;
                pushPart(parts, '\\', 'escaped');
                i++;
            }
            continue;
        }

        if (ch === "'") {
            quote = 'single';
            hasWord = true;
            i++;
            continue;
        }

        if (ch === '"') {
            quote = 'double';
            hasWord = true;
            i++;
            continue;
        }

        if (ch === '$' && input[i + 1] === '(') {
            const sub = scanCommandSubstitution(input, i);
            if (!sub.closed) {
                return { tokens: [], error: 'Syntaxfehler: nicht geschlossenes $(...)' };
            }
            hasWord = true;
            pushPart(parts, sub.text, 'none');
            i = sub.endIndex;
            continue;
        }

        // Stderr redirection operators when starting a fresh token: 2>&1, 2>>, 2>
        if (!hasWord && ch === '2' && input[i + 1] === '>') {
            if (input.slice(i, i + 4) === '2>&1') {
                tokens.push({ kind: 'operator', op: '2>&1' });
                i += 4;
                continue;
            }
            if (input[i + 2] === '>') {
                tokens.push({ kind: 'operator', op: '2>>' });
                i += 3;
                continue;
            }
            tokens.push({ kind: 'operator', op: '2>' });
            i += 2;
            continue;
        }

        // Multi-character operators: &&, ||, >>
        if (ch === '&' && input[i + 1] === '&') {
            flushWord();
            tokens.push({ kind: 'operator', op: '&&' });
            i += 2;
            continue;
        }
        if (ch === '|' && input[i + 1] === '|') {
            flushWord();
            tokens.push({ kind: 'operator', op: '||' });
            i += 2;
            continue;
        }
        if (ch === '>' && input[i + 1] === '>') {
            flushWord();
            tokens.push({ kind: 'operator', op: '>>' });
            i += 2;
            continue;
        }

        // Single-character operators: ;, |, <, >
        if (ch === ';' || ch === '|' || ch === '<' || ch === '>') {
            flushWord();
            tokens.push({ kind: 'operator', op: ch });
            i++;
            continue;
        }

        if (/\s/.test(ch)) {
            flushWord();
            i++;
            continue;
        }

        hasWord = true;
        pushPart(parts, ch, 'none');
        i++;
    }

    if (quote !== null) {
        return { tokens: [], error: 'Syntaxfehler: nicht geschlossenes Anführungszeichen' };
    }

    flushWord();
    return { tokens };
}

/**
 * Split a flat token stream into chained pipeline entries separated by `;`, `&&`, or `||`.
 */
export function splitCommandList(tokens: ShellToken[]): {
    entries: CommandListEntry[];
    error?: string;
} {
    const entries: CommandListEntry[] = [];
    let current: ShellToken[] = [];
    let connector: CommandListEntry['connector'] = 'start';

    for (const token of tokens) {
        if (
            token.kind === 'operator' &&
            (token.op === ';' || token.op === '&&' || token.op === '||')
        ) {
            if (current.length === 0) {
                return { entries: [], error: `Syntaxfehler bei unerwartetem Token '${token.op}'` };
            }
            entries.push({ connector, tokens: current });
            current = [];
            connector = token.op;
        } else {
            current.push(token);
        }
    }

    if (current.length > 0) {
        entries.push({ connector, tokens: current });
    } else if (connector === '&&' || connector === '||') {
        return { entries: [], error: `Syntaxfehler: fehlender Befehl nach '${connector}'` };
    }

    return { entries };
}

/**
 * Split a single command-list entry by pipe `|`.
 */
export function splitPipeline(tokens: ShellToken[]): ShellToken[][] {
    const segments: ShellToken[][] = [];
    let current: ShellToken[] = [];

    for (const token of tokens) {
        if (token.kind === 'operator' && token.op === '|') {
            if (current.length === 0) return [];
            segments.push(current);
            current = [];
        } else {
            current.push(token);
        }
    }

    if (current.length === 0) return [];
    segments.push(current);
    return segments;
}

/**
 * Expand `$VAR`, `${VAR}`, `$?`, and `$(cmd)` inside a non-single-quoted string.
 */
function expandString(
    text: string,
    env: Record<string, string>,
    lastExitCode: number,
    runSubcommand?: (cmd: string) => string
): string {
    let out = '';
    let i = 0;

    while (i < text.length) {
        const ch = text[i] ?? '';
        if (ch !== '$') {
            out += ch;
            i++;
            continue;
        }

        const next = text[i + 1];
        if (next === undefined) {
            out += '$';
            i++;
            continue;
        }

        // Command substitution $(...)
        if (next === '(') {
            const sub = scanCommandSubstitution(text, i);
            if (sub.closed && runSubcommand) {
                const inner = sub.text.slice(2, -1);
                const result = runSubcommand(inner).replace(/\r?\n+$/, '');
                out += result;
                i = sub.endIndex;
                continue;
            }
            out += sub.text;
            i = sub.endIndex;
            continue;
        }

        // Exit code $?
        if (next === '?') {
            out += String(lastExitCode);
            i += 2;
            continue;
        }

        // Braced variable ${VAR} or ${?}
        if (next === '{') {
            const closeIdx = text.indexOf('}', i + 2);
            if (closeIdx > i + 2) {
                const name = text.slice(i + 2, closeIdx);
                if (name === '?') {
                    out += String(lastExitCode);
                } else if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
                    out += env[name] ?? '';
                } else {
                    out += text.slice(i, closeIdx + 1);
                }
                i = closeIdx + 1;
                continue;
            }
        }

        // Bare variable $VAR
        if (/[A-Za-z_]/.test(next)) {
            let j = i + 2;
            while (j < text.length && /[A-Za-z0-9_]/.test(text[j] ?? '')) j++;
            const name = text.slice(i + 1, j);
            out += env[name] ?? '';
            i = j;
            continue;
        }

        out += '$';
        i++;
    }

    return out;
}

/**
 * Expand all parts of a word token, keeping track of unquoted glob wildcards (`*`, `?`).
 */
export function expandWord(
    parts: ShellTokenPart[],
    env: Record<string, string>,
    lastExitCode: number,
    runSubcommand?: (cmd: string) => string
): ExpandedWord {
    let value = '';
    const globSegments: Array<{ text: string; isGlob: boolean }> = [];
    let hasGlob = false;

    for (const part of parts) {
        if (part.quote === 'single' || part.quote === 'escaped') {
            value += part.text;
            globSegments.push({ text: part.text, isGlob: false });
            continue;
        }

        const expanded = expandString(part.text, env, lastExitCode, runSubcommand);
        value += expanded;

        if (part.quote === 'none') {
            const containsWildcard = expanded.includes('*') || expanded.includes('?');
            if (containsWildcard) hasGlob = true;
            globSegments.push({ text: expanded, isGlob: true });
        } else {
            globSegments.push({ text: expanded, isGlob: false });
        }
    }

    return { value, globSegments, hasGlob };
}

/**
 * Parse redirection operators in a single pipeline segment and expand word tokens.
 */
export function parseSegmentRedirection(
    tokens: ShellToken[],
    env: Record<string, string>,
    lastExitCode: number,
    runSubcommand?: (cmd: string) => string
): ParsedRedirection {
    const argv: ExpandedWord[] = [];
    let inputPath: string | undefined;
    let outputPath: string | undefined;
    let append = false;
    let stderrPath: string | undefined;
    let stderrAppend = false;
    let stderrToStdout = false;

    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];
        if (!token) continue;

        if (token.kind === 'operator') {
            if (token.op === '2>&1') {
                stderrToStdout = true;
                continue;
            }

            if (
                token.op === '<' ||
                token.op === '>' ||
                token.op === '>>' ||
                token.op === '2>' ||
                token.op === '2>>'
            ) {
                const next = tokens[i + 1];
                if (!next || next.kind !== 'word') {
                    return {
                        argv,
                        inputPath,
                        error: `redirect: fehlender Pfad nach ${token.op}`,
                    };
                }
                const target = expandWord(next.parts, env, lastExitCode, runSubcommand).value;
                if (token.op === '<') {
                    inputPath = target;
                } else if (token.op === '>' || token.op === '>>') {
                    outputPath = target;
                    append = token.op === '>>';
                } else {
                    stderrPath = target;
                    stderrAppend = token.op === '2>>';
                }
                i++;
                continue;
            }
        } else {
            argv.push(expandWord(token.parts, env, lastExitCode, runSubcommand));
        }
    }

    return {
        argv,
        inputPath,
        outputPath,
        append,
        stderrPath,
        stderrAppend,
        stderrToStdout,
    };
}

/**
 * Convert a POSIX glob pattern (with `*` and `?`) to a RegExp matching a full filename.
 */
export function globPatternToRegExp(pattern: string): RegExp {
    let re = '^';
    for (const ch of pattern) {
        if (ch === '*') re += '.*';
        else if (ch === '?') re += '.';
        else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
    re += '$';
    return new RegExp(re);
}

/**
 * Build a RegExp from an ExpandedWord's basename portion, honoring quoted vs. unquoted wildcards.
 */
function buildGlobRegExp(
    segments: Array<{ text: string; isGlob: boolean }>,
    skipChars: number
): RegExp {
    let re = '^';
    let remainingSkip = skipChars;

    for (const seg of segments) {
        let text = seg.text;
        if (remainingSkip > 0) {
            if (remainingSkip >= text.length) {
                remainingSkip -= text.length;
                continue;
            }
            text = text.slice(remainingSkip);
            remainingSkip = 0;
        }

        for (const ch of text) {
            if (seg.isGlob && ch === '*') re += '.*';
            else if (seg.isGlob && ch === '?') re += '.';
            else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
        }
    }

    re += '$';
    return new RegExp(re);
}

/**
 * Expand unquoted globbing wildcards (`*`, `?`) in expanded argv words against a directory listing callback.
 */
export function expandGlobArgs(
    words: ExpandedWord[],
    resolveDir: (dirPrefix: string) => string,
    listEntryNames: (resolvedDir: string) => string[] | null
): string[] {
    const result: string[] = [];

    for (const word of words) {
        if (!word.hasGlob) {
            result.push(word.value);
            continue;
        }

        const lastSlash = word.value.lastIndexOf('/');
        const dirPrefix = lastSlash >= 0 ? word.value.slice(0, lastSlash + 1) : '';
        const basePattern = lastSlash >= 0 ? word.value.slice(lastSlash + 1) : word.value;

        if (!basePattern || (!basePattern.includes('*') && !basePattern.includes('?'))) {
            result.push(word.value);
            continue;
        }

        const rawDir = dirPrefix === '' ? '' : dirPrefix === '/' ? '/' : dirPrefix.slice(0, -1);
        const resolvedDir = resolveDir(rawDir);
        const entries = listEntryNames(resolvedDir);
        if (!entries || entries.length === 0) {
            result.push(word.value);
            continue;
        }

        const matcher = buildGlobRegExp(word.globSegments, dirPrefix.length);
        const includeHidden = basePattern.startsWith('.');
        const matches = entries
            .filter(name => {
                if (!includeHidden && name.startsWith('.')) return false;
                return matcher.test(name);
            })
            .sort((a, b) => a.localeCompare(b))
            .map(name => `${dirPrefix}${name}`);

        if (matches.length > 0) {
            result.push(...matches);
        } else {
            result.push(word.value);
        }
    }

    return result;
}
