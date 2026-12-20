#!/usr/bin/env node
/**
 * Cross-platform cleanup of generated artifacts and installed dependencies.
 *
 * Uses Node's fs.rmSync instead of shell built-ins so it behaves the same on
 * Windows (PowerShell/cmd) and macOS/Linux, and keeps working while
 * `node_modules` itself is being removed (the script lives in `scripts/`).
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const TARGETS = [
    'node_modules',
    'dist',
    'test-results',
    'test-output.json',
    'playwright-report',
    'coverage',
    '.playwright-mcp',
];

for (const target of TARGETS) {
    const absolute = path.join(ROOT, target);
    if (!fs.existsSync(absolute)) {
        console.log(`⊘ ${target} not found`);
        continue;
    }
    try {
        // maxRetries/retryDelay handle transient Windows file locks (AV scanners, watchers).
        fs.rmSync(absolute, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
        console.log(`✓ Removed ${target}`);
    } catch (err) {
        console.error(`✗ Failed to remove ${target}: ${err.message}`);
        process.exitCode = 1;
    }
}
