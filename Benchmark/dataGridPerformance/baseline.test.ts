import {
    DATA_GRID_PERFORMANCE_SUITE_VERSION,
    createEmptyBenchmarkRecord,
    type BenchmarkEnvironment,
    type DataGridBenchmarkRecord,
    type DataGridBenchmarkReport,
} from './contract';
import { buildDataGridBaseline } from './baseline';
import { applyBaselineStatus } from './report';

function environment(overrides: Partial<BenchmarkEnvironment> = {}): BenchmarkEnvironment {
    return {
        runtime: 'node',
        node: 'v24.0.0',
        nodeMajor: 24,
        platform: 'linux',
        osRelease: 'test',
        arch: 'x64',
        cpuModel: 'test cpu',
        cpuCount: 4,
        memoryBytes: 1,
        workerCount: 1,
        ...overrides,
    };
}

function record(medianMs: number, p95Ms: number, caseId = 'large/inline/start'): DataGridBenchmarkRecord {
    return {
        ...createEmptyBenchmarkRecord({
            operation: 'search',
            stage: 'inline_scan',
            caseId,
            rowCount: 100_000,
            columnCount: 16,
            gridMode: 'inline',
        }, environment(), 'PASS'),
        medianMs,
        p95Ms,
        validation: { ok: true },
        status: 'PASS',
    };
}

function report(records: readonly DataGridBenchmarkRecord[], env = environment()): DataGridBenchmarkReport {
    return {
        suiteVersion: DATA_GRID_PERFORMANCE_SUITE_VERSION,
        generatedAt: '2026-12-09T00:00:00.000Z',
        enforced: false,
        environment: env,
        results: [...records],
    };
}

describe('buildDataGridBaseline', () => {
    it('stores the median across three compatible runs and gates against it', () => {
        const baseline = buildDataGridBaseline([
            report([record(100, 120)]),
            report([record(130, 150)]),
            report([record(110, 140)]),
        ]);

        expect(baseline.environment).toMatchObject({ runtime: 'node', nodeMajor: 24, platform: 'linux' });
        expect(baseline.results).toEqual([
            expect.objectContaining({ caseId: 'large/inline/start', medianMs: 110, p95Ms: 140 }),
        ]);

        const regressed = { ...record(150, 160), status: 'PASS' as const };
        expect(applyBaselineStatus(regressed, baseline).status).toBe('WARN');
        const steady = { ...record(112, 141), status: 'PASS' as const };
        expect(applyBaselineStatus(steady, baseline).status).toBe('PASS');
    });

    it('excludes cases that are missing or invalid in any run', () => {
        const invalid = { ...record(90, 95, 'large/inline/middle'), validation: { ok: false } };
        const baseline = buildDataGridBaseline([
            report([record(100, 120), record(80, 90, 'large/inline/middle')]),
            report([record(110, 125), invalid]),
            report([record(105, 118), record(85, 92, 'large/inline/middle')]),
        ]);

        expect(baseline.results.map((entry) => entry.caseId)).toEqual(['large/inline/start']);
    });

    it('requires at least three runs', () => {
        expect(() => buildDataGridBaseline([
            report([record(100, 120)]),
            report([record(110, 130)]),
        ])).toThrow(/at least 3 runs/);
    });

    it('rejects runs from different environments', () => {
        expect(() => buildDataGridBaseline([
            report([record(100, 120)], environment({ nodeMajor: 24 })),
            report([record(110, 130)], environment({ nodeMajor: 22 })),
            report([record(105, 125)], environment({ nodeMajor: 24 })),
        ])).toThrow(/share one environment/);
    });
});
