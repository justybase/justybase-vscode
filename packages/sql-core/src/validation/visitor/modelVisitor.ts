import type { CstNode, IToken } from "chevrotain";
import type { SqlVisitorHost } from "./sqlVisitorHost";

/**
 * Oracle MODEL clause semantics (SQL054/SQL055).
 *
 * The parser skeleton (DIMENSION/MEASURES lists, RETURN/UNIQUE/RULES
 * options, cell references with predicates) is validated here:
 *  - SQL054: a rule or cell reference names a measure that is not declared
 *    in the main model's MEASURES list.
 *  - SQL055: a cell predicate references a dimension that is not declared
 *    in the main model's DIMENSION BY list.
 * Qualified references (`refmodel.measure[...]`) are skipped: reference
 * models carry their own column lists and are validated against them by
 * the same checks when their own rules are visited (reference models have
 * no rules of their own in the main clause tree, so only the main model
 * is checked here).
 */

type Ctx = Record<string, CstNode[] | IToken[]>;

function isToken(value: unknown): value is IToken {
  return !!value && typeof value === "object" && "tokenType" in (value as Record<string, unknown>) && "image" in (value as Record<string, unknown>);
}

function collectTokens(node: unknown, out: IToken[] = []): IToken[] {
  if (Array.isArray(node)) {
    for (const item of node) collectTokens(item, out);
  } else if (isToken(node)) {
    out.push(node);
  } else if (node && typeof node === "object") {
    const record = node as { children?: Record<string, unknown> };
    if (record.children) {
      for (const value of Object.values(record.children)) collectTokens(value, out);
    }
  }
  return out.sort((a, b) => a.startOffset - b.startOffset);
}

function collectNodes(node: unknown, name: string, out: CstNode[] = []): CstNode[] {
  if (Array.isArray(node)) {
    for (const item of node) collectNodes(item, name, out);
  } else if (node && typeof node === "object") {
    const record = node as { name?: string; children?: Record<string, unknown> };
    if (record.name === name) out.push(node as CstNode);
    if (record.children) {
      for (const value of Object.values(record.children)) collectNodes(value, name, out);
    }
  }
  return out;
}

/** Declared name for one DIMENSION/MEASURES entry: alias if present, else last identifier. */
function entryName(host: SqlVisitorHost, entry: CstNode): { name: string; token: IToken } | undefined {
  const children = (entry as { children?: Record<string, unknown[]> }).children ?? {};
  const aliasOptional = (children.aliasOptional as CstNode[] | undefined)?.[0];
  if (aliasOptional) {
    const aliasTokens = collectTokens(aliasOptional).filter((token) => token.tokenType.name === "Identifier" || token.tokenType.name === "QuotedIdentifier");
    const last = aliasTokens[aliasTokens.length - 1];
    if (last) return { name: host.stripIdentifierQuoting(host.getTokenText(last)).toUpperCase(), token: last };
  }
  const identifiers = collectTokens(entry).filter(
    (token) => token.tokenType.name === "Identifier" || token.tokenType.name === "QuotedIdentifier",
  );
  const last = identifiers[identifiers.length - 1];
  if (!last) return undefined;
  return { name: host.stripIdentifierQuoting(host.getTokenText(last)).toUpperCase(), token: last };
}

function declaredModelNames(
  host: SqlVisitorHost,
  columnsNode: CstNode,
): { dimensions: Set<string>; measures: Set<string> } {
  const dimensions = new Set<string>();
  const measures = new Set<string>();
  const children = (columnsNode as { children?: Record<string, unknown[]> }).children ?? {};
  const measuresKeyword = (children.Identifier as IToken[] | undefined)?.find(
    (token) => host.getTokenText(token).toUpperCase() === "MEASURES",
  );
  const measuresOffset = measuresKeyword?.startOffset ?? Number.POSITIVE_INFINITY;
  const entries = (children.additiveExpression as CstNode[] | undefined) ?? (children.expression as CstNode[] | undefined) ?? [];
  for (const expression of entries) {
    const entry = entryName(host, expression);
    if (!entry) continue;
    const first = host.getFirstTokenFromCst(expression);
    if (first && first.startOffset < measuresOffset) {
      dimensions.add(entry.name);
    } else {
      measures.add(entry.name);
    }
  }
  return { dimensions, measures };
}

function checkCellRef(
  host: SqlVisitorHost,
  cellRef: CstNode,
  measures: Set<string>,
  dimensions: Set<string>,
): void {
  const children = (cellRef as { children?: Record<string, unknown[]> }).children ?? {};
  const nameNodes = (children.identifier as CstNode[] | undefined) ?? [];
  // Qualified reference `refmodel.measure[...]` resolves against the
  // reference model's own columns, not the main model — skip it.
  if (nameNodes.length > 1) return;
  const nameToken = nameNodes[0] ? host.getFirstTokenFromCst(nameNodes[0]) : undefined;
  if (!nameToken) return;
  const measureName = host.stripIdentifierQuoting(host.getTokenText(nameToken)).toUpperCase();
  if (!measures.has(measureName)) {
    host.addError(
      `MODEL measure '${host.getTokenText(nameToken)}' is not declared in MEASURES`,
      nameToken,
      "error",
      "SQL054",
    );
  }

  const predicate = (children.oracleModelPredicate as CstNode[] | undefined)?.[0];
  if (!predicate) return;
  const tokens = collectTokens(predicate);
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    const previous = tokens[i - 1];
    const atAtomStart = !previous || previous.tokenType.name === "And" || previous.tokenType.name === "LBracket";
    if (!atAtomStart) continue;
    if (token.tokenType.name !== "Identifier" && token.tokenType.name !== "QuotedIdentifier") continue;
    const dimensionName = host.stripIdentifierQuoting(host.getTokenText(token)).toUpperCase();
    if (!dimensions.has(dimensionName)) {
      host.addError(
        `MODEL dimension '${host.getTokenText(token)}' is not declared in DIMENSION BY`,
        token,
        "error",
        "SQL055",
      );
    }
  }
}

export function oracleModelClause(host: SqlVisitorHost, ctx: Ctx): void {
  const columnsNodes = (ctx.oracleModelColumns as CstNode[] | undefined) ?? [];
  // Reference models come first; the main model (checked here) is last.
  const mainColumns = columnsNodes[columnsNodes.length - 1];
  if (mainColumns) {
    const { dimensions, measures } = declaredModelNames(host, mainColumns);
    for (const cellRef of collectNodes(Object.values(ctx), "oracleModelCellRef")) {
      checkCellRef(host, cellRef, measures, dimensions);
    }
  }

  // Visit everything else exactly once (expressions inside columns/rules
  // keep their normal validation); the columns nodes were only read above.
  for (const value of Object.values(ctx)) {
    for (const item of value) {
      if (host.isCstNode(item)) {
        host.visit(item);
      }
    }
  }
}
