#!/usr/bin/env node
/**
 * Cross-platform helper to stop the dev server listening on 127.0.0.1:5173.
 *
 * Only the process that actually owns the listening socket is terminated, so
 * watch tasks (tsc, postcss, esbuild) and other Node processes stay alive.
 * The previous Windows task killed every `node.exe` process, which took down
 * the whole dev environment.
 */

const { execFileSync } = require('child_process');

const PORT = 5173;

/** @returns {number[]} PIDs listening on PORT (Windows, locale-independent). */
function findPidsWindows() {
    const script =
        `Get-NetTCPConnection -LocalPort ${PORT} -State Listen -ErrorAction SilentlyContinue ` +
        '| Select-Object -ExpandProperty OwningProcess -Unique';
    try {
        const out = execFileSync(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-Command', script],
            { encoding: 'utf8', windowsHide: true }
        );
        return out
            .split(/\r?\n/)
            .map(line => line.trim())
            .filter(line => /^\d+$/.test(line))
            .map(Number);
    } catch {
        // Fall back to netstat below (e.g. PowerShell unavailable or restricted).
        return findPidsWindowsNetstat();
    }
}

/**
 * Fallback for Windows without `Get-NetTCPConnection`.
 * Avoids parsing the localized state column: a listening socket is identified
 * by a local `:PORT` address and an unspecified remote address (`0.0.0.0:0`).
 */
function findPidsWindowsNetstat() {
    try {
        const out = execFileSync('netstat', ['-ano', '-p', 'tcp'], {
            encoding: 'utf8',
            windowsHide: true,
        });
        const pids = new Set();
        for (const line of out.split(/\r?\n/)) {
            const parts = line.trim().split(/\s+/);
            if (parts.length < 5 || parts[0] !== 'TCP') continue;
            const [, local, foreign, , pid] = parts;
            if (!local.endsWith(`:${PORT}`)) continue;
            if (!/^(0\.0\.0\.0|\[::\]):0$/.test(foreign)) continue;
            if (/^\d+$/.test(pid)) pids.add(Number(pid));
        }
        return [...pids];
    } catch {
        return [];
    }
}

/** @returns {number[]} PIDs listening on PORT (macOS/Linux via lsof). */
function findPidsUnix() {
    try {
        const out = execFileSync('lsof', ['-ti', `tcp:${PORT}`, '-sTCP:LISTEN'], {
            encoding: 'utf8',
        });
        return out
            .split(/\s+/)
            .filter(Boolean)
            .map(Number)
            .filter(pid => Number.isInteger(pid) && pid > 0);
    } catch {
        return [];
    }
}

function killPid(pid) {
    if (process.platform === 'win32') {
        // /T also terminates child processes spawned by the server wrapper.
        execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true,
        });
        return;
    }
    try {
        process.kill(pid, 'SIGTERM');
    } catch {
        process.kill(pid, 'SIGKILL');
    }
}

function main() {
    const pids = (process.platform === 'win32' ? findPidsWindows() : findPidsUnix()).filter(
        pid => pid !== process.pid
    );

    if (pids.length === 0) {
        console.log(`No server listening on :${PORT}`);
        return;
    }

    for (const pid of pids) {
        try {
            killPid(pid);
            console.log(`Stopped dev server (PID ${pid}) on :${PORT}`);
        } catch (err) {
            console.error(`Failed to stop PID ${pid}: ${err.message}`);
            process.exitCode = 1;
        }
    }
}

main();
