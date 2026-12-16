/**
 * src/ts/terminal-session.ts
 * Terminal session as a tab within a terminal window
 *
 * Uses the shared VirtualFS for file system operations.
 * Uses VDOM for efficient output rendering without losing input focus.
 */

import { BaseTab, type TabConfig, type TabState } from '../../windows/base-tab.js';
import { VirtualFS } from '../../services/virtual-fs.js';
import { h, diff, patch, createElement, type VNode } from '../../core/vdom.js';
import {
    focusTerminalInputAtEnd,
    getTerminalInputShell,
    setTerminalInputShellFocused,
    syncTerminalInputMetrics,
} from './terminal-input-shell.js';
import {
    expandGlobArgs,
    globPatternToRegExp,
    parseSegmentRedirection,
    splitCommandList,
    splitPipeline,
    tokenizeShell,
    type ShellToken,
} from './terminal-shell.js';
import logger from '../../core/logger.js';

/**
 * TerminalSession - Individual terminal session tab
 *
 * Features:
 * - Command execution with VirtualFS integration
 * - Shared file system with Finder
 * - Command history
 * - Path resolution and navigation
 * - VDOM-based rendering for focus preservation and performance
 */
export class TerminalSession extends BaseTab {
    private static readonly HOME_DIR = '/Users/marvin';
    private static readonly LEGACY_HOME_DIR = '/home/marvin';
    private static readonly MAX_SUBCOMMAND_DEPTH = 5;
    private static readonly BUILTIN_COMMANDS = new Set([
        'help',
        'clear',
        'exit',
        'cd',
        'pwd',
        'echo',
        'export',
        'unset',
        'history',
        'true',
        'false',
    ]);
    private static readonly AVAILABLE_COMMANDS = [
        'help',
        'clear',
        'exit',
        'ls',
        'pwd',
        'cd',
        'cat',
        'touch',
        'mkdir',
        'rm',
        'cp',
        'mv',
        'rmdir',
        'head',
        'tail',
        'grep',
        'wc',
        'sort',
        'uniq',
        'find',
        'history',
        'env',
        'export',
        'unset',
        'which',
        'echo',
        'date',
        'whoami',
        'uname',
        'true',
        'false',
    ];

    outputElement: HTMLElement | null;
    inputElement: HTMLInputElement | null;
    commandHistory: string[];
    historyIndex: number;
    vfsCwd: string;
    previousVfsCwd: string;
    lastExecutedCommand: string;
    env: Record<string, string>;
    lastExitCode: number;
    private _subcommandDepth: number;

    // VDOM State - tracks virtual tree for efficient updates
    private _vTree: VNode | null = null;
    private _outputLines: VNode[] = [];

    private _getScrollElement(): HTMLElement | null {
        return this.element?.querySelector('[data-terminal-scroll]') ?? null;
    }

    private _getCurrentFolderLabel(): string {
        const parts = this.vfsCwd.split('/').filter(Boolean);
        return parts[parts.length - 1] || '/';
    }

    private _getCommandLabel(): string {
        const raw = (this.lastExecutedCommand || '').trim() || 'zsh';
        const normalized = raw.replace(/\s+/g, ' ');
        return normalized.length > 28 ? `${normalized.slice(0, 27)}…` : normalized;
    }

    private _updateTabTitle(lastCommand?: string): void {
        if (typeof lastCommand === 'string' && lastCommand.trim()) {
            this.lastExecutedCommand = lastCommand.trim();
        }

        const nextTitle = `${this._getCurrentFolderLabel()} - ${this._getCommandLabel()}`;
        if (this.title !== nextTitle) {
            this.setTitle(nextTitle);
        }
    }

    private _getInputShell(): HTMLElement | null {
        return getTerminalInputShell(this.element);
    }

    private _syncInputMetrics(): void {
        syncTerminalInputMetrics(this.inputElement, this.element);
    }

    private _focusInputAtEnd(): void {
        focusTerminalInputAtEnd(this.inputElement, this.element);
    }

    private _attachSurfaceFocusHandler(): void {
        this.element?.addEventListener('click', event => {
            const target = event.target as HTMLElement | null;
            if (target?.closest('[data-terminal-input]')) return;

            const selection = window.getSelection();
            if (selection && String(selection).length > 0) return;

            this._focusInputAtEnd();
        });
    }

    private normalizeLegacyPath(path: string): string {
        if (path === '/home') return '/Users';
        if (path === '/home/') return '/Users';

        if (path === TerminalSession.LEGACY_HOME_DIR) {
            return TerminalSession.HOME_DIR;
        }

        if (path.startsWith(TerminalSession.LEGACY_HOME_DIR + '/')) {
            return TerminalSession.HOME_DIR + path.slice(TerminalSession.LEGACY_HOME_DIR.length);
        }

        return path;
    }

    private resolveExistingDirectory(path: string): string {
        const normalized = this.normalizeLegacyPath(path);
        if (VirtualFS.getFolder(normalized)) return normalized;

        if (VirtualFS.getFolder(TerminalSession.HOME_DIR)) {
            return TerminalSession.HOME_DIR;
        }

        return '/';
    }

    constructor(config?: Partial<TabConfig>) {
        super({
            type: 'terminal-session',
            title: config?.title || 'Terminal',
            ...config,
        });

        this.outputElement = null;
        this.inputElement = null;
        this.commandHistory = [];
        this.historyIndex = -1;
        this.vfsCwd = TerminalSession.HOME_DIR;
        this.previousVfsCwd = TerminalSession.HOME_DIR;
        this.lastExecutedCommand = 'zsh';
        this.env = this._createDefaultEnv();
        this.lastExitCode = 0;
        this._subcommandDepth = 0;

        // Ensure VirtualFS has default structure for tests/dev if storage is empty or corrupted
        try {
            const home = VirtualFS.getFolder(TerminalSession.HOME_DIR);
            if (!home || !home.children) {
                logger.warn('TERMINAL', '[TerminalSession] VirtualFS missing defaults, resetting');
                VirtualFS.reset();
            }
        } catch (error) {
            logger.warn('TERMINAL', '[TerminalSession] VirtualFS check failed, resetting', error);
            VirtualFS.reset();
        }
    }

    /**
     * Create terminal DOM using VDOM
     */
    createDOM(): HTMLElement {
        const container = document.createElement('div');
        container.id = `${this.id}-container`;
        container.className = 'tab-content hidden w-full h-full';

        this.element = container;

        // Initial render with VDOM (queries DOM elements internally)
        this._renderTerminal();

        // Attach event listeners once (they persist across VDOM updates)
        this._attachEventListeners();
        this._attachSurfaceFocusHandler();
        this._updateTabTitle();

        this.showWelcomeMessage();

        return container;
    }

    private _attachEventListeners(): void {
        if (!this.inputElement) return;

        // Attach event listener once - it will persist across VDOM updates
        // since the input element is keyed and won't be recreated
        this.inputElement.addEventListener('keydown', this._handleKeyDown.bind(this));
        this.inputElement.addEventListener('input', () => this._syncInputMetrics());
        this.inputElement.addEventListener('focus', () => {
            setTerminalInputShellFocused(this.element, true);
            this._syncInputMetrics();
        });
        this.inputElement.addEventListener('blur', () => {
            setTerminalInputShellFocused(this.element, false);
        });
    }

    private _createDefaultEnv(): Record<string, string> {
        return {
            USER: 'marvin',
            HOME: TerminalSession.HOME_DIR,
            PWD: this.vfsCwd,
            OLDPWD: this.previousVfsCwd,
            SHELL: '/bin/zsh',
            HOSTNAME: 'portfolio.local',
            PATH: '/usr/local/bin:/usr/bin:/bin',
        };
    }

    private _getPrompt(): string {
        const user = this.env['USER'] || 'marvin';
        const host = (this.env['HOSTNAME'] || 'portfolio.local').split('.')[0] || 'portfolio';
        return `${user}@${host}:${this.vfsCwd}$`;
    }

