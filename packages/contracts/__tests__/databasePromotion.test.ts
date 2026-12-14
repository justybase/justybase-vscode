import {
  DIALECT_PROMOTION_PROFILES,
  PROMOTION_PARSER_CONSTRUCTION_BUDGET_MS,
  SUPPORTED_DATABASE_KINDS,
  assessDialectPromotion,
  getDialectPromotionProfile,
  type DialectPromotionEvidence,
} from "../src/index";

function passingEvidence(overrides: Partial<DialectPromotionEvidence> = {}): DialectPromotionEvidence {
  return {
    conformance: {
      P0: { pass: 120, fail: 0, needsVerification: 0 },
      P1: { pass: 160, fail: 0, needsVerification: 0 },
    },
    live: { failed: 0, notExecuted: 0 },
    parserConstructionMs: 500,
    verifiedVersions: ["16", "17", "18"],
    ...overrides,
  };
}

describe("dialect promotion registry (FQ04 Wave 0)", () => {
  it("covers every advertised database kind exactly once", () => {
    expect(Object.keys(DIALECT_PROMOTION_PROFILES).sort()).toEqual(
      [...SUPPORTED_DATABASE_KINDS].sort(),
    );
    for (const kind of SUPPORTED_DATABASE_KINDS) {
      expect(getDialectPromotionProfile(kind)?.kind).toBe(kind);
    }
  });

  it("promotes Netezza, PostgreSQL, Oracle, Db2, MySQL and MSSQL; other dialects stay preview until gates pass", () => {
    expect(getDialectPromotionProfile("netezza")?.tier).toBe("supported");
    expect(getDialectPromotionProfile("postgresql")?.tier).toBe("supported");
    expect(getDialectPromotionProfile("oracle")?.tier).toBe("supported");
    expect(getDialectPromotionProfile("db2")?.tier).toBe("supported");
    expect(getDialectPromotionProfile("mysql")?.tier).toBe("supported");
    expect(getDialectPromotionProfile("mssql")?.tier).toBe("supported");
    for (const kind of SUPPORTED_DATABASE_KINDS) {
      if (kind !== "netezza" && kind !== "postgresql" && kind !== "oracle" && kind !== "db2" && kind !== "mysql" && kind !== "mssql") {
        expect(getDialectPromotionProfile(kind)?.tier).toBe("preview");
      }
    }
  });

  it("declares the PostgreSQL 16-18 and Oracle 21c/23ai version scopes", () => {
    expect(getDialectPromotionProfile("postgresql")?.versionScope).toEqual(["16", "17", "18"]);
    expect(getDialectPromotionProfile("postgresql")?.verifiedVersions).toEqual(["16", "17", "18"]);
    expect(getDialectPromotionProfile("oracle")?.versionScope).toEqual(["21c", "23ai"]);
    expect(getDialectPromotionProfile("oracle")?.verifiedVersions).toEqual(["21c", "23ai"]);
  });

  it("raises the conformance bar where the 2026-12-14 baseline gaps are", () => {
    expect(getDialectPromotionProfile("postgresql")?.conformanceTargets).toEqual({
      p0PassMin: 100,
      p1PassMin: 150,
    });
    expect(getDialectPromotionProfile("oracle")?.conformanceTargets).toEqual({
      p0PassMin: 50,
      p1PassMin: 150,
    });
  });

  it("passes a dialect that meets every gate", () => {
    const assessment = assessDialectPromotion(
      getDialectPromotionProfile("vertica")!,
      passingEvidence({ verifiedVersions: ["9.2"] }),
    );
    expect(assessment.meetsPromotionGates).toBe(true);
    expect(assessment.blockers).toEqual([]);
    expect(assessment.tier).toBe("preview");
  });

  it("assesses the promoted PostgreSQL and Oracle profiles as gate-passing with recorded evidence", () => {
    const pg = assessDialectPromotion(
      getDialectPromotionProfile("postgresql")!,
      passingEvidence({
        conformance: {
          P0: { pass: 109, fail: 0, needsVerification: 0 },
          P1: { pass: 162, fail: 0, needsVerification: 0 },
        },
        parserConstructionMs: 736,
      }),
    );
    expect(pg.meetsPromotionGates).toBe(true);
    expect(pg.tier).toBe("supported");

    const oracle = assessDialectPromotion(
      getDialectPromotionProfile("oracle")!,
      passingEvidence({
        conformance: {
          P0: { pass: 51, fail: 0, needsVerification: 0 },
          P1: { pass: 153, fail: 0, needsVerification: 0 },
        },
        parserConstructionMs: 1683,
        verifiedVersions: ["21c", "23ai"],
      }),
    );
    expect(oracle.meetsPromotionGates).toBe(true);
    expect(oracle.tier).toBe("supported");
  });

  it("reports every blocker, not just the first", () => {
    const assessment = assessDialectPromotion(
      getDialectPromotionProfile("oracle")!,
      passingEvidence({
        conformance: {
          P0: { pass: 5, fail: 1, needsVerification: 0 },
          P1: { pass: 81, fail: 0, needsVerification: 1 },
        },
        live: { failed: 0, notExecuted: 2 },
        parserConstructionMs: PROMOTION_PARSER_CONSTRUCTION_BUDGET_MS,
        verifiedVersions: ["23ai"],
      }),
    );
    expect(assessment.meetsPromotionGates).toBe(false);
    expect(assessment.blockers).toEqual(
      expect.arrayContaining([
        "conformance-p0-below-target",
        "conformance-p0-failures",
        "conformance-p1-below-target",
        "conformance-p1-needs-verification",
        "live-not-executed",
        "parser-construction-over-budget",
        "version-unverified:21c",
      ]),
    );
  });

  it("fails closed for dialects without a declared version scope", () => {
    const assessment = assessDialectPromotion(
      getDialectPromotionProfile("clickhouse")!,
      passingEvidence(),
    );
    expect(assessment.meetsPromotionGates).toBe(false);
    expect(assessment.blockers).toContain("version-scope-undeclared");
  });

  it("flags missing conformance evidence instead of treating it as zero", () => {
    const assessment = assessDialectPromotion(
      getDialectPromotionProfile("postgresql")!,
      passingEvidence({ conformance: {} }),
    );
    expect(assessment.blockers).toEqual(
      expect.arrayContaining(["conformance-p0-missing", "conformance-p1-missing"]),
    );
  });
});
