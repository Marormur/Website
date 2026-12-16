/**
 * Unit tests for Terminal shell parser (terminal-shell.ts) and Unix commands / readline shortcuts in TerminalSession.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import {
    tokenizeShell,
    splitCommandList,
    expandWord,
    expandGlobArgs,
} from '../../../src/ts/apps/terminal/terminal-shell.js';
import { TerminalSession } from '../../../src/ts/apps/terminal/terminal-session.js';
import { VirtualFS } from '../../../src/ts/services/virtual-fs.js';

function getOutputLines(session: TerminalSession): string[] {
    if (!session.outputElement) return [];
    return Array.from(session.outputElement.children).map(el => el.textContent || '');
}

function getLastOutputs(session: TerminalSession, count: number): string[] {
    const all = getOutputLines(session);
    return all.slice(Math.max(0, all.length - count));
}

describe('terminal-shell parser', () => {
    it('tokenizes quotes, escapes, and shell operators accurately', () => {
        const res = tokenizeShell(
            'echo "quoted \\"test\\" $HOME" \'literal $HOME\' && cat a.txt | grep foo 2>&1'
        );
        expect(res.error).toBeUndefined();
        const list = splitCommandList(res.tokens);
        expect(list.error).toBeUndefined();
        expect(list.entries).toHaveLength(2);
        expect(list.entries[0]?.connector).toBe('start');
        expect(list.entries[1]?.connector).toBe('&&');

        const firstWord1 = list.entries[0]?.tokens[1];
        const firstWord2 = list.entries[0]?.tokens[2];
        expect(firstWord1?.kind).toBe('word');
        expect(firstWord2?.kind).toBe('word');
        if (firstWord1?.kind === 'word' && firstWord2?.kind === 'word') {
            const exp1 = expandWord(firstWord1.parts, { HOME: '/Users/marvin' }, 0);
            const exp2 = expandWord(firstWord2.parts, { HOME: '/Users/marvin' }, 0);
            expect(exp1.value).toBe('quoted "test" /Users/marvin');
            expect(exp2.value).toBe('literal $HOME');
        }
    });

    it('rejects unclosed quotes and malformed && chains', () => {
        expect(tokenizeShell('echo "unterminated').error).toBeDefined();
        const tok = tokenizeShell('echo ok &&');
        expect(splitCommandList(tok.tokens).error).toBeDefined();
    });

    it('expands globs only for unquoted wildcards and respects dotfiles', () => {
        const tok = tokenizeShell('ls *.txt "*.txt" .*');
        expect(tok.error).toBeUndefined();
        const words = tok.tokens
            .filter((t): t is Extract<typeof t, { kind: 'word' }> => t.kind === 'word')
            .map(t => expandWord(t.parts, {}, 0));
        const expanded = expandGlobArgs(
            words,
            () => '/Users/marvin',
            () => ['.gitconfig', '.profile', 'alpha.txt', 'beta.txt', 'notes.md']
        );
        expect(expanded).toEqual([
            'ls',
            'alpha.txt',
            'beta.txt',
            '*.txt',
            '.gitconfig',
            '.profile',
        ]);
    });
});

describe('TerminalSession Unix shell features', () => {
    let session: TerminalSession;

    beforeEach(() => {
        localStorage.clear();
        VirtualFS.reset();
        session = new TerminalSession({ id: 'test-term' });
        const dom = session.createDOM();
        document.body.innerHTML = '';
        document.body.appendChild(dom);
    });

    it('aligns prompt user with whoami', () => {
        const prompt = session.element?.querySelector('.terminal-prompt')?.textContent;
        expect(prompt).toBe('marvin@portfolio:/Users/marvin$');
        session.executeCommand('whoami');
        expect(getLastOutputs(session, 1)).toEqual(['marvin']);
    });

    it('supports &&, ||, ; chaining and $? exit codes', () => {
        session.executeCommand('echo "one" > a.txt && echo "two" >> a.txt');
        expect(VirtualFS.readFile('/Users/marvin/a.txt')).toBe('one\ntwo');
        expect(session.lastExitCode).toBe(0);

        session.executeCommand('false && echo nope || echo fallback; echo $?');
        const tail = getLastOutputs(session, 2);
        expect(tail).toEqual(['fallback', '0']);

        session.executeCommand('false; echo $?');
        expect(getLastOutputs(session, 1)).toEqual(['1']);
    });

    it('supports environment variables, export, unset, env, and command substitution', () => {
        session.executeCommand('export FOO=bar');
        session.executeCommand('echo $FOO ${HOME}');
        expect(getLastOutputs(session, 1)).toEqual(['bar /Users/marvin']);

        session.executeCommand('BAR=baz');
        session.executeCommand('echo $BAR');
        expect(getLastOutputs(session, 1)).toEqual(['baz']);

        session.executeCommand('unset FOO');
        session.executeCommand('echo "x${FOO}y"');
        expect(getLastOutputs(session, 1)).toEqual(['xy']);

        session.executeCommand('echo "dir=$(pwd)"');
        expect(getLastOutputs(session, 1)).toEqual(['dir=/Users/marvin']);

        session.executeCommand('env | grep USER=');
        expect(getLastOutputs(session, 1)).toEqual(['USER=marvin']);
    });

    it('supports grep, wc, sort, uniq, find, history, and which', () => {
        session.executeCommand(
            'echo "banana" > list.txt && echo "apple" >> list.txt && echo "apple" >> list.txt && echo "cherry" >> list.txt'
        );

        session.executeCommand('cat list.txt | sort | uniq -c');
        expect(getLastOutputs(session, 3)).toEqual(['   2 apple', '   1 banana', '   1 cherry']);

        session.executeCommand('cat list.txt | grep -in APPLE');
        expect(getLastOutputs(session, 2)).toEqual(['2:apple', '3:apple']);
        expect(session.lastExitCode).toBe(0);

        session.executeCommand('grep missing list.txt');
        expect(session.lastExitCode).toBe(1);

        session.executeCommand('wc -l list.txt');
        expect(getLastOutputs(session, 1)).toEqual(['4 list.txt']);

        session.executeCommand('mkdir -p sub/nested && touch sub/nested/hit.txt');
        session.executeCommand('find . -type f -name "*.txt"');
        const findOut = getOutputLines(session);
        expect(findOut).toContain('./list.txt');
        expect(findOut).toContain('./sub/nested/hit.txt');

        session.executeCommand('ls *.txt');
        expect(getLastOutputs(session, 1)).toEqual(['📄 list.txt']);

        session.executeCommand('which grep cd nonexistent_cmd');
        expect(session.lastExitCode).toBe(1);
        const whichOut = getLastOutputs(session, 3);
        expect(whichOut).toEqual([
            '/usr/bin/grep',
            'cd: shell built-in command',
            'nonexistent_cmd not found',
        ]);

        session.executeCommand('history 2');
        const histOut = getLastOutputs(session, 2);
        expect(histOut[0]).toContain('which grep cd nonexistent_cmd');
        expect(histOut[1]).toContain('history 2');
    });

    it('supports stderr redirection (2> and 2>&1)', () => {
        session.executeCommand('cat does-not-exist.txt 2> err.log');
        expect(VirtualFS.readFile('/Users/marvin/err.log')).toContain('Datei nicht gefunden');

        session.executeCommand('cat does-not-exist.txt 2>&1 | grep -c gefunden');
        expect(getLastOutputs(session, 1)).toEqual(['1']);
    });

    it('handles readline shortcuts (Ctrl+C, Ctrl+L, Ctrl+A, Ctrl+E, Ctrl+U, Ctrl+K, Ctrl+W)', () => {
        const input = session.inputElement!;
        input.value = 'hello world test';
        input.setSelectionRange(16, 16);

        // Ctrl+W deletes last word
        input.dispatchEvent(
            new KeyboardEvent('keydown', {
                key: 'w',
                ctrlKey: true,
                bubbles: true,
                cancelable: true,
            })
        );
        expect(input.value).toBe('hello world ');

        // Ctrl+A moves to start, Ctrl+K clears to end
        input.dispatchEvent(
            new KeyboardEvent('keydown', {
                key: 'a',
                ctrlKey: true,
                bubbles: true,
                cancelable: true,
            })
        );
        expect(input.selectionStart).toBe(0);
        input.dispatchEvent(
            new KeyboardEvent('keydown', {
                key: 'e',
                ctrlKey: true,
                bubbles: true,
                cancelable: true,
            })
        );
        expect(input.selectionStart).toBe(input.value.length);

        // Ctrl+U clears before cursor
        input.setSelectionRange(6, 6);
        input.dispatchEvent(
            new KeyboardEvent('keydown', {
                key: 'u',
                ctrlKey: true,
                bubbles: true,
                cancelable: true,
            })
        );
        expect(input.value).toBe('world ');

        // Ctrl+C cancels line and sets exit code 130
        input.dispatchEvent(
            new KeyboardEvent('keydown', {
                key: 'c',
                ctrlKey: true,
                bubbles: true,
                cancelable: true,
            })
        );
        expect(input.value).toBe('');
        expect(session.lastExitCode).toBe(130);
        expect(getLastOutputs(session, 1)[0]).toContain('world ^C');

        // Ctrl+L clears output
        input.dispatchEvent(
            new KeyboardEvent('keydown', {
                key: 'l',
                ctrlKey: true,
                bubbles: true,
                cancelable: true,
            })
        );
        expect(getOutputLines(session)).toHaveLength(0);
    });
});