    /**
     * Handle keydown events on terminal input
     */
    private _handleKeyDown(e: KeyboardEvent): void {
        const input = this.inputElement;
        if (!input) return;

        if (e.ctrlKey && !e.metaKey && !e.altKey) {
            const key = e.key.toLowerCase();
            if (key === 'c') {
                e.preventDefault();
                this.addOutput(`${this._getPrompt()} ${input.value}^C`, 'command');
                input.value = '';
                this.historyIndex = this.commandHistory.length;
                this.lastExitCode = 130;
                this._focusInputAtEnd();
                return;
            }
            if (key === 'l') {
                e.preventDefault();
                this.clearOutput();
                this._syncInputMetrics();
                return;
            }
            if (key === 'a') {
                e.preventDefault();
                input.setSelectionRange(0, 0);
                return;
            }
            if (key === 'e') {
                e.preventDefault();
                const len = input.value.length;
                input.setSelectionRange(len, len);
                return;
            }
            if (key === 'u') {
                e.preventDefault();
                const pos = input.selectionStart ?? input.value.length;
                input.value = input.value.slice(pos);
                input.setSelectionRange(0, 0);
                this._syncInputMetrics();
                return;
            }
            if (key === 'k') {
                e.preventDefault();
                const pos = input.selectionStart ?? input.value.length;
                input.value = input.value.slice(0, pos);
                input.setSelectionRange(pos, pos);
                this._syncInputMetrics();
                return;
            }
            if (key === 'w') {
                e.preventDefault();
                const pos = input.selectionStart ?? input.value.length;
                const before = input.value.slice(0, pos);
                const after = input.value.slice(pos);
                const trimmed = before.replace(/\S+\s*$/, '');
                input.value = trimmed + after;
                input.setSelectionRange(trimmed.length, trimmed.length);
                this._syncInputMetrics();
                return;
            }
        }

        if (e.key === 'Enter') {
            e.preventDefault();
            const command = input.value.trim();
            if (command) {
                this.executeCommand(command);
                // Note: commandHistory is now updated in executeCommand()
            } else {
                this.addOutput(this._getPrompt(), 'command');
            }
            input.value = '';
            this._focusInputAtEnd();
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            if (this.historyIndex > 0) {
                this.historyIndex--;
                const historyEntry = this.commandHistory[this.historyIndex];
                if (historyEntry !== undefined) {
                    input.value = historyEntry;
                    this._syncInputMetrics();
                }
            }
        } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (this.historyIndex < this.commandHistory.length - 1) {
                this.historyIndex++;
                const historyEntry = this.commandHistory[this.historyIndex];
                if (historyEntry !== undefined) {
                    input.value = historyEntry;
                    this._syncInputMetrics();
                }
            } else {
                this.historyIndex = this.commandHistory.length;
                input.value = '';
                this._syncInputMetrics();
            }
        } else if (e.key === 'Tab') {
            // Keep focus and prevent browser focus traversal.
            e.preventDefault();
            this.handleTabCompletion();
        }
    }

    /**
     * Render terminal UI using VDOM
     * This method efficiently updates the terminal without losing input focus
     *
     * Key invariant: The input element is never recreated; it's keyed to persist across
     * VDOM updates. This preserves focus and value during incremental renders.
     */
    private _renderTerminal(): void {
        logger.debug('TERMINAL', '[DEBUG] TerminalSession._renderTerminal() CALLED', {
            hasElement: !!this.element,
            hasVTree: !!this._vTree,
            outputLines: this._outputLines.length,
        });
        if (!this.element) return;

        // Build virtual tree for terminal
        const vTree = h(
            'div',
            {
                class: 'terminal-wrapper h-full flex flex-col bg-gray-900 text-green-400 font-mono text-sm',
            },
            h(
                'div',
                {
                    class: 'terminal-scroll-area flex-1 overflow-y-auto',
                    'data-terminal-scroll': 'true',
                },
                h(
                    'div',
                    {
                        class: 'terminal-output space-y-1',
                        'data-terminal-output': 'true',
                    },
                    ...this._outputLines
                ),
                h(
                    'div',
                    {
                        class: 'terminal-prompt-row',
                    },
                    h('span', { class: 'terminal-prompt text-blue-400' }, this._getPrompt()),
                    h(
                        'div',
                        {
                            class: 'terminal-input-shell',
                            'data-terminal-input-shell': 'true',
                        },
                        h('input', {
                            type: 'text',
                            class: 'terminal-input bg-transparent outline-none text-green-400',
                            'data-terminal-input': 'true',
                            autocomplete: 'off',
                            spellcheck: false,
                            'aria-label': 'Terminal input',
                            key: 'terminal-input',
                        }),
                        h('span', {
                            class: 'terminal-caret',
                            'aria-hidden': 'true',
                        })
                    )
                )
            )
        );

        // Apply VDOM updates
        if (!this._vTree) {
            // Initial render: create DOM from scratch
            const dom = createElement(vTree);
            // Clear container to ensure clean initial state
            this.element.innerHTML = '';
            this.element.appendChild(dom);
        } else {
            // Update: intelligent diff + patch
            // CRITICAL: patch only accepts the root container element, NOT its wrapper
            const patches = diff(this._vTree, vTree);
            if (patches.length > 0) {
                const root = this.element.firstChild as HTMLElement;
                if (root) {
                    patch(root, patches);
                }
            }
        }

        this._vTree = vTree;

        // Always re-query DOM elements to ensure we have correct references
        // This is safe because the input element has a key and won't be recreated
        if (!this.outputElement || !this.inputElement) {
            this.outputElement = this.element.querySelector('[data-terminal-output]');
            this.inputElement = this.element.querySelector('[data-terminal-input]');
        }

        this._syncInputMetrics();
        if (document.activeElement === this.inputElement) {
            setTerminalInputShellFocused(this.element, true);
        }
    }

    /**
     * Basic tab completion for commands and VirtualFS paths.
     *
     * This is primarily used by Playwright E2E tests (tests/e2e/terminal/terminal-autocomplete.spec.js)
     * and intentionally stays simple:
     * - Completes first token as command
     * - Completes first argument for cd/cat/mkdir/rm
     */
    private handleTabCompletion(): void {
        if (!this.inputElement) return;

        const input = this.inputElement.value;
        if (input === '') return;

        const endsWithSpace = input.endsWith(' ');
        const tokens = input.split(' ').filter((t, i, arr) => {
            // Preserve a single empty arg at the end via endsWithSpace; otherwise ignore extra spaces.
            if (t !== '') return true;
            return i === arr.length - 1;
        });

        const cmd = tokens[0] ?? '';
        const arg1 = tokens[1] ?? '';

        // Keep in sync with executeCommand() keys.
        const availableCommands = TerminalSession.AVAILABLE_COMMANDS;

        // Debug: current CWD and raw input
        try {
            logger.debug('TERMINAL', '[TerminalSession] Tab on input', { input, cwd: this.vfsCwd });
        } catch {}

        // Command completion (first token).
        if (tokens.length <= 1 && !endsWithSpace) {
            const matches = availableCommands.filter(c => c.startsWith(cmd));
            try {
                logger.debug('TERMINAL', '[TerminalSession] Command matches', { cmd, matches });
            } catch {}
            if (matches.length === 1) {
                const match = matches[0];
                if (match !== undefined) {
                    this.inputElement.value = match + ' ';
                    this._syncInputMetrics();
                }
                return;
            }

            // If already complete command, add a trailing space.
            if (availableCommands.includes(cmd)) {
                this.inputElement.value = cmd + ' ';
                this._syncInputMetrics();
            }
            return;
        }

        // Argument completion (first argument only).
        // If user just typed a full command and pressed Tab, add a space.
        if (tokens.length === 1 && endsWithSpace && availableCommands.includes(cmd)) {
            this.inputElement.value = cmd + ' ';
            this._syncInputMetrics();
            return;
        }

        // Only complete for supported commands.
        const fileOnlyCmds = new Set(['cat', 'head', 'tail', 'wc', 'sort', 'uniq']);
        const folderOnlyCmds = new Set(['cd', 'mkdir', 'rmdir']);
        const bothCmds = new Set(['rm', 'ls', 'cp', 'mv', 'touch', 'find']);
        const completeForCmd =
            fileOnlyCmds.has(cmd) || folderOnlyCmds.has(cmd) || bothCmds.has(cmd);
        if (!completeForCmd) return;

        // If user hasn't started typing an argument yet, don't change anything.
        if (arg1 === '') return;

        // mkdir: if argument ends with '/', the tests just expect it to stay stable.
        if (cmd === 'mkdir' && arg1.endsWith('/')) return;

        this.completePathArgument(cmd, arg1, {
            allowFolders: folderOnlyCmds.has(cmd) || bothCmds.has(cmd),
            allowFiles: fileOnlyCmds.has(cmd) || bothCmds.has(cmd),
        });
    }

    private findCommonPrefix(strings: string[]): string {
        if (strings.length === 0) return '';
        const first = strings[0] ?? '';
        if (strings.length === 1) return first;

        let prefix = first;
        for (let i = 1; i < strings.length; i++) {
            const cur = strings[i];
            if (cur === undefined) continue;
            while (cur.indexOf(prefix) !== 0) {
                prefix = prefix.slice(0, -1);
                if (prefix === '') return '';
            }
        }
        return prefix;
    }

    private completePathArgument(
        cmd: string,
        rawArg: string,
        opts: { allowFolders: boolean; allowFiles: boolean }
    ): void {
        if (!this.inputElement) return;

        // Split into directory part + basename part (to complete last segment).
        const lastSlashIdx = rawArg.lastIndexOf('/');
        const dirPrefix = lastSlashIdx >= 0 ? rawArg.slice(0, lastSlashIdx + 1) : '';
        const basePrefix = lastSlashIdx >= 0 ? rawArg.slice(lastSlashIdx + 1) : rawArg;

        // If the user is already inside a directory path (ends with '/'), keep stable.
        if (basePrefix === '' && rawArg.endsWith('/')) return;

        // Resolve directory context for matching. Accept absolute, relative, and ./ ../ prefixes.
        let dirForResolve: string;
        if (dirPrefix === '') {
            dirForResolve = this.vfsCwd;
        } else {
            const rawDir = dirPrefix.endsWith('/') ? dirPrefix.slice(0, -1) : dirPrefix;
            dirForResolve = this.vfsResolve(rawDir);
        }

        const folder = VirtualFS.getFolder(dirForResolve);
        try {
            logger.debug('TERMINAL', '[TerminalSession] Dir resolve', {
                rawArg,
                dirPrefix,
                basePrefix,
                dirForResolve,
                folderFound: !!folder,
            });
        } catch {}
        if (!folder) return;

        const entries = Object.entries(folder.children);
        const matches = entries
            .filter(([name, item]) => {
                if (!name.startsWith(basePrefix)) return false;
                if (item.type === 'folder') return opts.allowFolders;
                return opts.allowFiles;
            })
            .map(([name, item]) => ({ name, item }));

        try {
            logger.debug('TERMINAL', '[TerminalSession] Path matches', {
                cmd,
                basePrefix,
                count: matches.length,
                names: matches.map(m => m.name),
            });
        } catch {}
        if (matches.length === 0) return;

        const names = matches.map(m => m.name);

        if (matches.length === 1) {
            const m = matches[0]!;
            let completed = m.name;

            // For `cd`, append '/' to folders.
            if (cmd === 'cd' && m.item.type === 'folder' && !completed.endsWith('/')) {
                completed += '/';
            }

            this.inputElement.value = `${cmd} ${dirPrefix}${completed}`;
            this._syncInputMetrics();
            return;
        }

        // Multiple matches: extend to common prefix if possible.
        const common = this.findCommonPrefix(names);
        if (common.length > basePrefix.length) {
            this.inputElement.value = `${cmd} ${dirPrefix}${common}`;
            this._syncInputMetrics();
        } else {
            // If nothing to extend, show the list in output for UX feedback (like typical shells).
            try {
                const formatted = matches.map(
                    m => (m.item.type === 'folder' ? '📁 ' : '📄 ') + m.name
                );
                this.addOutput(`${this._getPrompt()} ${this.inputElement!.value}`, 'command');
                this.addOutput(formatted.join('  '), 'info');
            } catch {}
        }
    }

    showWelcomeMessage(): void {
        this.addOutput('Willkommen im Terminal! Gib "help" ein für verfügbare Befehle.', 'info');
    }

    private dispatchCommand(cmd: string, args: string[], stdin?: string): number | null {
        let explicitExitCode: number | null = null;
        const commands: Record<string, () => number | void> = {
            help: () => this.showHelp(),
            clear: () => this.clearOutput(),
            exit: () => this.exitShell(),
            ls: () => this.listDirectory(args),
            pwd: () => this.printWorkingDirectory(),
            cd: () => this.changeDirectory(args[0]),
            cat: () => this.catFile(args, stdin),
            touch: () => this.touch(args),
            mkdir: () => this.mkdir(args),
            rm: () => this.rm(args),
            cp: () => this.cp(args),
            mv: () => this.mv(args),
            rmdir: () => this.rmdir(args),
            head: () => this.head(args, stdin),
            tail: () => this.tail(args, stdin),
            grep: () => this.grep(args, stdin),
            wc: () => this.wc(args, stdin),
            sort: () => this.sortLines(args, stdin),
            uniq: () => this.uniqLines(args, stdin),
            find: () => this.findFiles(args),
            history: () => this.showHistory(args),
            env: () => this.showEnv(),
            export: () => this.exportVars(args),
            unset: () => this.unsetVars(args),
            which: () => this.which(args),
            echo: () => this.echo(args),
            date: () => this.showDate(),
            whoami: () => this.addOutput(this.env['USER'] || 'marvin', 'output'),
            uname: () => this.uname(args),
            true: () => 0,
            false: () => 1,
        };

        const fn = commands[cmd];
        if (!fn) return null;
        const rc = fn();
        if (typeof rc === 'number') explicitExitCode = rc;
        return explicitExitCode ?? 0;
    }

    private executeCommandCaptured(
        cmd: string,
        args: string[],
        stdin?: string
    ): { stdout: string[]; stderr: string[]; exitCode: number; recognized: boolean } {
        const stdout: string[] = [];
        const stderr: string[] = [];
        const originalAddOutput = this.addOutput.bind(this);

        this.addOutput = (
            text: string,
            type: 'command' | 'output' | 'error' | 'info' = 'output'
        ): void => {
            if (type === 'error') stderr.push(text);
            else if (type !== 'command') stdout.push(text);
        };

        let recognized = false;
        let exitCode = 0;
        try {
            // Standalone assignment syntax: FOO=bar (with no command after)
            if (args.length === 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(cmd)) {
                const eqIdx = cmd.indexOf('=');
                const key = cmd.slice(0, eqIdx);
                const val = cmd.slice(eqIdx + 1);
                this.env[key] = val;
                recognized = true;
                exitCode = 0;
            } else {
                const rc = this.dispatchCommand(cmd, args, stdin);
                if (rc === null) {
                    recognized = false;
                    exitCode = 127;
                    stderr.push(
                        `Befehl nicht gefunden: ${cmd}. Gib "help" ein für verfügbare Befehle.`
                    );
                } else {
                    recognized = true;
                    exitCode = rc !== 0 ? rc : stderr.length > 0 ? 1 : 0;
                }
            }
        } finally {
            this.addOutput = originalAddOutput;
        }

        return { stdout, stderr, exitCode, recognized };
    }

    private writeRedirectOutput(pathArg: string, content: string, append: boolean): boolean {
        const target = this.vfsResolve(pathArg);
        const parent = VirtualFS.getFolder(this.parentPath(target));
        if (!parent) {
            this.addOutput(
                `redirect: Verzeichnis nicht gefunden: ${this.parentPath(target)}`,
                'error'
            );
            return false;
        }

        const existing = VirtualFS.get(target);
        if (existing && existing.type === 'folder') {
            this.addOutput(`redirect: ${pathArg}: Ist ein Verzeichnis`, 'error');
            return false;
        }

        if (!existing) {
            if (!VirtualFS.createFile(target, content)) {
                this.addOutput(`redirect: Konnte nicht schreiben: ${pathArg}`, 'error');
                return false;
            }
            return true;
        }

        const current = (VirtualFS.getFile(target)?.content || '') as string;
        const separator =
            append && current.length > 0 && content.length > 0 && !current.endsWith('\n')
                ? '\n'
                : '';
        const next = append ? current + separator + content : content;
        return VirtualFS.writeFile(target, next);
    }

    private runSubcommand(subcommand: string): string {
        if (this._subcommandDepth >= TerminalSession.MAX_SUBCOMMAND_DEPTH) {
            return '';
        }
        this._subcommandDepth++;
        const captured: string[] = [];
        const originalAddOutput = this.addOutput.bind(this);
        this.addOutput = (
            text: string,
            type: 'command' | 'output' | 'error' | 'info' = 'output'
        ): void => {
            if (type !== 'command' && type !== 'error') captured.push(text);
        };
        try {
            this.runCommandLineInternal(subcommand);
        } finally {
            this.addOutput = originalAddOutput;
            this._subcommandDepth--;
        }
        return captured.join('\n');
    }

    private executePipelineTokens(tokens: ShellToken[]): number {
        const segments = splitPipeline(tokens);
        if (segments.length === 0) {
            this.addOutput('Syntaxfehler bei Pipeline', 'error');
            return 2;
        }

        let stdinText: string | undefined;
        let lastCode = 0;

        for (let i = 0; i < segments.length; i++) {
            const segment = segments[i] as ShellToken[];
            const parsed = parseSegmentRedirection(segment, this.env, this.lastExitCode, sub =>
                this.runSubcommand(sub)
            );
            if (parsed.error) {
                this.addOutput(parsed.error, 'error');
                return 2;
            }

            if (i > 0 && parsed.inputPath) {
                this.addOutput('redirect: < nur im ersten Pipeline-Segment erlaubt', 'error');
                return 2;
            }

            if (i < segments.length - 1 && parsed.outputPath) {
                this.addOutput(
                    'redirect: > oder >> nur im letzten Pipeline-Segment erlaubt',
                    'error'
                );
                return 2;
            }

            if (parsed.inputPath) {
                const content = VirtualFS.readFile(this.vfsResolve(parsed.inputPath));
                if (content === null) {
                    this.addOutput(`redirect: Datei nicht gefunden: ${parsed.inputPath}`, 'error');
                    return 1;
                }
                stdinText = content;
            }

            const expandedArgv = expandGlobArgs(
                parsed.argv,
                dirPrefix => this.vfsResolve(dirPrefix),
                resolvedDir => {
                    const folder = VirtualFS.getFolder(resolvedDir);
                    return folder ? Object.keys(folder.children || {}) : null;
                }
            );

            const [cmd, ...args] = expandedArgv;
            if (!cmd) {
                this.addOutput('Syntaxfehler: fehlender Befehl', 'error');
                return 2;
            }

            // `clear` and `exit` need direct side effects when running standalone without redirection
            if (
                segments.length === 1 &&
                !parsed.outputPath &&
                !parsed.stderrPath &&
                (cmd === 'clear' || cmd === 'exit')
            ) {
                const rc = this.dispatchCommand(cmd, args, stdinText);
                return rc ?? 0;
            }

            const result = this.executeCommandCaptured(cmd, args, stdinText);
            lastCode = result.exitCode;

            let stdoutLines = result.stdout;
            let stderrLines = result.stderr;

            if (parsed.stderrToStdout) {
                stdoutLines = [...stdoutLines, ...stderrLines];
                stderrLines = [];
            }

            if (parsed.stderrPath) {
                const errContent = stderrLines.join('\n');
                if (
                    !this.writeRedirectOutput(parsed.stderrPath, errContent, !!parsed.stderrAppend)
                ) {
                    return 1;
                }
                stderrLines = [];
            }

            const joined = stdoutLines.join('\n');

            if (i === segments.length - 1) {
                if (parsed.outputPath) {
                    if (!this.writeRedirectOutput(parsed.outputPath, joined, !!parsed.append)) {
                        return 1;
                    }
                    if (stderrLines.length > 0) {
                        stderrLines.forEach(line => this.addOutput(line, 'error'));
                    }
                    return lastCode;
                }

                stdoutLines.forEach(line => this.addOutput(line, 'output'));
                if (stderrLines.length > 0) {
                    stderrLines.forEach(line => this.addOutput(line, 'error'));
                }
                return lastCode;
            }

            if (stderrLines.length > 0) {
                stderrLines.forEach(line => this.addOutput(line, 'error'));
            }

            if (result.stderr.length > 0 && !parsed.stderrToStdout && !parsed.stderrPath) {
                return lastCode;
            }

            stdinText = joined;
        }

        return lastCode;
    }

    private runCommandLineInternal(command: string): number {
        const tokenized = tokenizeShell(command);
        if (tokenized.error) {
            this.addOutput(tokenized.error, 'error');
            this.lastExitCode = 2;
            return 2;
        }

        if (tokenized.tokens.length === 0) {
            return this.lastExitCode;
        }

        const list = splitCommandList(tokenized.tokens);
        if (list.error) {
            this.addOutput(list.error, 'error');
            this.lastExitCode = 2;
            return 2;
        }

        for (const entry of list.entries) {
            if (entry.connector === '&&' && this.lastExitCode !== 0) continue;
            if (entry.connector === '||' && this.lastExitCode === 0) continue;
            this.lastExitCode = this.executePipelineTokens(entry.tokens);
        }

        return this.lastExitCode;
    }

    executeCommand(command: string): void {
        this.addOutput(`${this._getPrompt()} ${command}`, 'command');

        // Record in history before execution so `history` reflects prior commands cleanly
        this.commandHistory.push(command);
        this.historyIndex = this.commandHistory.length;

        this.runCommandLineInternal(command);

        this.updateContentState({
            commandHistory: this.commandHistory,
            env: this.env,
            lastExitCode: this.lastExitCode,
        });
        this._updateTabTitle(command);
    }

    addOutput(text: string, type: 'command' | 'output' | 'error' | 'info' = 'output'): void {
        // Map type to CSS classes
        const colorMap: Record<string, string> = {
            command: 'text-blue-400',
            output: 'text-green-400',
            error: 'text-red-400',
            info: 'text-yellow-400',
        };
        const className = `terminal-line terminal-${type} ${colorMap[type] || 'text-green-400'}`;

        // Create VNode for the new line
        const lineVNode = h(
            'div',
            {
                class: className,
                key: `line-${this._outputLines.length}`,
            },
            text
        );

        // Append to output lines array
        this._outputLines.push(lineVNode);

        // Directly append to DOM instead of full re-render
        // This avoids VDOM diffing issues and preserves input focus
        if (this.outputElement) {
            const lineElement = document.createElement('div');
            lineElement.className = className;
            lineElement.textContent = text;
            this.outputElement.appendChild(lineElement);

            // Auto-scroll to bottom after DOM update so the live prompt stays as the last line.
            requestAnimationFrame(() => {
                const scrollElement = this._getScrollElement();
                if (scrollElement) {
                    scrollElement.scrollTop = scrollElement.scrollHeight;
                }
            });
        } else {
            // Fallback: if output element not yet created, do full render
            this._renderTerminal();

            // Auto-scroll after full render
            const scrollElement = this._getScrollElement();
            if (scrollElement) {
                requestAnimationFrame(() => {
                    const liveScrollElement = this._getScrollElement();
                    if (liveScrollElement) {
                        liveScrollElement.scrollTop = liveScrollElement.scrollHeight;
                    }
                });
            }
        }
    }

    clearOutput(): void {
        // Clear output lines array
        this._outputLines = [];

        // Directly clear output element
        if (this.outputElement) {
            this.outputElement.innerHTML = '';
        } else {
            // Fallback: if output element not yet created, do full render
            this._renderTerminal();
        }
    }

    private exitShell(): void {
        // `exit` should terminate only this session/tab. BaseWindow handles
        // closing the entire window if this was the last remaining tab.
        if (this.parentWindow) {
            this.parentWindow.removeTab(this.id);
            return;
        }

        this.destroy();
    }

    showHelp(): void {
        const helpText = [
            'Verfügbare Befehle:',
            '  help     - Zeige diese Hilfe',
            '  clear    - Lösche Ausgabe (Ctrl+L)',
            '  exit     - Beende die aktuelle Terminal-Sitzung',
            '  ls [-la] [pfad...] - Liste Dateien',
            '  pwd      - Zeige aktuelles Verzeichnis',
            '  cd <dir> - Wechsle Verzeichnis (cd - für vorheriges)',
            '  cat <f> [...] - Zeige Dateiinhalt',
            '  touch <f> [...] - Erstelle Datei oder aktualisiere Zeitstempel',
            '  mkdir [-p] <d> [...] - Erstelle Verzeichnis(se)',
            '  rm [-rf] <p> [...] - Lösche Datei/Verzeichnis',
            '  cp [-r] <src> <dst> - Kopiere Datei/Verzeichnis',
            '  mv <src> <dst> - Verschiebe/benenne um',
            '  rmdir [-p] <d> [...] - Entferne leere Verzeichnisse',
            '  head [-n N] [file] - Zeige erste Zeilen',
            '  tail [-n N] [file] - Zeige letzte Zeilen',
            '  grep [-invc] <muster> [file...] - Suche nach Textmuster',
            '  wc [-lwc] [file...] - Zähle Zeilen, Wörter, Bytes',
            '  sort [-rnu] [file] - Sortiere Zeilen',
            '  uniq [-ci] [file] - Entferne aufeinanderfolgende Duplikate',
            '  find [pfad] [-name <glob>] [-type f|d] [-maxdepth N] - Suche Dateien',
            '  history [-c] [N] - Zeige Befehlsverlauf',
            '  env / export [K=V] / unset <K> - Umgebungsvariablen verwalten',
            '  which <cmd> - Zeige Befehlsort',
            '  echo <t> - Gebe Text aus',
            '  date / whoami / uname [-a] / true / false',
            '  Pipe/Redirect: cmd1 | cmd2, > file, >> file, < file, 2> err, 2>&1',
            '  Shell: &&, ||, ;, $VAR, $?, $(cmd), Globbing (*, ?), Ctrl+C/L/A/E/U/K/W',
        ];
        helpText.forEach(l => this.addOutput(l, 'info'));
    }

    listDirectory(args: string[] = []): number {
        let showLong = false;
        let showAll = false;
        const targets: string[] = [];

        for (const arg of args) {
            if (arg.startsWith('-') && arg !== '-') {
                for (const flag of arg.slice(1)) {
                    if (flag === 'l') showLong = true;
                    else if (flag === 'a') showAll = true;
                    else {
                        this.addOutput(`ls: ungültige Option -- ${flag}`, 'error');
                        return 1;
                    }
                }
                continue;
            }
            targets.push(arg);
        }

        if (targets.length === 0) targets.push('');

        let exitCode = 0;
        const multiple = targets.length > 1;

        targets.forEach((targetPathArg, index) => {
            const target = this.vfsResolve(targetPathArg || undefined);
            const item = VirtualFS.get(target);
            if (!item) {
                this.addOutput(
                    `ls: ${targetPathArg || target}: Datei oder Verzeichnis nicht gefunden`,
                    'error'
                );
                exitCode = 1;
                return;
            }

            if (item.type === 'file') {
                const displayName = targetPathArg || target.split('/').pop() || target;
                if (showLong) {
                    const size = item.size || 0;
                    const modified = item.modified || new Date().toISOString();
                    const stamp = new Date(modified).toLocaleString('de-DE');
                    this.addOutput(
                        `-rw-r--r-- ${size.toString().padStart(6, ' ')} ${stamp} ${displayName}`
                    );
                } else {
                    this.addOutput('📄 ' + displayName, 'output');
                }
                return;
            }

            if (multiple) {
                if (index > 0) this.addOutput('', 'output');
                this.addOutput(`${targetPathArg || target}:`, 'output');
            }

            const entries = VirtualFS.list(target);
            const names = Object.keys(entries)
                .filter(name => showAll || !name.startsWith('.'))
                .sort((a, b) => a.localeCompare(b));
            if (names.length === 0) {
                this.addOutput('(leer)', 'output');
                return;
            }
            names.forEach(name => {
                const child = entries[name];
                if (child) {
                    if (showLong) {
                        const perms = child.type === 'folder' ? 'drwxr-xr-x' : '-rw-r--r--';
                        const size = child.type === 'file' ? child.size || 0 : 0;
                        const modified = child.modified || new Date().toISOString();
                        const stamp = new Date(modified).toLocaleString('de-DE');
                        const displayName = child.type === 'folder' ? `${name}/` : name;
                        this.addOutput(
                            `${perms} ${size.toString().padStart(6, ' ')} ${stamp} ${displayName}`,
                            'output'
                        );
                    } else {
                        const prefix = child.type === 'folder' ? '📁 ' : '📄 ';
                        this.addOutput(prefix + name, 'output');
                    }
                }
            });
        });

        return exitCode;
    }

    printWorkingDirectory(): void {
        this.addOutput(this.vfsCwd, 'output');
    }

    changeDirectory(path?: string): void {
        const requested = (path || '').trim();
        const current = this.vfsCwd;

        if (requested === '-') {
            const target = this.resolveExistingDirectory(
                this.previousVfsCwd || TerminalSession.HOME_DIR
            );
            const folder = VirtualFS.getFolder(target);
            if (!folder) {
                this.addOutput(`cd: Verzeichnis nicht gefunden: ${target}`, 'error');
                return;
            }

            this.vfsCwd = target;
            this.previousVfsCwd = current;
            this.env['OLDPWD'] = current;
            this.env['PWD'] = target;
            this.updatePrompt();
            this.updateContentState({ currentPath: this.vfsCwd, vfsCwd: this.vfsCwd });
            this._updateTabTitle();
            return;
        }

        const target = this.vfsResolve(path || this.env['HOME'] || TerminalSession.HOME_DIR);
        const folder = VirtualFS.getFolder(target);
        if (!folder) {
            this.addOutput(`Verzeichnis nicht gefunden: ${path || target}`, 'error');
            return;
        }
        this.vfsCwd = target;
        this.previousVfsCwd = current;
        this.env['OLDPWD'] = current;
        this.env['PWD'] = target;
        this.updatePrompt();
        this.updateContentState({ currentPath: this.vfsCwd, vfsCwd: this.vfsCwd });
        this._updateTabTitle();
    }

    catFile(files?: string[] | string, stdin?: string): number {
        const fileList = Array.isArray(files) ? files : files ? [files] : [];
        if (fileList.length === 0) {
            if (typeof stdin === 'string') {
                this.addOutput(stdin, 'output');
                return 0;
            }
            this.addOutput('Dateiname fehlt', 'error');
            return 1;
        }

        let exitCode = 0;
        for (const filename of fileList) {
            if (filename === '-' && typeof stdin === 'string') {
                this.addOutput(stdin, 'output');
                continue;
            }
            const target = this.vfsResolve(filename);
            const file = VirtualFS.getFile(target);
            if (!file) {
                this.addOutput(`Datei nicht gefunden: ${filename}`, 'error');
                exitCode = 1;
            } else {
                this.addOutput(file.content, 'output');
            }
        }
        return exitCode;
    }

    echo(args: string[] | string): void {
        if (typeof args === 'string') {
            this.addOutput(args, 'output');
            return;
        }
        let interpretEscapes = false;
        let idx = 0;
        while (idx < args.length) {
            const a = args[idx] ?? '';
            if (a === '-e') {
                interpretEscapes = true;
                idx++;
            } else if (a === '-n' || a === '-E') {
                idx++;
            } else {
                break;
            }
        }
        let text = args.slice(idx).join(' ');
        if (interpretEscapes) {
            text = text
                .replace(/\\n/g, '\n')
                .replace(/\\t/g, '\t')
                .replace(/\\r/g, '\r')
                .replace(/\\\\/g, '\\');
        }
        this.addOutput(text, 'output');
    }

    grep(args: string[] = [], stdin?: string): number {
        let ignoreCase = false;
        let lineNumbers = false;
        let invertMatch = false;
        let countOnly = false;
        const positional: string[] = [];

        for (const arg of args) {
            if (arg.startsWith('-') && arg !== '-') {
                for (const flag of arg.slice(1)) {
                    if (flag === 'i') ignoreCase = true;
                    else if (flag === 'n') lineNumbers = true;
                    else if (flag === 'v') invertMatch = true;
                    else if (flag === 'c') countOnly = true;
                    else {
                        this.addOutput(`grep: ungültige Option -- ${flag}`, 'error');
                        return 2;
                    }
                }
                continue;
            }
            positional.push(arg);
        }

        const pattern = positional[0];
        if (pattern === undefined) {
            this.addOutput('grep: Suchmuster fehlt', 'error');
            return 2;
        }

        let regex: RegExp;
        try {
            regex = new RegExp(pattern, ignoreCase ? 'i' : '');
        } catch {
            this.addOutput(`grep: ungültiger regulärer Ausdruck: ${pattern}`, 'error');
            return 2;
        }

        const files = positional.slice(1);
        const sources: Array<{ label?: string; content: string }> = [];

        if (files.length === 0) {
            if (typeof stdin !== 'string') {
                this.addOutput('grep: keine Eingabe oder Datei angegeben', 'error');
                return 2;
            }
            sources.push({ content: stdin });
        } else {
            let hadReadError = false;
            for (const f of files) {
                const content = VirtualFS.readFile(this.vfsResolve(f));
                if (content === null) {
                    this.addOutput(`grep: ${f}: Datei nicht gefunden`, 'error');
                    hadReadError = true;
                } else {
                    sources.push({ label: files.length > 1 ? f : undefined, content });
                }
            }
            if (hadReadError && sources.length === 0) return 2;
        }

        let totalMatches = 0;
        for (const src of sources) {
            const lines = src.content === '' ? [] : src.content.split(/\r?\n/);
            let fileMatches = 0;
            lines.forEach((line, i) => {
                const matched = regex.test(line);
                if (invertMatch ? !matched : matched) {
                    fileMatches++;
                    totalMatches++;
                    if (!countOnly) {
                        const prefixParts: string[] = [];
                        if (src.label) prefixParts.push(src.label);
                        if (lineNumbers) prefixParts.push(String(i + 1));
                        const prefix = prefixParts.length > 0 ? `${prefixParts.join(':')}:` : '';
                        this.addOutput(`${prefix}${line}`, 'output');
                    }
                }
            });
            if (countOnly) {
                const prefix = src.label ? `${src.label}:` : '';
                this.addOutput(`${prefix}${fileMatches}`, 'output');
            }
        }

        return totalMatches > 0 ? 0 : 1;
    }

    wc(args: string[] = [], stdin?: string): number {
        let showLines = false;
        let showWords = false;
        let showBytes = false;
        const files: string[] = [];

        for (const arg of args) {
            if (arg.startsWith('-') && arg !== '-') {
                for (const flag of arg.slice(1)) {
                    if (flag === 'l') showLines = true;
                    else if (flag === 'w') showWords = true;
                    else if (flag === 'c' || flag === 'm') showBytes = true;
                    else {
                        this.addOutput(`wc: ungültige Option -- ${flag}`, 'error');
                        return 1;
                    }
                }
                continue;
            }
            files.push(arg);
        }

        if (!showLines && !showWords && !showBytes) {
            showLines = true;
            showWords = true;
            showBytes = true;
        }

        const countStats = (text: string): { lines: number; words: number; bytes: number } => {
            const lines = text.length === 0 ? 0 : text.split(/\r?\n/).length;
            const trimmed = text.trim();
            const words = trimmed.length === 0 ? 0 : trimmed.split(/\s+/).length;
            const bytes = new TextEncoder().encode(text).length;
            return { lines, words, bytes };
        };

        const formatStats = (
            s: { lines: number; words: number; bytes: number },
            label?: string
        ): string => {
            const cols: string[] = [];
            if (showLines) cols.push(String(s.lines));
            if (showWords) cols.push(String(s.words));
            if (showBytes) cols.push(String(s.bytes));
            return label ? `${cols.join(' ')} ${label}` : cols.join(' ');
        };

        if (files.length === 0) {
            if (typeof stdin !== 'string') {
                this.addOutput('wc: keine Eingabe oder Datei angegeben', 'error');
                return 1;
            }
            this.addOutput(formatStats(countStats(stdin)), 'output');
            return 0;
        }

        let exitCode = 0;
        const total = { lines: 0, words: 0, bytes: 0 };
        for (const f of files) {
            const content = VirtualFS.readFile(this.vfsResolve(f));
            if (content === null) {
                this.addOutput(`wc: ${f}: Datei nicht gefunden`, 'error');
                exitCode = 1;
                continue;
            }
            const s = countStats(content);
            total.lines += s.lines;
            total.words += s.words;
            total.bytes += s.bytes;
            this.addOutput(formatStats(s, f), 'output');
        }

        if (files.length > 1) {
            this.addOutput(formatStats(total, 'total'), 'output');
        }
        return exitCode;
    }

    sortLines(args: string[] = [], stdin?: string): number {
        let reverse = false;
        let numeric = false;
        let unique = false;
        let pathArg: string | undefined;

        for (const arg of args) {
            if (arg.startsWith('-') && arg !== '-') {
                for (const flag of arg.slice(1)) {
                    if (flag === 'r') reverse = true;
                    else if (flag === 'n') numeric = true;
                    else if (flag === 'u') unique = true;
                    else {
                        this.addOutput(`sort: ungültige Option -- ${flag}`, 'error');
                        return 1;
                    }
                }
                continue;
            }
            if (!pathArg) pathArg = arg;
            else {
                this.addOutput('sort: zu viele Operanden', 'error');
                return 1;
            }
        }

        const content =
            pathArg !== undefined
                ? VirtualFS.readFile(this.vfsResolve(pathArg))
                : typeof stdin === 'string'
                  ? stdin
                  : null;
        if (content === null) {
            this.addOutput('sort: Datei nicht gefunden oder keine Eingabe', 'error');
            return 1;
        }

        let lines = content === '' ? [] : content.split(/\r?\n/);
        lines.sort((a, b) => {
            let cmp: number;
            if (numeric) {
                const na = parseFloat(a);
                const nb = parseFloat(b);
                cmp = (Number.isNaN(na) ? 0 : na) - (Number.isNaN(nb) ? 0 : nb);
                if (cmp === 0) cmp = a.localeCompare(b);
            } else {
                cmp = a.localeCompare(b);
            }
            return reverse ? -cmp : cmp;
        });

        if (unique) {
            lines = lines.filter((line, idx) => idx === 0 || line !== lines[idx - 1]);
        }

        lines.forEach(l => this.addOutput(l, 'output'));
        return 0;
    }

    uniqLines(args: string[] = [], stdin?: string): number {
        let showCount = false;
        let ignoreCase = false;
        let pathArg: string | undefined;

        for (const arg of args) {
            if (arg.startsWith('-') && arg !== '-') {
                for (const flag of arg.slice(1)) {
                    if (flag === 'c') showCount = true;
                    else if (flag === 'i') ignoreCase = true;
                    else {
                        this.addOutput(`uniq: ungültige Option -- ${flag}`, 'error');
                        return 1;
                    }
                }
                continue;
            }
            if (!pathArg) pathArg = arg;
            else {
                this.addOutput('uniq: zu viele Operanden', 'error');
                return 1;
            }
        }

        const content =
            pathArg !== undefined
                ? VirtualFS.readFile(this.vfsResolve(pathArg))
                : typeof stdin === 'string'
                  ? stdin
                  : null;
        if (content === null) {
            this.addOutput('uniq: Datei nicht gefunden oder keine Eingabe', 'error');
            return 1;
        }

        const lines = content === '' ? [] : content.split(/\r?\n/);
        const groups: Array<{ line: string; count: number }> = [];
        for (const line of lines) {
            const last = groups[groups.length - 1];
            const same =
                last !== undefined &&
                (ignoreCase ? last.line.toLowerCase() === line.toLowerCase() : last.line === line);
            if (same && last) {
                last.count++;
            } else {
                groups.push({ line, count: 1 });
            }
        }

        groups.forEach(g => {
            this.addOutput(
                showCount ? `${String(g.count).padStart(4, ' ')} ${g.line}` : g.line,
                'output'
            );
        });
        return 0;
    }

    findFiles(args: string[] = []): number {
        let rootArg = '.';
        let namePattern: string | undefined;
        let nameIgnoreCase = false;
        let typeFilter: 'f' | 'd' | undefined;
        let maxDepth: number | undefined;

        let i = 0;
        if (args[0] && !args[0].startsWith('-')) {
            rootArg = args[0];
            i = 1;
        }

        for (; i < args.length; i++) {
            const arg = args[i] ?? '';
            if (arg === '-name' || arg === '-iname') {
                const next = args[i + 1];
                if (!next) {
                    this.addOutput(`find: fehlendes Argument für ${arg}`, 'error');
                    return 1;
                }
                namePattern = next;
                nameIgnoreCase = arg === '-iname';
                i++;
            } else if (arg === '-type') {
                const next = args[i + 1];
                if (next !== 'f' && next !== 'd') {
                    this.addOutput(`find: ungültiger Typ: ${next ?? ''}`, 'error');
                    return 1;
                }
                typeFilter = next;
                i++;
            } else if (arg === '-maxdepth') {
                const val = Number(args[i + 1]);
                if (!Number.isFinite(val) || val < 0) {
                    this.addOutput('find: ungültige Tiefe für -maxdepth', 'error');
                    return 1;
                }
                maxDepth = Math.floor(val);
                i++;
            } else {
                this.addOutput(`find: unbekannte Option: ${arg}`, 'error');
                return 1;
            }
        }

        const resolvedRoot = this.vfsResolve(rootArg);
        const rootItem = VirtualFS.get(resolvedRoot);
        if (!rootItem) {
            this.addOutput(`find: ${rootArg}: Datei oder Verzeichnis nicht gefunden`, 'error');
            return 1;
        }

        const baseRegex = namePattern ? globPatternToRegExp(namePattern) : null;
        const nameRegex = baseRegex
            ? nameIgnoreCase
                ? new RegExp(baseRegex.source, 'i')
                : baseRegex
            : null;
        const displayRoot =
            rootArg.endsWith('/') && rootArg !== '/' ? rootArg.slice(0, -1) : rootArg;

        const walk = (absPath: string, displayPath: string, depth: number): void => {
            const item = VirtualFS.get(absPath);
            if (!item) return;

            const baseName = absPath === '/' ? '/' : absPath.split('/').pop() || displayPath;
            const matchesType =
                !typeFilter ||
                (typeFilter === 'f' && item.type === 'file') ||
                (typeFilter === 'd' && item.type === 'folder');
            const matchesName = !nameRegex || nameRegex.test(baseName);

            if (matchesType && matchesName) {
                this.addOutput(displayPath, 'output');
            }

            if (item.type !== 'folder') return;
            if (maxDepth !== undefined && depth >= maxDepth) return;

            const children = VirtualFS.list(absPath);
            for (const name of Object.keys(children).sort((a, b) => a.localeCompare(b))) {
                const childAbs = absPath === '/' ? `/${name}` : `${absPath}/${name}`;
                const childDisplay = displayPath === '/' ? `/${name}` : `${displayPath}/${name}`;
                walk(childAbs, childDisplay, depth + 1);
            }
        };

        walk(resolvedRoot, displayRoot, 0);
        return 0;
    }

    showHistory(args: string[] = []): number {
        if (args[0] === '-c') {
            this.commandHistory = [];
            this.historyIndex = 0;
            return 0;
        }

        let limit = this.commandHistory.length;
        if (args[0] !== undefined) {
            const n = Number(args[0]);
            if (!Number.isFinite(n) || n < 0) {
                this.addOutput(`history: ungültige Anzahl: ${args[0]}`, 'error');
                return 1;
            }
            limit = Math.floor(n);
        }

        const startIdx = Math.max(0, this.commandHistory.length - limit);
        for (let i = startIdx; i < this.commandHistory.length; i++) {
            const entry = this.commandHistory[i];
            if (entry !== undefined) {
                this.addOutput(`${String(i + 1).padStart(4, ' ')}  ${entry}`, 'output');
            }
        }
        return 0;
    }

    showEnv(): void {
        Object.keys(this.env)
            .sort((a, b) => a.localeCompare(b))
            .forEach(key => {
                this.addOutput(`${key}=${this.env[key] ?? ''}`, 'output');
            });
    }

    exportVars(args: string[] = []): number {
        if (args.length === 0) {
            Object.keys(this.env)
                .sort((a, b) => a.localeCompare(b))
                .forEach(key => {
                    this.addOutput(`export ${key}="${this.env[key] ?? ''}"`, 'output');
                });
            return 0;
        }

        for (const arg of args) {
            const eqIdx = arg.indexOf('=');
            if (eqIdx === -1) {
                if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(arg)) {
                    this.addOutput(`export: ungültiger Bezeichner: ${arg}`, 'error');
                    return 1;
                }
                if (!(arg in this.env)) this.env[arg] = '';
            } else {
                const key = arg.slice(0, eqIdx);
                const val = arg.slice(eqIdx + 1);
                if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
                    this.addOutput(`export: ungültiger Bezeichner: ${key}`, 'error');
                    return 1;
                }
                this.env[key] = val;
            }
        }

        this.updatePrompt();
        return 0;
    }

    unsetVars(args: string[] = []): number {
        if (args.length === 0) {
            this.addOutput('unset: fehlender Variablenname', 'error');
            return 1;
        }
        for (const key of args) {
            if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
                this.addOutput(`unset: ungültiger Bezeichner: ${key}`, 'error');
                return 1;
            }
            delete this.env[key];
        }
        this.updatePrompt();
        return 0;
    }

    which(args: string[] = []): number {
        if (args.length === 0) {
            this.addOutput('which: fehlender Befehlsname', 'error');
            return 1;
        }

        let exitCode = 0;
        for (const name of args) {
            if (!TerminalSession.AVAILABLE_COMMANDS.includes(name)) {
                this.addOutput(`${name} not found`, 'error');
                exitCode = 1;
            } else if (TerminalSession.BUILTIN_COMMANDS.has(name)) {
                this.addOutput(`${name}: shell built-in command`, 'output');
            } else {
                this.addOutput(`/usr/bin/${name}`, 'output');
            }
        }
        return exitCode;
    }

    showDate(): void {
        this.addOutput(new Date().toString(), 'output');
    }

    head(args: string[] = [], stdin?: string): void {
        let lineCount = 10;
        let pathArg: string | undefined;

        for (let i = 0; i < args.length; i++) {
            const arg = args[i] ?? '';
            if (arg === '-n') {
                const val = Number(args[i + 1]);
                if (!Number.isFinite(val) || val < 0) {
                    this.addOutput('head: ungültige Zeilenanzahl', 'error');
                    return;
                }
                lineCount = Math.floor(val);
                i++;
                continue;
            }

            if (arg.startsWith('-n') && arg.length > 2) {
                const val = Number(arg.slice(2));
                if (!Number.isFinite(val) || val < 0) {
                    this.addOutput('head: ungültige Zeilenanzahl', 'error');
                    return;
                }
                lineCount = Math.floor(val);
                continue;
            }

            if (!pathArg) pathArg = arg;
            else {
                this.addOutput('head: zu viele Operanden', 'error');
                return;
            }
        }

        const content =
            pathArg !== undefined
                ? VirtualFS.readFile(this.vfsResolve(pathArg))
                : typeof stdin === 'string'
                  ? stdin
                  : null;

        if (content === null) {
            this.addOutput('head: Datei nicht gefunden oder keine Eingabe', 'error');
            return;
        }

        const lines = content.split(/\r?\n/).slice(0, lineCount);
        lines.forEach(line => this.addOutput(line, 'output'));
    }

    tail(args: string[] = [], stdin?: string): void {
        let lineCount = 10;
        let pathArg: string | undefined;

        for (let i = 0; i < args.length; i++) {
            const arg = args[i] ?? '';
            if (arg === '-n') {
                const val = Number(args[i + 1]);
                if (!Number.isFinite(val) || val < 0) {
                    this.addOutput('tail: ungültige Zeilenanzahl', 'error');
                    return;
                }
                lineCount = Math.floor(val);
                i++;
                continue;
            }

            if (arg.startsWith('-n') && arg.length > 2) {
                const val = Number(arg.slice(2));
                if (!Number.isFinite(val) || val < 0) {
                    this.addOutput('tail: ungültige Zeilenanzahl', 'error');
                    return;
                }
                lineCount = Math.floor(val);
                continue;
            }

            if (!pathArg) pathArg = arg;
            else {
                this.addOutput('tail: zu viele Operanden', 'error');
                return;
            }
        }

        const content =
            pathArg !== undefined
                ? VirtualFS.readFile(this.vfsResolve(pathArg))
                : typeof stdin === 'string'
                  ? stdin
                  : null;

        if (content === null) {
            this.addOutput('tail: Datei nicht gefunden oder keine Eingabe', 'error');
            return;
        }

        const lines = content.split(/\r?\n/);
        lines.slice(Math.max(lines.length - lineCount, 0)).forEach(line => this.addOutput(line));
    }

    uname(args: string[] = []): void {
        const showAll = args.includes('-a');
        if (showAll) {
            this.addOutput(
                'Darwin portfolio.local 23.0.0 Darwin Kernel Version 23.0.0: VirtualFS x86_64',
                'output'
            );
            return;
        }
        this.addOutput('Darwin', 'output');
    }

    updatePrompt(): void {
        // Update prompt element directly without full VDOM re-render
        const prompt = this.element?.querySelector('.terminal-prompt') as HTMLElement | null;
        if (prompt) {
            prompt.textContent = this._getPrompt();
        }
    }

    // ---------------------------
    // VirtualFS helpers & cmds
    // ---------------------------
    private vfsResolve(path?: string): string {
        // Default to current folder
        if (!path || path.trim() === '' || path === '.') {
            return this.normalizeLegacyPath(this.vfsCwd);
        }

        // Handle tilde expansion for home directory
        let raw = path.trim();
        if (raw === '~') return TerminalSession.HOME_DIR;
        if (raw.startsWith('~/')) raw = TerminalSession.HOME_DIR + '/' + raw.slice(2);

        raw = this.normalizeLegacyPath(raw);

        // Absolute path starts with /
        if (raw.startsWith('/')) {
            // Resolve '.' and '..'
            const parts = raw.split('/').filter(Boolean);
            const resolved: string[] = [];
            for (const p of parts) {
                if (p === '.') continue;
                if (p === '..') {
                    if (resolved.length > 0) resolved.pop();
                } else {
                    resolved.push(p);
                }
            }
            return '/' + resolved.join('/');
        }

        // Relative path: append to current directory
        const base = this.normalizeLegacyPath(this.vfsCwd).split('/').filter(Boolean);
        const parts = raw.split('/').filter(Boolean);
        const combined = [...base, ...parts];

        // Resolve '.' and '..'
        const resolved: string[] = [];
        for (const p of combined) {
            if (p === '.') continue;
            if (p === '..') {
                if (resolved.length > 0) resolved.pop();
            } else {
                resolved.push(p);
            }
        }
        return '/' + resolved.join('/');
    }

    touch(paths?: string[] | string): number {
        const list = Array.isArray(paths) ? paths : paths ? [paths] : [];
        if (list.length === 0) {
            this.addOutput('Pfad/Dateiname fehlt', 'error');
            return 1;
        }

        let exitCode = 0;
        for (const path of list) {
            const target = this.vfsResolve(path);
            const existing = VirtualFS.get(target);
            if (existing) {
                if (existing.type === 'folder') {
                    this.addOutput(`touch: ${target}: Ist ein Verzeichnis`, 'error');
                    exitCode = 1;
                    continue;
                }
                // Unix-like touch behavior: update mtime when file already exists.
                VirtualFS.writeFile(target, existing.content);
                continue;
            }

            const parts = target.split('/');
            const name = parts.pop() as string;
            const parentPath = parts.join('/');
            const parent = VirtualFS.getFolder(parentPath);
            if (!parent) {
                this.addOutput(`Übergeordnetes Verzeichnis nicht gefunden: ${parentPath}`, 'error');
                exitCode = 1;
                continue;
            }

            const ok = VirtualFS.createFile([...parts, name].join('/'), '');
            if (!ok) {
                this.addOutput(`Konnte Datei nicht erstellen: ${target}`, 'error');
                exitCode = 1;
            }
        }
        return exitCode;
    }

    mkdir(args: string[] | string): void {
        const argv = Array.isArray(args) ? args : args ? [args] : [];
        let createParents = false;
        const operands: string[] = [];

        for (const arg of argv) {
            if (arg.startsWith('-') && arg !== '-') {
                for (const flag of arg.slice(1)) {
                    if (flag === 'p') createParents = true;
                    else {
                        this.addOutput(`mkdir: ungültige Option -- ${flag}`, 'error');
                        return;
                    }
                }
            } else {
                operands.push(arg);
            }
        }

        if (operands.length === 0) {
            this.addOutput('mkdir: fehlender Operand', 'error');
            return;
        }

        for (const operand of operands) {
            const target = this.vfsResolve(operand);

            if (createParents) {
                const parts = target.split('/').filter(Boolean);
                let current = '/';
                let failed = false;
                for (const part of parts) {
                    const next = current === '/' ? `/${part}` : `${current}/${part}`;
                    const item = VirtualFS.get(next);
                    if (!item) {
                        if (!VirtualFS.createFolder(next)) {
                            this.addOutput(`Konnte Verzeichnis nicht erstellen: ${next}`, 'error');
                            failed = true;
                            break;
                        }
                    } else if (item.type !== 'folder') {
                        this.addOutput(`mkdir: ${next}: Kein Verzeichnis`, 'error');
                        failed = true;
                        break;
                    }
                    current = next;
                }
                if (failed) return;
                continue;
            }

            const parts = target.split('/');
            const name = parts.pop() as string;
            const parentPath = parts.join('/');
            const parent = VirtualFS.getFolder(parentPath);
            if (!parent) {
                this.addOutput(`Übergeordnetes Verzeichnis nicht gefunden: ${parentPath}`, 'error');
                return;
            }
            const ok = VirtualFS.createFolder([...parts, name].join('/'));
            if (!ok) {
                this.addOutput(`Konnte Verzeichnis nicht erstellen: ${target}`, 'error');
                return;
            }
        }
    }

    rm(args: string[] | string): void {
        const argv = Array.isArray(args) ? args : args ? [args] : [];
        let recursive = false;
        let force = false;
        const operands: string[] = [];

        for (const arg of argv) {
            if (arg.startsWith('-') && arg !== '-') {
                for (const flag of arg.slice(1)) {
                    if (flag === 'r' || flag === 'R') recursive = true;
                    else if (flag === 'f') force = true;
                    else {
                        this.addOutput(`rm: ungültige Option -- ${flag}`, 'error');
                        return;
                    }
                }
            } else {
                operands.push(arg);
            }
        }

        if (operands.length === 0) {
            this.addOutput('rm: fehlender Operand', 'error');
            return;
        }

        for (const operand of operands) {
            const target = this.vfsResolve(operand);
            const item = VirtualFS.get(target);
            if (!item) {
                if (!force) {
                    this.addOutput(
                        `rm: ${operand}: Datei oder Verzeichnis nicht gefunden`,
                        'error'
                    );
                }
                continue;
            }

            if (item.type === 'folder' && !recursive) {
                this.addOutput(`rm: ${operand}: ist ein Verzeichnis (nutze -r)`, 'error');
                continue;
            }

            const ok = VirtualFS.delete(target);
            if (!ok && !force) this.addOutput(`Konnte nicht löschen: ${target}`, 'error');
        }
    }

    cp(args: string[]): void {
        let recursive = false;
        const operands: string[] = [];

        for (const arg of args) {
            if (arg.startsWith('-') && arg !== '-') {
                for (const flag of arg.slice(1)) {
                    if (flag === 'r' || flag === 'R') recursive = true;
                    else {
                        this.addOutput(`cp: ungültige Option -- ${flag}`, 'error');
                        return;
                    }
                }
            } else {
                operands.push(arg);
            }
        }

        if (operands.length !== 2) {
            this.addOutput('cp: erwartet genau 2 Operanden: <src> <dst>', 'error');
            return;
        }

        const src = this.vfsResolve(operands[0]);
        const dstRaw = this.vfsResolve(operands[1]);
        const srcItem = VirtualFS.get(src);
        if (!srcItem) {
            this.addOutput(`cp: Quelle nicht gefunden: ${operands[0]}`, 'error');
            return;
        }

        if (srcItem.type === 'folder' && !recursive) {
            this.addOutput('cp: Verzeichnis nur mit -r kopierbar', 'error');
            return;
        }

        const srcBase = src.split('/').filter(Boolean).pop() || '';
        const dstItem = VirtualFS.get(dstRaw);
        const dst = dstItem?.type === 'folder' ? `${dstRaw}/${srcBase}` : dstRaw;

        if (srcItem.type === 'file') {
            const parent = VirtualFS.getFolder(this.parentPath(dst));
            if (!parent) {
                this.addOutput(
                    `cp: Zielverzeichnis nicht gefunden: ${this.parentPath(dst)}`,
                    'error'
                );
                return;
            }

            const existing = VirtualFS.get(dst);
            if (existing) {
                if (existing.type === 'folder') {
                    this.addOutput(`cp: Ziel ist ein Verzeichnis: ${dst}`, 'error');
                    return;
                }
                VirtualFS.delete(dst);
            }

            if (!VirtualFS.createFile(dst, srcItem.content, srcItem.icon || '📝')) {
                this.addOutput(`cp: Konnte Datei nicht kopieren: ${dst}`, 'error');
            }
            return;
        }

        this.copyFolderRecursive(src, dst);
    }

    private copyFolderRecursive(srcPath: string, dstPath: string): void {
        const srcFolder = VirtualFS.getFolder(srcPath);
        if (!srcFolder) {
            this.addOutput(`cp: Quelle ist kein Verzeichnis: ${srcPath}`, 'error');
            return;
        }

        const existingDst = VirtualFS.get(dstPath);
        if (existingDst && existingDst.type !== 'folder') {
            VirtualFS.delete(dstPath);
        }
        if (!existingDst && !VirtualFS.createFolder(dstPath, srcFolder.icon || '📁')) {
            this.addOutput(`cp: Konnte Zielverzeichnis nicht erstellen: ${dstPath}`, 'error');
            return;
        }

        const children = VirtualFS.list(srcPath);
        for (const [name, child] of Object.entries(children)) {
            const srcChild = `${srcPath}/${name}`;
            const dstChild = `${dstPath}/${name}`;

            if (child.type === 'file') {
                const existing = VirtualFS.get(dstChild);
                if (existing) VirtualFS.delete(dstChild);
                VirtualFS.createFile(dstChild, child.content, child.icon || '📝');
            } else {
                this.copyFolderRecursive(srcChild, dstChild);
            }
        }
    }

    mv(args: string[]): void {
        if (args.length !== 2) {
            this.addOutput('mv: erwartet genau 2 Operanden: <src> <dst>', 'error');
            return;
        }

        const src = this.vfsResolve(args[0]);
        const dstRaw = this.vfsResolve(args[1]);
        const srcItem = VirtualFS.get(src);
        if (!srcItem) {
            this.addOutput(`mv: Quelle nicht gefunden: ${args[0]}`, 'error');
            return;
        }

        const srcBase = src.split('/').filter(Boolean).pop() || '';
        const dstItem = VirtualFS.get(dstRaw);
        const dst = dstItem?.type === 'folder' ? `${dstRaw}/${srcBase}` : dstRaw;

        if (srcItem.type === 'folder' && (dst === src || dst.startsWith(src + '/'))) {
            this.addOutput('mv: Ziel liegt innerhalb der Quelle', 'error');
            return;
        }

        if (srcItem.type === 'file') {
            const parent = VirtualFS.getFolder(this.parentPath(dst));
            if (!parent) {
                this.addOutput(
                    `mv: Zielverzeichnis nicht gefunden: ${this.parentPath(dst)}`,
                    'error'
                );
                return;
            }

            const existing = VirtualFS.get(dst);
            if (existing) VirtualFS.delete(dst);

            if (!VirtualFS.createFile(dst, srcItem.content, srcItem.icon || '📝')) {
                this.addOutput(`mv: Konnte Ziel nicht erstellen: ${dst}`, 'error');
                return;
            }

            VirtualFS.delete(src);
            return;
        }

        this.copyFolderRecursive(src, dst);
        VirtualFS.delete(src);
    }

    rmdir(args: string[]): void {
        let removeParents = false;
        const operands: string[] = [];

        for (const arg of args) {
            if (arg.startsWith('-') && arg !== '-') {
                for (const flag of arg.slice(1)) {
                    if (flag === 'p') removeParents = true;
                    else {
                        this.addOutput(`rmdir: ungültige Option -- ${flag}`, 'error');
                        return;
                    }
                }
            } else {
                operands.push(arg);
            }
        }

        if (operands.length === 0) {
            this.addOutput('rmdir: fehlender Operand', 'error');
            return;
        }

        for (const operand of operands) {
            let target = this.vfsResolve(operand);
            while (true) {
                const dir = VirtualFS.getFolder(target);
                if (!dir) {
                    this.addOutput(`rmdir: Verzeichnis nicht gefunden: ${target}`, 'error');
                    break;
                }

                if (Object.keys(dir.children || {}).length > 0) {
                    this.addOutput(`rmdir: Verzeichnis nicht leer: ${target}`, 'error');
                    break;
                }

                if (!VirtualFS.delete(target)) {
                    this.addOutput(`rmdir: Konnte nicht löschen: ${target}`, 'error');
                    break;
                }

                if (!removeParents) break;
                const parent = this.parentPath(target);
                if (parent === '/' || parent === '/home' || parent === '/Users') break;
                target = parent;
            }
        }
    }

    /**
     * Get parent path of a given path
     */
    private parentPath(path: string): string {
        const parts = path.split('/').filter(Boolean);
        parts.pop();
        return parts.length > 0 ? '/' + parts.join('/') : '/';
    }
    /**
     * Serialize session state
     */
    serialize(): TabState {
        return {
            ...super.serialize(),
            currentPath: this.vfsCwd,
            commandHistory: this.commandHistory,
            vfsCwd: this.vfsCwd,
            previousVfsCwd: this.previousVfsCwd,
            lastExecutedCommand: this.lastExecutedCommand,
            env: { ...this.env },
            lastExitCode: this.lastExitCode,
        } as TabState;
    }

    static deserialize(state: TabState & Record<string, unknown>): TerminalSession {
        const session = new TerminalSession({
            id: state['id'] as string | undefined,
            title: state['title'] as string | undefined,
        });

        // Use vfsCwd if available, otherwise fall back to currentPath.
        const restoredVfsCwd =
            typeof state['vfsCwd'] === 'string'
                ? (state['vfsCwd'] as string)
                : typeof state['currentPath'] === 'string'
                  ? (state['currentPath'] as string)
                  : TerminalSession.HOME_DIR;
        session.vfsCwd = session.resolveExistingDirectory(restoredVfsCwd);

        if (typeof state['previousVfsCwd'] === 'string') {
            session.previousVfsCwd = session.resolveExistingDirectory(state['previousVfsCwd']);
        } else {
            session.previousVfsCwd = session.vfsCwd;
        }

        if (state['env'] && typeof state['env'] === 'object' && !Array.isArray(state['env'])) {
            const restoredEnv: Record<string, string> = { ...session._createDefaultEnv() };
            for (const [k, v] of Object.entries(state['env'] as Record<string, unknown>)) {
                if (typeof v === 'string') restoredEnv[k] = v;
            }
            session.env = restoredEnv;
        }
        session.env['PWD'] = session.vfsCwd;
        session.env['OLDPWD'] = session.previousVfsCwd;

        if (typeof state['lastExitCode'] === 'number') {
            session.lastExitCode = state['lastExitCode'];
        }

        if (state['commandHistory']) {
            session.commandHistory = state['commandHistory'] as string[];
            session.historyIndex = session.commandHistory.length;
        }

        if (typeof state['lastExecutedCommand'] === 'string') {
            session.lastExecutedCommand = state['lastExecutedCommand'] as string;
        } else if (session.commandHistory.length > 0) {
            const lastCommand = session.commandHistory[session.commandHistory.length - 1];
            if (typeof lastCommand === 'string' && lastCommand.trim()) {
                session.lastExecutedCommand = lastCommand;
            }
        }

        session._updateTabTitle();

        return session;
    }

    /**
     * Focus terminal input when tab is shown
     */
    protected onShow(): void {
        if (this.inputElement && typeof this.inputElement.focus === 'function') {
            this.inputElement.focus();
        }
    }
}

// Export to window
window.TerminalSession = TerminalSession;
