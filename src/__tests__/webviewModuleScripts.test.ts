import * as fs from 'node:fs';
import * as path from 'node:path';

const REPOSITORY_ROOT = path.resolve(__dirname, '..', '..');

function collectTypeScriptFiles(directory: string): string[] {
    if (!fs.existsSync(directory)) {
        return [];
    }
    const files: string[] = [];
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const entryPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            files.push(...collectTypeScriptFiles(entryPath));
        } else if (entry.isFile() && /\.tsx?$/u.test(entry.name)) {
            files.push(entryPath);
        }
    }
    return files;
}

/**
 * Webview app entrypoints are bundled as ES modules so they can share chunks.
 * A classic script tag would fail on the emitted import statements, so keep
 * every app bundle loaded with `type="module"`.
 *
 * TanStack globals remain classic scripts by design: the Query History panel
 * reads them from `window` instead of bundling a second copy.
 */
describe('webview module entry scripts', () => {
    it('loads every webview app bundle as an ES module', () => {
        const roots = [
            path.join(REPOSITORY_ROOT, 'src', 'views'),
            path.join(REPOSITORY_ROOT, 'src', 'editors'),
        ];
        const extensionsRoot = path.join(REPOSITORY_ROOT, 'extensions');
        if (fs.existsSync(extensionsRoot)) {
            for (const entry of fs.readdirSync(extensionsRoot, { withFileTypes: true })) {
                if (entry.isDirectory()) {
                    roots.push(path.join(extensionsRoot, entry.name, 'src'));
                }
            }
        }

        const offenders: string[] = [];
        for (const file of roots.flatMap(collectTypeScriptFiles)) {
            const content = fs.readFileSync(file, 'utf8');
            for (const match of content.matchAll(/<script\b[^>]*\bsrc=[^>]*>/gu)) {
                const tag = match[0];
                if (/tanstack(?:Table|Virtual)Uri|tanstack-(?:table|virtual)-core/u.test(tag)) {
                    continue;
                }
                if (!/\btype="module"/u.test(tag)) {
                    offenders.push(`${path.relative(REPOSITORY_ROOT, file)}: ${tag}`);
                }
            }
        }

        expect(offenders).toEqual([]);
    });
});
