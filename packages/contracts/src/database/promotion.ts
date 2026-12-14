import type { DatabaseKind } from './kind';

/**
 * Dialect promotion registry (roadmap FQ04 / TQ09, Wave 0 — 2026-12-14).
 *
 * A database stays `preview` in the public capability matrix until it meets
 * every gate in its profile. This module is the single machine-readable
 * definition of those gates so the advertised status, the conformance
 * baseline, and the live suites cannot drift apart silently: the tier is
 * data here, the thresholds are data here, and `assessDialectPromotion`
 * turns measured evidence into a pass/blocker list with no hand-waving.
 *
 * `versionScope` lists the version families the dialect declares support
 * for; promotion additionally requires live evidence on every family in
 * the scope. An empty scope means "not declared yet" and fails closed.
 */

export type DialectSupportTier = 'supported' | 'preview';

export type DialectConformancePriority = 'P0' | 'P1';

export interface DialectConformanceTargets {
    /** Minimum passing P0 cases in the shared conformance corpus. */
    p0PassMin: number;
    /** Minimum passing P1 cases in the shared conformance corpus. */
    p1PassMin: number;
}

export interface DialectPromotionProfile {
    kind: DatabaseKind;
    tier: DialectSupportTier;
    /** Declared version families (e.g. PostgreSQL `16`, Oracle `23ai`). */
    versionScope: readonly string[];
    /** Evidence recorded at registry time; promotion re-checks live. */
    verifiedVersions: readonly string[];
    conformanceTargets: DialectConformanceTargets;
}

/** Hard parser-construction budget shared by every dialect (AGENTS.md). */
export const PROMOTION_PARSER_CONSTRUCTION_BUDGET_MS = 2000;

/** Default conformance targets for dialects without a bespoke profile. */
export const DEFAULT_CONFORMANCE_TARGETS: DialectConformanceTargets = {
    p0PassMin: 50,
    p1PassMin: 100,
};

function profile(
    kind: DatabaseKind,
    tier: DialectSupportTier,
    versionScope: readonly string[],
    verifiedVersions: readonly string[],
    conformanceTargets: DialectConformanceTargets = DEFAULT_CONFORMANCE_TARGETS,
): DialectPromotionProfile {
    return { kind, tier, versionScope, verifiedVersions, conformanceTargets };
}

/**
 * Promotion profiles for every advertised dialect kind.
 *
 * Baseline at registration (2026-12-14, `quality/sqlConformanceBaseline.json`):
 * Netezza 701 P0 / 1278 P1 (supported, grandfathered above the default
 * targets); PostgreSQL 109 P0 / 15 P1 — P1 target raised to 150 because the
 * P0 corpus is already deep while advanced DDL/PL/pgSQL coverage is thin;
 * Oracle 5 P0 / 81 P1 — both targets raised to force corpus growth before
 * promotion. Other dialects keep the defaults until their wave starts.
 *
 * Promoted 2026-12-14 (Waves 1–2): PostgreSQL 109/162 and Oracle 51/158
 * against 0 fail / 0 needs-verification, with live evidence on every
 * declared version (PG 16.15/17.11/18.6, documented 16 JSON_TABLE
 * divergence; Oracle 21.0/23.0, five documented 23ai-only divergences on
 * 21c). All other dialects remain preview.
 */
export const DIALECT_PROMOTION_PROFILES: Readonly<Record<string, DialectPromotionProfile>> = {
    netezza: profile('netezza', 'supported', ['11.2'], ['11.2']),
    postgresql: profile(
        'postgresql',
        'supported',
        ['16', '17', '18'],
        ['16', '17', '18'],
        { p0PassMin: 100, p1PassMin: 150 },
    ),
    oracle: profile(
        'oracle',
        'supported',
        ['21c', '23ai'],
        ['21c', '23ai'],
        { p0PassMin: 50, p1PassMin: 150 },
    ),
    db2: profile('db2', 'supported', ['11.5'], ['11.5']),
    mssql: profile('mssql', 'supported', ['2022'], ['2022']),
    mysql: profile('mysql', 'supported', ['8.0'], ['8.0']),
    clickhouse: profile('clickhouse', 'preview', [], []),
    snowflake: profile('snowflake', 'preview', [], []),
    vertica: profile('vertica', 'preview', ['9.2'], ['9.2']),
    sqlite: profile('sqlite', 'preview', [], []),
    duckdb: profile('duckdb', 'preview', [], []),
    access: profile('access', 'preview', [], []),
};

export function getDialectPromotionProfile(
    kind: DatabaseKind,
): DialectPromotionProfile | undefined {
    return DIALECT_PROMOTION_PROFILES[kind];
}

export interface DialectConformanceEvidence {
    pass: number;
    fail: number;
    needsVerification: number;
}

export interface DialectPromotionEvidence {
    conformance: Partial<Record<DialectConformancePriority, DialectConformanceEvidence>>;
    /** Fail-loud live runner outcome for this dialect. */
    live: { failed: number; notExecuted: number };
    /** Measured cold parser construction; must stay under the budget. */
    parserConstructionMs: number;
    /** Version families with green live evidence in this assessment run. */
    verifiedVersions: readonly string[];
}

export interface DialectPromotionAssessment {
    kind: DatabaseKind;
    tier: DialectSupportTier;
    meetsPromotionGates: boolean;
    /** Machine-readable blocker codes; empty iff `meetsPromotionGates`. */
    blockers: readonly string[];
}

const PRIORITIES: readonly DialectConformancePriority[] = ['P0', 'P1'];

/**
 * Pure gate evaluation: every blocker is reported, never just the first, so
 * a dialect owner sees the full promotion gap in one run.
 */
export function assessDialectPromotion(
    profileToAssess: DialectPromotionProfile,
    evidence: DialectPromotionEvidence,
): DialectPromotionAssessment {
    const blockers: string[] = [];
    const targets: Record<DialectConformancePriority, number> = {
        P0: profileToAssess.conformanceTargets.p0PassMin,
        P1: profileToAssess.conformanceTargets.p1PassMin,
    };

    for (const priority of PRIORITIES) {
        const counts = evidence.conformance[priority];
        if (!counts) {
            blockers.push(`conformance-${priority.toLowerCase()}-missing`);
            continue;
        }
        if (counts.pass < targets[priority]) {
            blockers.push(`conformance-${priority.toLowerCase()}-below-target`);
        }
        if (counts.fail > 0) {
            blockers.push(`conformance-${priority.toLowerCase()}-failures`);
        }
        if (counts.needsVerification > 0) {
            blockers.push(`conformance-${priority.toLowerCase()}-needs-verification`);
        }
    }

    if (evidence.live.failed > 0) {
        blockers.push('live-failures');
    }
    if (evidence.live.notExecuted > 0) {
        blockers.push('live-not-executed');
    }
    if (evidence.parserConstructionMs >= PROMOTION_PARSER_CONSTRUCTION_BUDGET_MS) {
        blockers.push('parser-construction-over-budget');
    }
    if (profileToAssess.versionScope.length === 0) {
        blockers.push('version-scope-undeclared');
    } else {
        const verified = new Set(evidence.verifiedVersions);
        for (const version of profileToAssess.versionScope) {
            if (!verified.has(version)) {
                blockers.push(`version-unverified:${version}`);
            }
        }
    }

    return {
        kind: profileToAssess.kind,
        tier: profileToAssess.tier,
        meetsPromotionGates: blockers.length === 0,
        blockers,
    };
}
