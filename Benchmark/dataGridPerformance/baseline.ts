import {
    DATA_GRID_PERFORMANCE_SUITE_VERSION,
    type DataGridBaselineFile,
    type DataGridBenchmarkReport,
} from './contract';
import { baselineKey } from './report';
import { calculateTimingStats } from './stats';

/**
 * Builds a versioned data-grid baseline from repeated compatible reports.
 *
 * Each entry is the median across runs of that run's median (and, for the
 * tail signal, the median across runs of that run's p95). Using the median
 * of three runs keeps one noisy runner from becoming the reference. Only
 * cases that produced a valid, non-skipped measurement in every run enter
 * the baseline; a case that appears intermittently stays BASELINE_PENDING
 * instead of silently pinning a lucky sample.
 */
export function buildDataGridBaseline(
    reports: readonly DataGridBenchmarkReport[],
    options: { minRuns?: number; description?: string } = {},
): DataGridBaselineFile {
    const minRuns = options.minRuns ?? 3;
    if (reports.length < minRuns) {
        throw new Error(`A data-grid baseline requires at least ${minRuns} runs; received ${reports.length}.`);
    }
    for (const report of reports) {
        if (report.suiteVersion !== DATA_GRID_PERFORMANCE_SUITE_VERSION) {
            throw new Error(`Unsupported benchmark suite version: ${String(report.suiteVersion)}.`);
        }
    }
    const first = reports[0]!;
    const environmentKey = (report: DataGridBenchmarkReport): string => [
        report.environment.runtime,
        report.environment.nodeMajor,
        report.environment.platform,
        report.environment.arch,
        report.environment.workerCount,
        report.environment.chromiumMajor ?? '',
    ].join('/');
    const expectedEnvironment = environmentKey(first);
    for (const report of reports) {
        if (environmentKey(report) !== expectedEnvironment) {
            throw new Error(
                `Baseline runs must share one environment (expected ${expectedEnvironment}, got ${environmentKey(report)}).`,
            );
        }
    }

    const byKey = new Map<string, { medians: number[]; p95s: number[]; runs: Set<number> }>();
    reports.forEach((report, runIndex) => {
        for (const record of report.results) {
            if (record.status === 'SKIP' || !record.validation.ok || record.medianMs <= 0) {
                continue;
            }
            const key = baselineKey(record);
            const bucket = byKey.get(key) ?? { medians: [], p95s: [], runs: new Set<number>() };
            if (!bucket.runs.has(runIndex)) {
                bucket.runs.add(runIndex);
                bucket.medians.push(record.medianMs);
                bucket.p95s.push(record.p95Ms);
            }
            byKey.set(key, bucket);
        }
    });

    const results = [...byKey.entries()]
        .filter(([, bucket]) => bucket.runs.size === reports.length)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, bucket]) => {
            const record = reports[0]!.results.find((candidate) => baselineKey(candidate) === key)!;
            return {
                operation: record.operation,
                stage: record.stage,
                caseId: record.caseId,
                rowCount: record.rowCount,
                columnCount: record.columnCount,
                gridMode: record.gridMode,
                ...(record.format === undefined ? {} : { format: record.format }),
                medianMs: calculateTimingStats(bucket.medians).medianMs,
                p95Ms: calculateTimingStats(bucket.p95s).medianMs,
            };
        });

    const { runtime, nodeMajor, platform, arch, workerCount, chromiumMajor } = first.environment;
    return {
        suiteVersion: DATA_GRID_PERFORMANCE_SUITE_VERSION,
        description: options.description
            ?? `Median of ${reports.length} compatible ${DATA_GRID_PERFORMANCE_SUITE_VERSION} runs (${runtime}/${platform}/${arch}, Node ${nodeMajor}). Regenerate with npm run benchmark:data-grid:baseline.`,
        environment: {
            runtime,
            nodeMajor,
            platform,
            arch,
            workerCount,
            ...(chromiumMajor === undefined ? {} : { chromiumMajor }),
        },
        results,
    };
}
