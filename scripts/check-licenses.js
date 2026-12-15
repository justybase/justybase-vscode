#!/usr/bin/env node
'use strict';

/**
 * Checks the license metadata for the core package, workspace packages,
 * companion extension manifests, and production dependency lockfile entries.
 *
 * The check is intentionally dependency-free and offline: it reads manifests
 * and lockfiles instead of downloading tarballs. A small override table covers
 * legacy packages whose published metadata omits the license field but whose
 * distributed LICENSE and package metadata are verified in the repository
 * evidence below.
 */
const fs = require('node:fs');
const path = require('node:path');

const REPOSITORY_ROOT = path.resolve(__dirname, '..');

const ALLOWED_SPDX_IDENTIFIERS = new Set([
    '0BSD',
    'Apache-2.0',
    'BSD-2-Clause',
    'BSD-3-Clause',
    'BlueOak-1.0.0',
    'EPL-2.0',
    'ISC',
    'MIT',
    'Unlicense',
    'UPL-1.0',
    'Zlib',
]);

// License expressions with `WITH` are accepted only when the exception is
// explicitly listed here; the repository currently has none.
const ALLOWED_SPDX_EXCEPTIONS = new Set();

// These two packages are transitive production dependencies of the Snowflake
// companion. Their published package.json metadata omits a license field, but
// the distributed packages contain the verified license texts:
// - browser-request@0.3.3: LICENSE is Apache License 2.0 (upstream
//   iriscouch/browser-request, forked from request/request).
// - simple-lru-cache@0.0.2: package.json `licenses` is MIT and LICENSE is MIT.
const KNOWN_LICENSE_METADATA_OVERRIDES = new Map([
    ['browser-request@0.3.3', 'Apache-2.0'],
    ['simple-lru-cache@0.0.2', 'MIT'],
]);

function normalizeLicenseValue(value) {
    if (typeof value === 'string') {
        return value.trim();
    }
    if (Array.isArray(value)) {
        return value
            .map(entry => normalizeLicenseValue(entry))
            .filter(Boolean)
            .join(' OR ');
    }
    if (value && typeof value === 'object') {
        const candidate = value.type
            ?? value.id
            ?? value.name
            ?? value.license?.type
            ?? value.license?.id
            ?? value.license?.name;
        return typeof candidate === 'string' ? candidate.trim() : '';
    }
    return '';
}

function manifestLicense(manifest) {
    if (!manifest || typeof manifest !== 'object') {
        return '';
    }
    return normalizeLicenseValue(manifest.license ?? manifest.licenses);
}

function tokenizeSpdxExpression(expression) {
    const tokens = [];
    let index = 0;
    while (index < expression.length) {
        const character = expression[index];
        if (/\s/u.test(character)) {
            index += 1;
            continue;
        }
        if (character === '(' || character === ')') {
            tokens.push(character);
            index += 1;
            continue;
        }
        const match = /^[A-Za-z0-9][A-Za-z0-9.+-]*/u.exec(expression.slice(index));
        if (!match) {
            throw new Error(`Invalid license expression near '${expression.slice(index)}'.`);
        }
        const token = match[0];
        index += token.length;
        if (token === 'AND' || token === 'OR' || token === 'WITH') {
            tokens.push(token);
        } else {
            tokens.push(token);
        }
    }
    return tokens;
}

function evaluateLicenseExpression(expression, options = {}) {
    const allowedIdentifiers = options.allowedIdentifiers ?? ALLOWED_SPDX_IDENTIFIERS;
    const allowedExceptions = options.allowedExceptions ?? ALLOWED_SPDX_EXCEPTIONS;
    if (typeof expression !== 'string' || expression.trim().length === 0) {
        return false;
    }
    const tokens = tokenizeSpdxExpression(expression);
    let position = 0;

    const peek = () => tokens[position];
    const consume = expected => {
        const token = tokens[position];
        if (token !== expected) {
            throw new Error(`Expected '${expected}' in license expression '${expression}'.`);
        }
        position += 1;
    };

    const parseAtom = () => {
        const token = peek();
        if (token === '(') {
            consume('(');
            const value = parseOr();
            consume(')');
            return value;
        }
        if (!token || token === ')' || token === 'AND' || token === 'OR' || token === 'WITH') {
            throw new Error(`Unexpected token '${token ?? 'end'}' in license expression '${expression}'.`);
        }
        position += 1;
        // A trailing '+' is an SPDX "or later" operator; evaluate the base id.
        const identifier = token.endsWith('+') ? token.slice(0, -1) : token;
        return allowedIdentifiers.has(identifier);
    };

    const parseWith = () => {
        const base = parseAtom();
        if (peek() === 'WITH') {
            position += 1;
            const exception = peek();
            if (!exception || exception === ')' || exception === 'AND' || exception === 'OR') {
                throw new Error(`Missing license exception in license expression '${expression}'.`);
            }
            position += 1;
            return base && allowedExceptions.has(exception);
        }
        return base;
    };

    const parseAnd = () => {
        let value = parseWith();
        while (peek() === 'AND') {
            position += 1;
            const right = parseWith();
            value = value && right;
        }
        return value;
    };

    const parseOr = () => {
        let value = parseAnd();
        while (peek() === 'OR') {
            position += 1;
            const right = parseAnd();
            value = value || right;
        }
        return value;
    };

    const result = parseOr();
    if (position !== tokens.length) {
        throw new Error(`Unexpected token '${tokens[position]}' in license expression '${expression}'.`);
    }
    return result;
}

