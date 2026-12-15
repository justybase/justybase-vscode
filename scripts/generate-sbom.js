#!/usr/bin/env node
'use strict';

/**
 * Generates a CycloneDX SBOM for the production dependency graph using npm's
 * built-in `npm sbom` implementation, normalizes the root component identity
 * from the extension manifest, validates the result, and writes it to disk.
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const REPOSITORY_ROOT = path.resolve(__dirname, '..');
const DEFAULT_OUTPUT = path.join('artifacts', 'sbom.cdx.json');
const MAX_BUFFER = 64 * 1024 * 1024;

function resolveNpmInvocation() {
    const npmExecPath = process.env.npm_execpath;
    if (npmExecPath && fs.existsSync(npmExecPath)) {
        return { command: process.execPath, prefixArgs: [npmExecPath], shell: false };
    }
    if (process.platform === 'win32') {
        const adjacentCli = path.join(
            path.dirname(process.execPath),
            'node_modules',
            'npm',
            'bin',
            'npm-cli.js',
        );
        if (fs.existsSync(adjacentCli)) {
            return { command: process.execPath, prefixArgs: [adjacentCli], shell: false };
        }
        return { command: 'npm.cmd', prefixArgs: [], shell: true };
    }
    return { command: 'npm', prefixArgs: [], shell: false };
}

function runNpmSbom({ rootDir = REPOSITORY_ROOT } = {}) {
    const npm = resolveNpmInvocation();
    const result = spawnSync(
        npm.command,
        [...npm.prefixArgs, 'sbom', '--omit=dev', '--sbom-format=cyclonedx'],
        {
            cwd: rootDir,
            encoding: 'utf8',
            maxBuffer: MAX_BUFFER,
            shell: npm.shell,
            windowsHide: true,
        },
    );
    if (result.error) {
        throw new Error(`Failed to run npm sbom: ${result.error.message}`);
    }
    if (result.status !== 0) {
        const detail = [result.stderr, result.stdout]
            .filter(value => typeof value === 'string' && value.trim().length > 0)
            .join('\n')
            .trim();
        throw new Error(
            `npm sbom exited with code ${result.status ?? 'unknown'}`
            + `${detail ? `: ${detail.slice(-2000)}` : '.'}`,
        );
    }
    return result.stdout;
}

function normalizeSbom(rawSbom, manifest) {
    if (!rawSbom || typeof rawSbom !== 'object') {
        throw new Error('npm sbom did not return a JSON object.');
    }
    if (rawSbom.bomFormat !== 'CycloneDX') {
        throw new Error(`Unexpected SBOM format '${rawSbom.bomFormat ?? 'missing'}'.`);
    }
    if (!Array.isArray(rawSbom.components)) {
        throw new Error('SBOM components are missing.');
    }
    const sbom = JSON.parse(JSON.stringify(rawSbom));
    sbom.metadata = sbom.metadata && typeof sbom.metadata === 'object' ? sbom.metadata : {};
    const component = sbom.metadata.component && typeof sbom.metadata.component === 'object'
        ? sbom.metadata.component
        : {};
    component.name = manifest.name;
    component.version = manifest.version;
    if (manifest.license) {
        component.licenses = Array.isArray(component.licenses) && component.licenses.length > 0
            ? component.licenses
            : [{ license: { id: manifest.license } }];
    }
    sbom.metadata.component = component;
    return sbom;
}

function validateSbom(sbom, manifest) {
    if (!sbom || typeof sbom !== 'object') {
        throw new Error('SBOM must be an object.');
    }
    if (sbom.bomFormat !== 'CycloneDX') {
        throw new Error(`SBOM bomFormat must be CycloneDX, got '${sbom.bomFormat ?? 'missing'}'.`);
    }
    if (typeof sbom.specVersion !== 'string' || sbom.specVersion.length === 0) {
        throw new Error('SBOM specVersion is missing.');
    }
    if (!Array.isArray(sbom.components) || sbom.components.length === 0) {
        throw new Error('SBOM must contain at least one component.');
    }
    if (!sbom.metadata || !sbom.metadata.component) {
        throw new Error('SBOM metadata.component is missing.');
    }
    if (manifest && (sbom.metadata.component.name !== manifest.name
        || sbom.metadata.component.version !== manifest.version)) {
        throw new Error(
            `SBOM root component '${sbom.metadata.component.name}@${sbom.metadata.component.version}' `
            + `does not match '${manifest.name}@${manifest.version}'.`,
        );
    }
    const seen = new Set();
    for (const component of sbom.components) {
        if (!component || typeof component !== 'object') {
            throw new Error('SBOM contains a non-object component.');
        }
        if (typeof component.name !== 'string' || component.name.length === 0
            || typeof component.version !== 'string' || component.version.length === 0) {
            throw new Error(`SBOM component is missing name/version: ${JSON.stringify(component).slice(0, 200)}`);
        }
        const identity = `${component.name}@${component.version}`;
        const key = `${identity}|${component.purl ?? ''}`;
        if (seen.has(key)) {
            throw new Error(`SBOM contains a duplicate component: ${key}`);
        }
        seen.add(key);
    }
    return sbom;
}

function generateSbom({ rootDir = REPOSITORY_ROOT, outputPath, runNpm = runNpmSbom } = {}) {
    const manifestPath = path.join(rootDir, 'package.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const rawSbom = JSON.parse(runNpm({ rootDir }));
    const sbom = normalizeSbom(rawSbom, manifest);
    validateSbom(sbom, manifest);
    const targetPath = outputPath
        ? path.resolve(outputPath)
        : path.join(rootDir, DEFAULT_OUTPUT);
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, `${JSON.stringify(sbom, null, 2)}\n`, 'utf8');
    return { sbom, outputPath: targetPath };
}

function main(argv = process.argv.slice(2)) {
    let outputPath;
    for (let index = 0; index < argv.length; index += 1) {
        const argument = argv[index];
        if (argument === '--help' || argument === '-h') {
            process.stdout.write('Usage: node scripts/generate-sbom.js [output-path]\n');
            return;
        }
        if (argument.startsWith('--')) {
            throw new Error(`Unknown argument: ${argument}`);
        }
        if (outputPath) {
            throw new Error('Only one output path may be provided.');
        }
        outputPath = argument;
    }
    const result = generateSbom({ outputPath });
    const licenses = result.sbom.components.filter(component => Array.isArray(component.licenses) && component.licenses.length > 0).length;
    console.log(
        `Generated CycloneDX ${result.sbom.specVersion} SBOM: `
        + `${result.sbom.components.length} components (${licenses} with license metadata) -> ${result.outputPath}`,
    );
}

if (require.main === module) {
    try {
        main();
    } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    }
}

module.exports = {
    DEFAULT_OUTPUT,
    generateSbom,
    normalizeSbom,
    resolveNpmInvocation,
    runNpmSbom,
    validateSbom,
};
