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
 * Qualified references (`refmodel.measure[...]`) are checked against the
 * named reference model's own DIMENSION BY / MEASURES lists; an unknown
 * qualifier is SQL054. `CV(dim)` arguments are checked against the main
 * model's dimensions (SQL055).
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
  const entries = (children.unaryExpression as CstNode[] | undefined) ?? (children.additiveExpression as CstNode[] | undefined) ?? (children.expression as CstNode[] | undefined) ?? [];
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

interface ModelColumns {
  dimensions: Set<string>;
  measures: Set<string>;
}

function checkDimensionToken(
  host: SqlVisitorHost,
  token: IToken,
  dimensions: Set<string>,
): void {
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

function checkCellRef(
  host: SqlVisitorHost,
  cellRef: CstNode,
  main: ModelColumns,
  references: Map<string, ModelColumns>,
): void {
  const children = (cellRef as { children?: Record<string, unknown[]> }).children ?? {};
  const nameNodes = (children.identifier as CstNode[] | undefined) ?? [];
  const nameTokens = nameNodes
    .map((node) => host.getFirstTokenFromCst(node))
    .filter((token): token is IToken => !!token);
  if (nameTokens.length === 0) return;

  let target = main;
  if (nameTokens.length > 1) {
    // Qualified reference `refmodel.measure[...]`: validate against the
    // reference model's own columns, not the main model's.
    const qualifierToken = nameTokens[0];
    const qualifier = host.stripIdentifierQuoting(host.getTokenText(qualifierToken)).toUpperCase();
    const reference = references.get(qualifier);
    if (!reference) {
      host.addError(
        `MODEL reference '${host.getTokenText(qualifierToken)}' is not declared`,
        qualifierToken,
        "error",
        "SQL054",
      );
      return;
    }
    target = reference;
  }

  const measureToken = nameTokens[nameTokens.length - 1];
  const measureName = host.stripIdentifierQuoting(host.getTokenText(measureToken)).toUpperCase();
  if (!target.measures.has(measureName)) {
    host.addError(
      `MODEL measure '${host.getTokenText(measureToken)}' is not declared in MEASURES`,
      measureToken,
      "error",
      "SQL054",
    );
  }

  const predicate = (children.oracleModelPredicate as CstNode[] | undefined)?.[0];
  if (!predicate) return;
  const tokens = collectTokens(predicate);
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    // CV(dim) inside a predicate value: check the dimension argument.
    if (
      (token.tokenType.name === "Identifier" || token.tokenType.name === "QuotedIdentifier")
      && host.getTokenText(token).toUpperCase() === "CV"
      && tokens[i + 1]?.tokenType.name === "LParen"
    ) {
      const argToken = tokens[i + 2];
      if (argToken && (argToken.tokenType.name === "Identifier" || argToken.tokenType.name === "QuotedIdentifier")) {
        checkDimensionToken(host, argToken, target.dimensions);
      }
      continue;
    }
    const previous = tokens[i - 1];
    const atAtomStart = !previous || previous.tokenType.name === "And" || previous.tokenType.name === "LBracket";
    if (!atAtomStart) continue;
    if (token.tokenType.name !== "Identifier" && token.tokenType.name !== "QuotedIdentifier") continue;
    checkDimensionToken(host, token, target.dimensions);
  }
}

function checkCvCalls(
  host: SqlVisitorHost,
  ctx: Ctx,
  dimensions: Set<string>,
): void {
  for (const call of collectNodes(Object.values(ctx), "oracleModelFunctionCall")) {
    const tokens = collectTokens(call);
    const nameToken = tokens.find(
      (token) => token.tokenType.name === "Identifier" || token.tokenType.name === "QuotedIdentifier",
    );
    if (!nameToken || host.getTokenText(nameToken).toUpperCase() !== "CV") continue;
    const lparenIndex = tokens.findIndex((token) => token.tokenType.name === "LParen");
    const argToken = lparenIndex >= 0 ? tokens[lparenIndex + 1] : undefined;
    if (argToken && (argToken.tokenType.name === "Identifier" || argToken.tokenType.name === "QuotedIdentifier")) {
      checkDimensionToken(host, argToken, dimensions);
    }
  }
}

export function oracleModelClause(host: SqlVisitorHost, ctx: Ctx): void {
  const columnsNodes = (ctx.oracleModelColumns as CstNode[] | undefined) ?? [];
  // Reference models come first; the main model (checked here) is last.
  const mainColumns = columnsNodes[columnsNodes.length - 1];
  if (mainColumns) {
    const main = declaredModelNames(host, mainColumns);
    const references = new Map<string, ModelColumns>();
    const refNameNodes = [...((ctx.identifier as CstNode[] | undefined) ?? [])].sort(
      (a, b) => (host.getFirstTokenFromCst(a)?.startOffset ?? 0) - (host.getFirstTokenFromCst(b)?.startOffset ?? 0),
    );
    refNameNodes.forEach((nameNode, index) => {
      const columnsNode = columnsNodes[index];
      const nameToken = host.getFirstTokenFromCst(nameNode);
      if (!columnsNode || !nameToken) return;
      const refName = host.stripIdentifierQuoting(host.getTokenText(nameToken)).toUpperCase();
      references.set(refName, declaredModelNames(host, columnsNode));
    });
    for (const cellRef of collectNodes(Object.values(ctx), "oracleModelCellRef")) {
      checkCellRef(host, cellRef, main, references);
    }
    checkCvCalls(host, ctx, main.dimensions);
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