function packageNameFromLockKey(key) {
    const marker = 'node_modules/';
    const markerIndex = key.lastIndexOf(marker);
    if (markerIndex < 0) {
        return key;
    }
    const tail = key.slice(markerIndex + marker.length);
    const segments = tail.split('/');
    return segments[0]?.startsWith('@') ? segments.slice(0, 2).join('/') : segments[0];
}

function readJsonFile(filePath) {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function loadInstalledPackageLicense(rootDir, lockKey) {
    try {
        const installedManifestPath = path.join(rootDir, ...lockKey.split('/'), 'package.json');
        if (!fs.existsSync(installedManifestPath)) {
            return '';
        }
        return manifestLicense(readJsonFile(installedManifestPath));
    } catch {
        return '';
    }
}

function inspectPackageLock({
    rootDir,
    lockPath,
    displayPath,
    errors,
    checked,
    overridesUsed,
    skippedDev,
}) {
    if (!fs.existsSync(lockPath)) {
        return;
    }
    const lock = readJsonFile(lockPath);
    const lockPackages = lock.packages && typeof lock.packages === 'object' ? lock.packages : {};
    for (const [lockKey, entry] of Object.entries(lockPackages)) {
        if (!lockKey || !entry || typeof entry !== 'object') {
            continue;
        }
        if (entry.link) {
            const targetDir = path.resolve(path.dirname(lockPath), entry.resolved ?? '');
            const targetManifestPath = path.join(targetDir, 'package.json');
            if (!fs.existsSync(targetManifestPath)) {
                errors.push(`${displayPath}: ${lockKey} links to missing package '${entry.resolved}'.`);
                continue;
            }
            const targetManifest = readJsonFile(targetManifestPath);
            const license = manifestLicense(targetManifest);
            const displayName = targetManifest.name ?? lockKey;
            if (!license) {
                errors.push(`${displayPath}: ${displayName} has no license metadata.`);
                continue;
            }
            try {
                if (!evaluateLicenseExpression(license)) {
                    errors.push(`${displayPath}: ${displayName} uses disallowed license '${license}'.`);
                } else {
                    checked.entries += 1;
                }
            } catch (error) {
                errors.push(`${displayPath}: ${displayName} has invalid license '${license}': ${error.message}`);
            }
            continue;
        }
        if (entry.dev === true) {
            skippedDev.entries += 1;
            continue;
        }
        const name = entry.name ?? packageNameFromLockKey(lockKey);
        const version = entry.version ?? '';
        const displayName = version ? `${name}@${version}` : name;
        let license = normalizeLicenseValue(entry.license);
        if (!license) {
            const override = KNOWN_LICENSE_METADATA_OVERRIDES.get(displayName);
            if (override) {
                license = override;
                overridesUsed.push(`${displayName} -> ${override} (${displayPath})`);
            }
        }
        if (!license) {
            license = loadInstalledPackageLicense(rootDir, lockKey);
        }
        if (!license) {
            errors.push(`${displayPath}: ${displayName} (${lockKey}) has no license metadata.`);
            continue;
        }
        try {
            if (!evaluateLicenseExpression(license)) {
                errors.push(`${displayPath}: ${displayName} uses disallowed license '${license}'.`);
            } else {
                checked.entries += 1;
            }
        } catch (error) {
            errors.push(`${displayPath}: ${displayName} has invalid license '${license}': ${error.message}`);
        }
    }
}

function checkLicenses({ rootDir = REPOSITORY_ROOT } = {}) {
    const errors = [];
    const checked = { entries: 0 };
    const overridesUsed = [];
    const skippedDev = { entries: 0 };
    const manifestsChecked = [];

    const rootManifestPath = path.join(rootDir, 'package.json');
    if (!fs.existsSync(rootManifestPath)) {
        throw new Error(`Missing package.json in ${rootDir}.`);
    }
    const rootManifest = readJsonFile(rootManifestPath);
    const rootLicense = manifestLicense(rootManifest);
    manifestsChecked.push(rootManifestPath);
    if (!rootLicense) {
        errors.push('package.json: root package has no license metadata.');
    } else if (!evaluateLicenseExpression(rootLicense)) {
        errors.push(`package.json: root package uses disallowed license '${rootLicense}'.`);
    }

    // The root lockfile already lists workspace packages, but their manifests
    // remain the authoritative license declaration, so verify them directly.
    const packagesDir = path.join(rootDir, 'packages');
    if (fs.existsSync(packagesDir)) {
        for (const entry of fs.readdirSync(packagesDir, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            const manifestPath = path.join(packagesDir, entry.name, 'package.json');
            if (!fs.existsSync(manifestPath)) continue;
            manifestsChecked.push(manifestPath);
            const manifest = readJsonFile(manifestPath);
            const license = manifestLicense(manifest);
            if (!license) {
                errors.push(`${path.relative(rootDir, manifestPath)}: workspace package has no license metadata.`);
            } else if (!evaluateLicenseExpression(license)) {
                errors.push(`${path.relative(rootDir, manifestPath)}: disallowed license '${license}'.`);
            }
        }
    }

    const extensionsDir = path.join(rootDir, 'extensions');
    const extensionDirectories = [];
    if (fs.existsSync(extensionsDir)) {
        for (const entry of fs.readdirSync(extensionsDir, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            const extensionDir = path.join(extensionsDir, entry.name);
            const manifestPath = path.join(extensionDir, 'package.json');
            if (!fs.existsSync(manifestPath)) continue;
            extensionDirectories.push(extensionDir);
            manifestsChecked.push(manifestPath);
            const manifest = readJsonFile(manifestPath);
            const license = manifestLicense(manifest);
            if (!license) {
                errors.push(`${path.relative(rootDir, manifestPath)}: extension package has no license metadata.`);
            } else if (!evaluateLicenseExpression(license)) {
                errors.push(`${path.relative(rootDir, manifestPath)}: disallowed license '${license}'.`);
            }
        }
    }

    inspectPackageLock({
        rootDir,
        lockPath: path.join(rootDir, 'package-lock.json'),
        displayPath: 'package-lock.json',
        errors,
        checked,
        overridesUsed,
        skippedDev,
    });
    for (const extensionDir of extensionDirectories) {
        const lockPath = path.join(extensionDir, 'package-lock.json');
        if (!fs.existsSync(lockPath)) continue;
        inspectPackageLock({
            rootDir: extensionDir,
            lockPath,
            displayPath: path.relative(rootDir, lockPath).replaceAll('\\', '/'),
            errors,
            checked,
            overridesUsed,
            skippedDev,
        });
    }

    return {
        errors,
        checkedEntries: checked.entries,
        skippedDevelopmentEntries: skippedDev.entries,
        manifestsChecked: manifestsChecked.length,
        overridesUsed,
    };
}

function main(argv = process.argv.slice(2)) {
    let rootDir = REPOSITORY_ROOT;
    for (let index = 0; index < argv.length; index += 1) {
        const argument = argv[index];
        if (argument === '--root') {
            const value = argv[index + 1];
            if (!value || value.startsWith('--')) throw new Error('Missing value for --root.');
            rootDir = path.resolve(value);
            index += 1;
        } else if (argument === '--help' || argument === '-h') {
            process.stdout.write('Usage: node scripts/check-licenses.js [--root <repository-root>]\n');
            return;
        } else {
            throw new Error(`Unknown argument: ${argument}`);
        }
    }
    const result = checkLicenses({ rootDir });
    if (result.errors.length > 0) {
        console.error('License check failed:');
        for (const error of result.errors) {
            console.error(` - ${error}`);
        }
        process.exitCode = 1;
        return;
    }
    console.log(
        `License check passed: ${result.manifestsChecked} manifest(s), `
        + `${result.checkedEntries} production dependency entry(ies), `
        + `${result.skippedDevelopmentEntries} development entry(ies) skipped.`,
    );
    if (result.overridesUsed.length > 0) {
        console.log(`Applied ${result.overridesUsed.length} documented metadata override(s):`);
        for (const override of result.overridesUsed) {
            console.log(` - ${override}`);
        }
    }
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
    ALLOWED_SPDX_IDENTIFIERS,
    KNOWN_LICENSE_METADATA_OVERRIDES,
    checkLicenses,
    evaluateLicenseExpression,
    manifestLicense,
    normalizeLicenseValue,
    packageNameFromLockKey,
};
