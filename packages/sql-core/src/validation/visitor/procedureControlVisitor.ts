import { CstNode } from "chevrotain";
import { getOrderedReferenceTokens } from "../referenceTokenCollector";
import { unquoteIdentifier } from "../identifierUtils";
import type { SqlVisitorHost } from "./sqlVisitorHost";

export function arrayAssignmentStatement(
  host: SqlVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.expression) {
    ctx.expression.forEach((expr: CstNode) => host.visit(expr));
  }
}

export function assignmentStatement(
  host: SqlVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  const procedureScope = host.getProcedureScope();
  if (ctx.columnReference && procedureScope) {
    const tokens = getOrderedReferenceTokens(
      ctx.columnReference[0].children ?? {},
    );
    if (tokens.length > 0) {
      procedureScope.markNameUsed(
        unquoteIdentifier(host.getTokenText(tokens[0])),
      );
      // Subscript assignment target `v(1) := ...`: only collections may be
      // subscripted (record constructors are call-shaped, not assignments).
      if (ctx.LParen && host.getInProcedureContext() && !host.getInProcedureSqlContext()) {
        const baseName = unquoteIdentifier(host.getTokenText(tokens[0])).toUpperCase();
        const resolved = procedureScope.resolveLocalVariableType(baseName);
        if (resolved && resolved.def.kind !== "collection") {
          procedureScope.reportInvalidSubscript(tokens[0], baseName, resolved.resolvedTypeName);
        } else if (!resolved) {
          const declaredType = procedureScope.getVariableType(baseName);
          if (declaredType && host.getValidationProfile().getTypeSpec(declaredType)) {
            procedureScope.reportInvalidSubscript(tokens[0], baseName, declaredType);
          }
        }
      }
    }
  }
  if (ctx.columnReference) {
    host.visit(ctx.columnReference[0]);
  }
  if (ctx.expression) {
    ctx.expression.forEach((expr: CstNode) => host.visit(expr));
  }
}

export function returnStatement(
  host: SqlVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  host.getProcedureScope()?.setHasReturn();
  if (ctx.expression) {
    host.visit(ctx.expression[0]);
  }
}

export function ifStatement(
  host: SqlVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.expression) {
    host.visit(ctx.expression[0]);
  }
  if (ctx.procedureStatements) {
    ctx.procedureStatements.forEach((s: CstNode) => host.visit(s));
  }
  if (ctx.elsifClause) {
    ctx.elsifClause.forEach((e: CstNode) => host.visit(e));
  }
}

export function elsifClause(
  host: SqlVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.expression) {
    host.visit(ctx.expression[0]);
  }
  if (ctx.procedureStatements) {
    host.visit(ctx.procedureStatements[0]);
  }
}

export function loopStatement(
  host: SqlVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.procedureStatements) {
    host.visit(ctx.procedureStatements[0]);
  }
}

export function whileStatement(
  host: SqlVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.expression) {
    host.visit(ctx.expression[0]);
  }
  if (ctx.procedureStatements) {
    host.visit(ctx.procedureStatements[0]);
  }
}

export function forStatement(
  host: SqlVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.expression) {
    ctx.expression.forEach((expr: CstNode) => host.visit(expr));
  }
  if (ctx.selectStatement) {
    host.visit(ctx.selectStatement[0]);
  }
  if (ctx.procedureStatements) {
    host.visit(ctx.procedureStatements[0]);
  }
}

export function exitStatement(
  host: SqlVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.identifier) {
    host.visit(ctx.identifier[0]);
  }
  if (ctx.expression) {
    host.visit(ctx.expression[0]);
  }
}

export function raiseStatement(
  host: SqlVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.expression) {
    ctx.expression.forEach((expr: CstNode) => host.visit(expr));
  }
}

export function executeImmediateStatement(
  host: SqlVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.expression) {
    ctx.expression.forEach((expr: CstNode) => host.visit(expr));
  }
}

export function performStatement(
  host: SqlVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  const prev = host.getInPerformContext();
  host.setInPerformContext(true);
  if (ctx.expression) {
    host.visit(ctx.expression[0]);
  }
  host.setInPerformContext(prev);
}

export function arrayMethodStatement(
  host: SqlVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.identifier) {
    host.visit(ctx.identifier[0]);
  }
  if (ctx.expression) {
    ctx.expression.forEach((expr: CstNode) => host.visit(expr));
  }
}

export function exceptionBlock(
  host: SqlVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.whenClause) {
    ctx.whenClause.forEach((w: CstNode) => host.visit(w));
  }
}

export function whenClause(
  host: SqlVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.procedureStatements) {
    host.visit(ctx.procedureStatements[0]);
  }
}
