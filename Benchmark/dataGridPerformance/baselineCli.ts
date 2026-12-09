import * as fs from 'node:fs';
import * as path from 'node:path';
import type { DataGridBenchmarkReport } from './contract';
import { buildDataGridBaseline } from './baseline';

/**
 * Aggregates repeated data-grid benchmark reports into the baseline file.
 *
 * Usage:
 *   npm run benchmark:data-grid:baseline -- run1.json run2.json run3.json [output.json]
 *
 * The output defaults to Benchmark/baselines/data-grid.v1.json. Run this on
 * the same OS/Node/Chromium class that CI uses; a laptop baseline compared
 * against a Linux runner is exactly the false signal the baseline
 * environment check exists to reject.
 */
function readReport(filePath: string): DataGridBenchmarkReport {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as DataGridBenchmarkReport;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.results) || !parsed.environment) {
        throw new Error(`Not a data-grid benchmark report: ${filePath}`);
    }
    return parsed;
}

function main(): void {
    const args = process.argv.slice(2);
    if (args.length < 3) {
        throw new Error('Usage: baselineCli.ts <run1.json> <run2.json> <run3.json> [output.json]');
    }
    const outputPath = args.length > 3
        ? path.resolve(args[args.length - 1]!)
        : path.join(__dirname, '..', 'baselines', 'data-grid.v1.json');
    const inputPaths = (args.length > 3 ? args.slice(0, -1) : args).map((arg) => path.resolve(arg));
    const baseline = buildDataGridBaseline(inputPaths.map(readReport));
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, `${JSON.stringify(baseline, null, 2)}\n`, 'utf8');
    console.log(`Wrote ${baseline.results.length} baseline entries from ${inputPaths.length} runs to ${outputPath}`);
}

main();
