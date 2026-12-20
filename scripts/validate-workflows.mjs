#!/usr/bin/env node
/**
 * Validates that all GitHub Actions workflow files are syntactically valid YAML.
 *
 * Replaces the previous Ruby-based check (`ruby -e 'require "yaml"; ...'`),
 * which failed on machines without Ruby (e.g. default Windows setups).
 */

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { parseDocument } from 'yaml';

const WORKFLOW_DIR = path.resolve(process.cwd(), '.github/workflows');

let files;
try {
    files = readdirSync(WORKFLOW_DIR)
        .filter(name => /\.ya?ml$/i.test(name))
        .sort();
} catch (err) {
    console.error(`✗ Cannot read ${WORKFLOW_DIR}: ${err.message}`);
    process.exit(1);
}

if (files.length === 0) {
    console.error(`✗ No workflow files found in ${WORKFLOW_DIR}`);
    process.exit(1);
}

let failed = false;

for (const file of files) {
    const relative = path.posix.join('.github/workflows', file);
    const content = readFileSync(path.join(WORKFLOW_DIR, file), 'utf8');
    const doc = parseDocument(content, { prettyErrors: true });

    if (doc.errors.length > 0) {
        failed = true;
        for (const error of doc.errors) {
            console.error(`✗ ${relative}: ${error.message}`);
        }
        continue;
    }

    console.log(`OK ${relative}`);
}

if (failed) {
    process.exit(1);
}
