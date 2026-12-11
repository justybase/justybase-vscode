import { CstNode, type IRecognitionException, type IToken } from "chevrotain";
import type { ValidationError } from "../types";
import {
  ProcedureScopeBuilder,
  type ProcedureParamMode,
} from "../procedureScopeBuilder";
import {
  decodeSqlStringLiteral,
  getStringBodyOffsetShift,
} from "../procedureStringBody";
import { unquoteIdentifier } from "../identifierUtils";
import type { DatabaseSqlValidationProfile } from "@justybase/contracts";
import type { ScopeBuilder } from "./scopeBuilder";
import { getTokenLocationOr } from "../tokenLocation";

export interface ProcedureVisitorHost {
  addError(
    message: string,
    token: IToken,
    severity: ValidationError["severity"],
    code: string,
  ): void;
  visit(node: CstNode): void;
  visitAs<T>(node: CstNode): T;
  getTokenText(token: IToken | IToken[] | undefined): string;
  getFirstTokenFromCst(node: CstNode): IToken | undefined;
  isToken(value: unknown): value is IToken;
  getInProcedureContext(): boolean;
  setInProcedureContext(value: boolean): void;
  getInProcedureSqlContext(): boolean;
  setInProcedureSqlContext(value: boolean): void;
  getProcedureScope(): ProcedureScopeBuilder | null;
  setProcedureScope(scope: ProcedureScopeBuilder | null): void;
  getProcedureTopLevelSelect(): boolean;
  setProcedureTopLevelSelect(value: boolean): void;
  getStringBodyOffsetShift(): number;
  setStringBodyOffsetShift(value: number): void;
  getValidationProfile(): DatabaseSqlValidationProfile;
  getScopeBuilder(): ScopeBuilder;
  /** Parses a quoted NZPLSQL body with the active dialect's parser. */
  parseProcedureStringBody(decodedBody: string): {
    beginProcBody?: CstNode;
    parserErrors: IRecognitionException[];
  };
  addScriptCreatedProcedure(name: string): void;
  formatRelationName(
    database: string | undefined,
    schema: string | undefined,
    name: string,
  ): string;
}

function getFirstReturnsToken(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[] | IToken[]>,
): IToken | undefined {
  for (const [key, value] of Object.entries(ctx)) {
    if (!(key.startsWith("Returns") || key.startsWith("Return")) || !Array.isArray(value)) continue;
    const token = value[0];
    if (host.isToken(token)) return token;
  }
  return undefined;
}

function getFirstDeclarationNameToken(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[] | IToken[]>,
): IToken | undefined {
  for (const key of [
    "Identifier",
    "QuotedIdentifier",
    "Owner",
    "Start",
  ] as const) {
    const value = ctx[key];
    if (!Array.isArray(value) || value.length === 0) continue;
    const token = value[0];
    if (host.isToken(token)) return token;
  }
  return undefined;
}

function validateStringProcedureBody(
  host: ProcedureVisitorHost,
  stringToken: IToken,
): void {
  const decoded = decodeSqlStringLiteral(stringToken.image ?? "");
  const quoteContentStart = getTokenLocationOr(stringToken.startOffset, 0) + 1;
  const offsetShift = getStringBodyOffsetShift(quoteContentStart);
  const { beginProcBody, parserErrors } = host.parseProcedureStringBody(decoded);

  if (parserErrors.length > 0) {
    const errorToken = parserErrors[0].token ?? stringToken;
    const isCaseEndError = parserErrors[0].message.includes("End");
    host.setStringBodyOffsetShift(offsetShift);
    host.addError(
      isCaseEndError
        ? "CASE expression must end with END"
        : parserErrors[0].message,
      errorToken,
      "error",
      isCaseEndError ? "SQL041" : "PAR001",
    );
    host.setStringBodyOffsetShift(0);
    if (!beginProcBody) {
      return;
    }
  }

  if (!beginProcBody) {
    return;
  }

  const savedShift = host.getStringBodyOffsetShift();
  host.setStringBodyOffsetShift(offsetShift);
  try {
    host.visit(beginProcBody);
  } finally {
    host.setStringBodyOffsetShift(savedShift);
  }
}

export function createProcedureStatement(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  const prev = host.getInProcedureContext();
  host.setInProcedureContext(true);
  host.getScopeBuilder().enterScope();
  const scope = new ProcedureScopeBuilder();
  host.setProcedureScope(scope);
  // Live-verified on Netezza 11.2.2.1: RETURNS without RETURN is legal
  // (CREATE ok, CALL ok, result NULL). The Netezza validation profile
  // carries no databaseKind, so both undefined and 'netezza' opt out here;
  // Oracle ('oracle') keeps the SQL038 check.
  const databaseKind = host.getValidationProfile().databaseKind;
  if (databaseKind === undefined || databaseKind === "netezza") {
    scope.setMissingReturnCheckEnabled(false);
  }

  if (ctx.qualifiedName) {
    const nameInfo = host.visitAs<{
      name: string;
      schema?: string;
      database?: string;
    }>(ctx.qualifiedName[0]);
    host.addScriptCreatedProcedure(
      host.formatRelationName(
        nameInfo.database,
        nameInfo.schema,
        nameInfo.name,
      ),
    );
  }

  if (ctx.procedureArguments) {
    host.visit(ctx.procedureArguments[0]);
  }
  if (ctx.procedureSignatureSpec) {
    host.visit(ctx.procedureSignatureSpec[0]);
  }
  if (ctx.procedureBody) {
    host.visit(ctx.procedureBody[0]);
  }
  if (ctx.procedureBlock) {
    host.visit(ctx.procedureBlock[0]);
  }
  if (ctx.oracleAnonymousBlock) {
    host.visit(ctx.oracleAnonymousBlock[0]);
  }

  for (const diagnostic of scope.finalize()) {
    host.addError(
      diagnostic.message,
      diagnostic.token,
      diagnostic.severity,
      diagnostic.code,
    );
  }

  host.setProcedureScope(null);
  host.getScopeBuilder().exitScope();
  host.setInProcedureContext(prev);
}

export function oracleProgramUnit(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.createProcedureStatement) {
    host.visit(ctx.createProcedureStatement[0]);
    return;
  }

  if (!ctx.procedureBlock) {
    return;
  }

  const previousContext = host.getInProcedureContext();
  host.setInProcedureContext(true);
  host.getScopeBuilder().enterScope();
  const scope = new ProcedureScopeBuilder();
  host.setProcedureScope(scope);
  try {
    host.visit(ctx.procedureBlock[0]);
    for (const diagnostic of scope.finalize()) {
      host.addError(
        diagnostic.message,
        diagnostic.token,
        diagnostic.severity,
        diagnostic.code,
      );
    }
  } finally {
    host.setProcedureScope(null);
    host.getScopeBuilder().exitScope();
    host.setInProcedureContext(previousContext);
  }
}

export function oraclePackageUnit(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  ctx.oraclePackageMember?.forEach((member) => host.visit(member));
}

export function oraclePackageMember(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.oraclePackageRoutine) {
    host.visit(ctx.oraclePackageRoutine[0]);
  }
  if (ctx.oracleDeclaration) {
    host.visit(ctx.oracleDeclaration[0]);
  }
}

export function oraclePackageRoutine(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  // Package specifications contain routine declarations without a body. They
  // do not form a procedure scope until the matching package body is parsed.
  if (!ctx.oracleAnonymousBlock) return;

  const previousContext = host.getInProcedureContext();
  const scope = new ProcedureScopeBuilder();
  host.setInProcedureContext(true);
  host.getScopeBuilder().enterScope();
  host.setProcedureScope(scope);
  try {
    if (ctx.procedureArguments) {
      host.visit(ctx.procedureArguments[0]);
    }
    if (ctx.procedureSignatureSpec) {
      host.visit(ctx.procedureSignatureSpec[0]);
    }
    host.visit(ctx.oracleAnonymousBlock[0]);
    for (const diagnostic of scope.finalize()) {
      host.addError(
        diagnostic.message,
        diagnostic.token,
        diagnostic.severity,
        diagnostic.code,
      );
    }
  } finally {
    host.setProcedureScope(null);
    host.getScopeBuilder().exitScope();
    host.setInProcedureContext(previousContext);
  }
}

export function oracleTriggerUnit(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.oracleAnonymousBlock) {
    host.visit(ctx.oracleAnonymousBlock[0]);
  }
}

export function oracleTriggerHeader(): void {
  // Trigger timing/event clauses are syntax-only at this layer.
}

export function oracleAnonymousBlock(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  const existingScope = host.getProcedureScope();
  if (existingScope) {
    if (ctx.oracleVariableDeclarations) {
      host.visit(ctx.oracleVariableDeclarations[0]);
    }
    if (ctx.oracleBlockBody) {
      host.visit(ctx.oracleBlockBody[0]);
    }
    return;
  }

  const previousContext = host.getInProcedureContext();
  const scope = new ProcedureScopeBuilder();
  host.setInProcedureContext(true);
  host.getScopeBuilder().enterScope();
  host.setProcedureScope(scope);
  try {
    if (ctx.oracleVariableDeclarations) {
      host.visit(ctx.oracleVariableDeclarations[0]);
    }
    if (ctx.oracleBlockBody) {
      host.visit(ctx.oracleBlockBody[0]);
    }
    for (const diagnostic of scope.finalize()) {
      host.addError(
        diagnostic.message,
        diagnostic.token,
        diagnostic.severity,
        diagnostic.code,
      );
    }
  } finally {
    host.setProcedureScope(null);
    host.getScopeBuilder().exitScope();
    host.setInProcedureContext(previousContext);
  }
}

export function oracleBlockBody(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  const tokens: IToken[] = [];
  const blockStatements = ctx.oracleBlockStatement ?? [];
  if (blockStatements.length > 0) {
    blockStatements.forEach((statement) => collectOracleCstTokens(host, statement, tokens));
  } else {
    (ctx.oracleProgramToken ?? [])
      .map((node) => host.getFirstTokenFromCst(node))
      .forEach((token) => {
        if (token) tokens.push(token);
      });
  }

  const scope = host.getProcedureScope();
  if (scope) {
    scanOracleBlockTokens(scope, tokens);
  }

  blockStatements.forEach((statement) => host.visit(statement));
}

/** Joins a CST node's tokens in source order (e.g. `TIMESTAMP WITH TIME ZONE`). */
function getTypeTextFromNode(host: ProcedureVisitorHost, node: CstNode): string | undefined {
  const tokens: IToken[] = [];
  collectOracleCstTokens(host, node, tokens);
  tokens.sort((left, right) => (left.startOffset ?? 0) - (right.startOffset ?? 0));
  const text = tokens.map((token) => token.image ?? "").join(" ").trim();
  return text.length > 0 ? text : undefined;
}

function collectOracleCstTokens(
  host: ProcedureVisitorHost,
  node: CstNode,
  result: IToken[],
): void {
  const nodeChildren = node.children ?? {};
  for (const key in nodeChildren) {
    for (const value of nodeChildren[key]) {
      if (host.isToken(value)) {
        result.push(value);
      } else {
        collectOracleCstTokens(host, value, result);
      }
    }
  }
}

export function registerOracleDeclarationTokens(
  scope: ProcedureScopeBuilder,
  tokens: IToken[],
): void {
  const declareIndex = tokens.findIndex((token) => tokenImage(token) === 'DECLARE');
  const beginIndex = tokens.findIndex(
    (token, index) => index > declareIndex && tokenImage(token) === 'BEGIN',
  );
  if (declareIndex < 0 || beginIndex < 0) return;

  for (let index = declareIndex + 1; index < beginIndex; index += 1) {
    const token = tokens[index];
    const next = tokens[index + 1];
    if (
      (token.tokenType.name === 'Identifier' || token.tokenType.name === 'QuotedIdentifier')
      && next
      && next.tokenType.name === 'Identifier'
    ) {
      scope.registerVariable(unquoteIdentifier(token.image ?? ''), token);
    }
  }
}

export function scanOracleBlockTokens(scope: ProcedureScopeBuilder, tokens: IToken[]): void {
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    const image = tokenImage(token);

    if (image === 'RETURN') {
      scope.setHasReturn();
      continue;
    }

    // FOR loop variables are registered here (the scan runs before the CST
    // visit): `FOR r IN ...` — registration itself is not a use, so skip
    // marking the loop variable token.
    if (image === 'FOR') {
      const varToken = tokens[index + 1];
      const inToken = tokens[index + 2];
      if (
        varToken
        && (varToken.tokenType.name === 'Identifier' || varToken.tokenType.name === 'QuotedIdentifier')
        && inToken
        && tokenImage(inToken) === 'IN'
      ) {
        scope.registerVariable(unquoteIdentifier(varToken.image ?? ''), varToken);
        index += 2;
        continue;
      }
    }

    if (image === 'SELECT') {
      let hasInto = false;
      let intoIndex = -1;
      for (let lookahead = index + 1; lookahead < tokens.length; lookahead += 1) {
        const nextImage = tokenImage(tokens[lookahead]);
        if (nextImage === 'INTO') {
          hasInto = true;
          intoIndex = lookahead;
        }
        if (nextImage === ';' || nextImage === 'END') {
          if (intoIndex >= 0) {
            for (let targetIndex = intoIndex + 1; targetIndex < lookahead; targetIndex += 1) {
              const target = tokens[targetIndex];
              if (tokenImage(target) === 'FROM') break;
              if (
                target.tokenType.name === 'Identifier'
                || target.tokenType.name === 'QuotedIdentifier'
              ) {
                scope.markNameAssigned(unquoteIdentifier(target.image ?? ''));
              }
            }
          }
          scope.checkStandaloneSelect(token, hasInto);
          index = lookahead;
          break;
        }
      }
      continue;
    }

    if (!['StringLiteral', 'NumberLiteral', 'Semicolon', 'Comma', 'LParen', 'RParen', 'Dot', 'Equals', 'Assign', 'LineComment', 'BlockComment', 'Comment', 'WhiteSpace'].includes(token.tokenType.name)) {
      const nextImage = tokenImage(tokens[index + 1]);
      if (nextImage === ':=') {
        scope.markNameAssigned(unquoteIdentifier(token.image ?? ''));
      } else {
        scope.markNameUsed(unquoteIdentifier(token.image ?? ''));
      }
    }
  }
}

function tokenImage(token: IToken | undefined): string {
  return (token?.image ?? '').replace(/^"|"$/g, '').toUpperCase();
}

function isDb2NameToken(token: IToken | undefined): boolean {
  return token?.tokenType.name === "Identifier" || token?.tokenType.name === "QuotedIdentifier";
}

/**
 * Db2 SQL PL units keep bodies as an offset-stable token sequence, so the
 * scope checks work on the ordered tokens instead of a structural CST.
 */
export function db2ProcedureUnit(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  const tokens: IToken[] = [];
  for (const values of Object.values(ctx)) {
    collectDb2ProcedureTokens(host, values, tokens);
  }
  tokens.sort((left, right) => (left.startOffset ?? 0) - (right.startOffset ?? 0));

  const previousContext = host.getInProcedureContext();
  host.setInProcedureContext(true);
  host.getScopeBuilder().enterScope();
  const scope = new ProcedureScopeBuilder();
  // CREATE PROCEDURE has no RETURNS in Db2, so SQL038 never applies here.
  scope.setMissingReturnCheckEnabled(false);
  host.setProcedureScope(scope);
  try {
    scanDb2ProcedureTokens(scope, tokens);
    for (const diagnostic of scope.finalize()) {
      host.addError(diagnostic.message, diagnostic.token, diagnostic.severity, diagnostic.code);
    }
  } finally {
    host.setProcedureScope(null);
    host.getScopeBuilder().exitScope();
    host.setInProcedureContext(previousContext);
  }
}

/**
 * Trigger bodies use the same SQL PL token soup as procedure bodies. Reuse the
 * scanner so standalone SELECT / unused DECLARE diagnostics apply there too.
 */
export function db2CreateTriggerStatement(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  const tokens: IToken[] = [];
  for (const values of Object.values(ctx)) {
    collectDb2ProcedureTokens(host, values, tokens);
  }
  tokens.sort((left, right) => (left.startOffset ?? 0) - (right.startOffset ?? 0));

  const previousContext = host.getInProcedureContext();
  host.setInProcedureContext(true);
  host.getScopeBuilder().enterScope();
  const scope = new ProcedureScopeBuilder();
  scope.setMissingReturnCheckEnabled(false);
  host.setProcedureScope(scope);
  try {
    scanDb2ProcedureTokens(scope, tokens);
    for (const diagnostic of scope.finalize()) {
      host.addError(diagnostic.message, diagnostic.token, diagnostic.severity, diagnostic.code);
    }
  } finally {
    host.setProcedureScope(null);
    host.getScopeBuilder().exitScope();
    host.setInProcedureContext(previousContext);
  }
}

function collectDb2ProcedureTokens(
  host: ProcedureVisitorHost,
  value: unknown,
  result: IToken[],
): void {
  if (!value) return;
  if (Array.isArray(value)) {
    value.forEach((item) => collectDb2ProcedureTokens(host, item, result));
    return;
  }
  if (host.isToken(value)) {
    result.push(value);
    return;
  }
  const children = (value as CstNode).children;
  if (children) {
    for (const key in children) {
      collectDb2ProcedureTokens(host, children[key], result);
    }
  }
}

function startsStandaloneDb2Select(tokens: readonly IToken[], index: number): boolean {
  const previous = tokenImage(tokens[index - 1]);
  return !["INSERT", "INTO", "WITH", "FOR", "AS", "DECLARE", "OPEN", "FETCH", "CALL"].includes(previous);
}

/**
 * `INSERT … SELECT` and `WITH … SELECT` belong to a DML statement, not to a
 * standalone result-returning SELECT. Track them until the statement ends.
 */
function startsDb2DmlWithSelect(image: string): boolean {
  return image === "INSERT" || image === "WITH";
}

export function scanDb2ProcedureTokens(scope: ProcedureScopeBuilder, tokens: readonly IToken[]): void {
  const beginIndex = tokens.findIndex((token) => tokenImage(token) === "BEGIN");
  const headerEnd = beginIndex >= 0 ? beginIndex : tokens.length;

  // Header parameters live inside the parenthesized signature, so depth does
  // not apply here.
  const parameterNames = new Set<string>();
  for (let index = 0; index < headerEnd; index += 1) {
    const image = tokenImage(tokens[index]);
    if (!["IN", "OUT", "INOUT"].includes(image) || !isDb2NameToken(tokens[index + 1])) continue;
    const nameToken = tokens[index + 1];
    const name = unquoteIdentifier(nameToken.image ?? "").toUpperCase();
    parameterNames.add(name);
    scope.registerParameter(name, image as ProcedureParamMode, nameToken);
    index += 1;
  }

  const markUsed = (name: string): void => {
    // Plain reads must not satisfy the OUT/INOUT assignment check.
    if (!parameterNames.has(name.toUpperCase())) scope.markNameUsed(name);
  };

  let depth = 0;
  let ownsNextSelect = false;
  for (let index = headerEnd; index < tokens.length; index += 1) {
    const token = tokens[index];
    const image = tokenImage(token);
    if (image === ";") {
      ownsNextSelect = false;
      continue;
    }
    if (depth === 0 && startsDb2DmlWithSelect(image)) ownsNextSelect = true;
    if (image === "(") {
      depth += 1;
      continue;
    }
    if (image === ")") {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth > 0) {
      if (isDb2NameToken(token)) markUsed(unquoteIdentifier(token.image ?? ""));
      continue;
    }

    if (
      image === "DECLARE"
      && isDb2NameToken(tokens[index + 1])
      && !["HANDLER", "CURSOR"].includes(tokenImage(tokens[index + 2]))
    ) {
      const nameToken = tokens[index + 1];
      scope.registerVariable(unquoteIdentifier(nameToken.image ?? ""), nameToken);
      index += 1;
      continue;
    }

    if (image === "SET" && isDb2NameToken(tokens[index + 1])) {
      const nameToken = tokens[index + 1];
      scope.markNameAssigned(unquoteIdentifier(nameToken.image ?? ""));
      index += 1;
      continue;
    }

    if (image === "RETURN") {
      scope.setHasReturn();
      continue;
    }

    if (image === "SELECT" && !ownsNextSelect && startsStandaloneDb2Select(tokens, index)) {
      let hasInto = false;
      let intoIndex = -1;
      let end = index + 1;
      for (; end < tokens.length; end += 1) {
        const nextImage = tokenImage(tokens[end]);
        if (nextImage === "INTO") {
          hasInto = true;
          intoIndex = end;
          continue;
        }
        if (nextImage === ";" || nextImage === "END") break;
      }
      if (intoIndex >= 0) {
        for (let targetIndex = intoIndex + 1; targetIndex < end; targetIndex += 1) {
          const target = tokens[targetIndex];
          if (tokenImage(target) === "FROM") break;
          if (isDb2NameToken(target)) scope.markNameAssigned(unquoteIdentifier(target.image ?? ""));
        }
      }
      scope.checkStandaloneSelect(token, hasInto);
      continue;
    }

    if (isDb2NameToken(token)) {
      markUsed(unquoteIdentifier(token.image ?? ""));
    }
  }
}

export function oracleBlockStatement(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  const child = [
    ctx.oracleIfStatement,
    ctx.ifStatement,
    ctx.oracleLoopStatement,
    ctx.oracleWhileStatement,
    ctx.oracleForStatement,
    ctx.loopStatement,
    ctx.whileStatement,
    ctx.forStatement,
    ctx.assignmentStatement,
    ctx.selectStatement,
    ctx.insertStatement,
    ctx.updateStatement,
    ctx.deleteStatement,
    ctx.callStatement,
    ctx.executeImmediateStatement,
    ctx.returnStatement,
    ctx.oracleNullStatement,
    ctx.oracleCursorStatement,
    ctx.oracleLabelDefinition,
    ctx.oracleCaseStatement,
    ctx.oracleExitStatement,
    ctx.oracleContinueStatement,
    ctx.oracleRaiseStatement,
    ctx.oracleCallStatement,
    ctx.oracleSavepointStatement,
    ctx.oracleRollbackToStatement,
    ctx.oracleBulkCollectStatement,
    ctx.lockStatement,
    ctx.mergeStatement,
    ctx.commitStatement,
    ctx.rollbackStatement,
    ctx.oracleTokenStatement,
  ].find((entries) => entries?.length);
  if (child) {
    const isSqlStatement = [
      ctx.selectStatement,
      ctx.insertStatement,
      ctx.updateStatement,
      ctx.deleteStatement,
      ctx.mergeStatement,
    ].includes(child);
    const previousSqlContext = host.getInProcedureSqlContext();
    if (isSqlStatement) {
      host.setInProcedureSqlContext(true);
    }
    try {
      host.visit(child[0]);
    } finally {
      if (isSqlStatement) {
        host.setInProcedureSqlContext(previousSqlContext);
      }
    }
  }
}

export function oracleConditionalBody(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  ctx.oracleBlockStatement?.forEach((statement) => host.visit(statement));
}

export function oracleIfStatement(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.expression) {
    host.visit(ctx.expression[0]);
  }
  if (ctx.oracleConditionalBody) {
    host.visit(ctx.oracleConditionalBody[0]);
  }
  ctx.oracleElsifClause?.forEach((clause) => host.visit(clause));
  // Visit all remaining conditional bodies (ELSE branch, if any)
  if (ctx.oracleConditionalBody?.length && ctx.oracleConditionalBody.length > 1) {
    for (let i = 1; i < ctx.oracleConditionalBody.length; i++) {
      host.visit(ctx.oracleConditionalBody[i]);
    }
  }
}

export function oracleElsifClause(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.expression) {
    host.visit(ctx.expression[0]);
  }
  if (ctx.oracleConditionalBody) {
    host.visit(ctx.oracleConditionalBody[0]);
  }
}

export function oracleLoopStatement(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.oracleConditionalBody) {
    host.visit(ctx.oracleConditionalBody[0]);
  }
}

export function oracleWhileStatement(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.expression) {
    host.visit(ctx.expression[0]);
  }
  if (ctx.oracleConditionalBody) {
    host.visit(ctx.oracleConditionalBody[0]);
  }
}

export function oracleForStatement(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.oracleForHeader) {
    host.visit(ctx.oracleForHeader[0]);
  }
  if (ctx.oracleConditionalBody) {
    host.visit(ctx.oracleConditionalBody[0]);
  }
}

export function oracleForHeader(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  ctx.oracleProgramToken?.forEach((token) => host.visit(token));
}

export function oracleExceptionBlock(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  ctx.oracleWhenClause?.forEach((clause) => host.visit(clause));
}

export function oracleWhenClause(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.oracleExceptionBody) {
    host.visit(ctx.oracleExceptionBody[0]);
  }
}

export function oracleExceptionBody(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  ctx.oracleBlockStatement?.forEach((statement) => host.visit(statement));
}

export function oracleVariableDeclarations(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  const declarations = ctx.oracleDeclaration ?? ctx.oracleVariableDeclaration;
  declarations?.forEach((declaration) => host.visit(declaration));
}

export function oracleDeclaration(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  const kinds = [ctx.oracleTypeDeclaration, ctx.oracleCursorDeclaration, ctx.oracleSubtypeDeclaration, ctx.oraclePragmaDeclaration, ctx.oracleVariableDeclaration];
  for (const kind of kinds) {
    kind?.forEach((declaration) => host.visit(declaration));
  }
}

export function oracleTypeDeclaration(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  const scope = host.getProcedureScope();
  const nameNode = ctx.identifier?.[0];
  const typeName = nameNode ? host.visitAs<string>(nameNode) : undefined;
  if (typeName && scope) {
    if (ctx.oracleRecordField) {
      const fields = new Map<string, string>();
      for (const field of ctx.oracleRecordField) {
        const fieldNode = field.children?.identifier?.[0] as CstNode | undefined;
        const fieldToken = fieldNode ? host.getFirstTokenFromCst(fieldNode) : undefined;
        const fieldTypeNode = field.children?.oracleTypeReference?.[0] as CstNode | undefined;
        const fieldType = fieldTypeNode ? getTypeTextFromNode(host, fieldTypeNode) : undefined;
        if (fieldToken?.image) {
          fields.set(tokenImage(fieldToken), fieldType ?? "");
        }
      }
      scope.registerType(typeName, { kind: "record", fields });
    } else if (ctx.Table || ctx.oracleProgramToken) {
      // TABLE OF ... token-loop form.
      scope.registerType(typeName, { kind: "collection" });
    } else if (((ctx.Identifier ?? []) as unknown as IToken[]).some((token) => tokenImage(token) === "VARRAY")) {
      scope.registerType(typeName, { kind: "collection" });
    } else if (((ctx.Identifier ?? []) as unknown as IToken[]).some((token) => tokenImage(token) === "REF")) {
      scope.registerType(typeName, { kind: "refCursor" });
    } else if (ctx.oracleTypeReference) {
      const baseType = getTypeTextFromNode(host, ctx.oracleTypeReference[0]);
      scope.registerType(typeName, { kind: "subtype", baseType });
    }
  }
  if (nameNode) {
    host.visit(nameNode);
  }
  ctx.oracleRecordField?.forEach((field) => host.visit(field));
  ctx.oracleTypeReference?.forEach((reference) => host.visit(reference));
  ctx.expression?.forEach((expression) => host.visit(expression));
  if (ctx.procedureSignatureSpec) {
    host.visit(ctx.procedureSignatureSpec[0]);
  }
}

export function oracleRecordField(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  host.visit(ctx.identifier[0]);
  host.visit(ctx.oracleTypeReference[0]);
  ctx.expression?.forEach((expression) => host.visit(expression));
}

export function oracleCursorStatement(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.selectStatement) {
    host.visit(ctx.selectStatement[0]);
  }
}

export function oracleExitStatement(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  ctx.expression?.forEach((expression) => host.visit(expression));
}

export function oracleContinueStatement(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  ctx.expression?.forEach((expression) => host.visit(expression));
}

export function oracleRaiseStatement(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.qualifiedName) {
    host.visit(ctx.qualifiedName[0]);
  }
}

export function oracleCaseStatement(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  ctx.expression?.forEach((expression) => host.visit(expression));
  ctx.oracleConditionalBody?.forEach((body) => host.visit(body));
}

export function oracleCallStatement(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  host.visit(ctx.qualifiedName[0]);
  ctx.functionArguments?.forEach((args) => host.visit(args));
}

export function oracleCursorDeclaration(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  const identifier = ctx.identifier?.[0];
  if (identifier) {
    const name = host.visitAs<string>(identifier);
    const token = host.getFirstTokenFromCst(identifier);
    if (name && token) {
      host.getProcedureScope()?.registerCursor(name, token);
    }
    host.visit(identifier);
  }
  ctx.oracleTypeReference?.forEach((reference) => host.visit(reference));
  if (ctx.procedureSignatureSpec) {
    host.visit(ctx.procedureSignatureSpec[0]);
  }
  if (ctx.selectStatement) {
    host.visit(ctx.selectStatement[0]);
  }
}

export function oracleSubtypeDeclaration(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  host.visit(ctx.oracleTypeReference[0]);
  const nameNode = ctx.identifier?.[0];
  const name = nameNode ? host.visitAs<string>(nameNode) : undefined;
  const baseType = getTypeTextFromNode(host, ctx.oracleTypeReference[0]);
  if (name && baseType) {
    host.getProcedureScope()?.registerType(name, { kind: "subtype", baseType });
  }
}

export function oracleTypeReference(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  // %TYPE / %ROWTYPE reference an object, not a data type: never SQL013 it.
  if (ctx.Modulo) {
    return;
  }
  const typeName = ctx.typeName?.[0];
  if (!typeName) {
    return;
  }
  const token = host.getFirstTokenFromCst(typeName);
  if (token && host.getProcedureScope()?.hasType(tokenImage(token))) {
    return;
  }
  host.visit(typeName);
}

export function oracleVariableDeclaration(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  const identifier = ctx.identifier?.[0];
  let declaredName: string | undefined;
  if (identifier) {
    declaredName = host.visitAs<string>(identifier);
    const token = host.getFirstTokenFromCst(identifier);
    if (declaredName && token) {
      host.getProcedureScope()?.registerVariable(declaredName, token);
    }
    host.visit(identifier);
  }
  const typeReference = ctx.oracleTypeReference?.[0];
  if (typeReference) {
    host.visit(typeReference);
    // %TYPE/%ROWTYPE bases are object names, not trackable declared types.
    if (declaredName && !typeReference.children?.Modulo) {
      const typeText = getTypeTextFromNode(host, typeReference);
      if (typeText) {
        host.getProcedureScope()?.registerVariableType(declaredName, typeText);
      }
    }
  }
  if (ctx.expression) {
    ctx.expression.forEach((expression) => host.visit(expression));
  }
}

export function procedureArguments(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.procedureArgument) {
    ctx.procedureArgument.forEach((arg: CstNode) => host.visit(arg));
  }
}

export function procedureArgument(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.oracleProcedureArgumentWithMode) {
    host.visit(ctx.oracleProcedureArgumentWithMode[0]);
    return;
  }
  if (ctx.oracleProcedureArgumentWithoutMode) {
    host.visit(ctx.oracleProcedureArgumentWithoutMode[0]);
    return;
  }

  let mode: "IN" | "OUT" | "INOUT" = "IN";
  if (ctx.procedureArgumentMode) {
    const modeNode = ctx.procedureArgumentMode[0];
    if (modeNode.children?.Inout) {
      mode = "INOUT";
    } else if (modeNode.children?.Out) {
      mode = "OUT";
    } else if (modeNode.children?.In) {
      mode = "IN";
    }
    host.visit(modeNode);
  }
  if (ctx.identifier) {
    const name = host.visitAs<string>(ctx.identifier[0]);
    const token = host.getFirstTokenFromCst(ctx.identifier[0]);
    const procedureScope = host.getProcedureScope();
    if (procedureScope && name && token) {
      procedureScope.registerParameter(name, mode, token);
    }
    host.visit(ctx.identifier[0]);
  }
  if (ctx.typeName) {
    host.visit(ctx.typeName[0]);
  }
}

function visitOracleArgument(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
  mode: ProcedureParamMode,
): void {
  const identifier = ctx.identifier?.[0];
  let declaredName: string | undefined;
  if (identifier) {
    declaredName = host.visitAs<string>(identifier);
    const token = host.getFirstTokenFromCst(identifier);
    if (declaredName && token) {
      host.getProcedureScope()?.registerParameter(declaredName, mode, token);
    }
    host.visit(identifier);
  }
  if (ctx.procedureArgumentMode) {
    host.visit(ctx.procedureArgumentMode[0]);
  }
  if (ctx.typeName) {
    const typeToken = host.getFirstTokenFromCst(ctx.typeName[0]);
    const scope = host.getProcedureScope();
    if (!(typeToken && scope?.hasType(tokenImage(typeToken)))) {
      host.visit(ctx.typeName[0]);
    }
    if (declaredName && typeToken) {
      const typeText = getTypeTextFromNode(host, ctx.typeName[0]);
      if (typeText) {
        scope?.registerVariableType(declaredName, typeText);
      }
    }
  }
  if (ctx.oracleParameterDefault) {
    host.visit(ctx.oracleParameterDefault[0]);
  }
}

export function oracleProcedureArgumentWithMode(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  let mode: ProcedureParamMode = 'IN';
  const modeNode = ctx.procedureArgumentMode?.[0];
  if (modeNode) {
    const children = modeNode.children ?? {};
    if (children.Inout || (children.In && children.Out)) {
      mode = 'INOUT';
    } else if (children.Out) {
      mode = 'OUT';
    }
  }
  visitOracleArgument(host, ctx, mode);
}

export function oracleProcedureArgumentWithoutMode(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  visitOracleArgument(host, ctx, 'IN');
}

export function oracleParameterDefault(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.expression) {
    host.visit(ctx.expression[0]);
  }
}

export function procedureArgumentMode(): void {
  // Syntax-only construct.
}

export function procedureReturnType(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.typeName) {
    host.visit(ctx.typeName[0]);
  }
}

export function procedureSignatureSpec(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  const returnsToken = getFirstReturnsToken(host, ctx);
  const procedureScope = host.getProcedureScope();
  if (returnsToken && procedureScope) {
    procedureScope.setHasReturns(returnsToken);
  }
  if (ctx.procedureReturnType) {
    host.visit(ctx.procedureReturnType[0]);
  }
  if (ctx.executeAsClause) {
    host.visit(ctx.executeAsClause[0]);
  }
}

export function executeAsClause(): void {
  // No validation needed
}

export function procedureBody(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  const stringToken = ctx.StringLiteral?.[0];
  if (stringToken && host.isToken(stringToken)) {
    validateStringProcedureBody(host, stringToken);
    return;
  }
  if (ctx.beginProcBody) {
    host.visit(ctx.beginProcBody[0]);
  }
}

export function beginProcBody(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.procedureStatements) {
    host.visit(ctx.procedureStatements[0]);
  }
}

export function procedureBlock(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.procedureDeclareSection) {
    host.visit(ctx.procedureDeclareSection[0]);
  }
  if (ctx.oracleVariableDeclarations) {
    host.visit(ctx.oracleVariableDeclarations[0]);
  }
  if (ctx.autocommitClause) {
    host.visit(ctx.autocommitClause[0]);
  }
  if (ctx.procedureStatements) {
    host.visit(ctx.procedureStatements[0]);
  }
  if (ctx.exceptionBlock) {
    host.visit(ctx.exceptionBlock[0]);
  }
}

export function autocommitClause(): void {
  // Syntax-only construct.
}

export function procedureDeclareSection(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.variableDeclarations) {
    host.visit(ctx.variableDeclarations[0]);
  }
}

export function variableDeclarations(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.variableDeclaration) {
    ctx.variableDeclaration.forEach((decl: CstNode) => host.visit(decl));
  }
}

export function variableDeclaration(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  const nameToken = getFirstDeclarationNameToken(host, ctx);
  const procedureScope = host.getProcedureScope();
  if (nameToken && procedureScope) {
    procedureScope.registerVariable(
      unquoteIdentifier(host.getTokenText(nameToken)),
      nameToken,
    );
  }
  if (ctx.typeName) {
    host.visit(ctx.typeName[0]);
  }
  if (ctx.expression) {
    host.visit(ctx.expression[0]);
  }
}

export function procedureStatements(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.procedureStatement) {
    ctx.procedureStatement.forEach((stmt: CstNode) => host.visit(stmt));
  }
}

export function procedureStatement(
  host: ProcedureVisitorHost,
  ctx: Record<string, CstNode[]>,
): void {
  if (ctx.procedureBlock) host.visit(ctx.procedureBlock[0]);
  else if (ctx.ifStatement) host.visit(ctx.ifStatement[0]);
  else if (ctx.loopStatement) host.visit(ctx.loopStatement[0]);
  else if (ctx.whileStatement) host.visit(ctx.whileStatement[0]);
  else if (ctx.forStatement) host.visit(ctx.forStatement[0]);
  else if (ctx.exitStatement) host.visit(ctx.exitStatement[0]);
  else if (ctx.raiseStatement) host.visit(ctx.raiseStatement[0]);
  else if (ctx.returnStatement) host.visit(ctx.returnStatement[0]);
  else if (ctx.performStatement) host.visit(ctx.performStatement[0]);
  else if (ctx.arrayAssignmentStatement)
    host.visit(ctx.arrayAssignmentStatement[0]);
  else if (ctx.arrayMethodStatement) host.visit(ctx.arrayMethodStatement[0]);
  else if (ctx.assignmentStatement) host.visit(ctx.assignmentStatement[0]);
  else if (ctx.rollbackStatement) host.visit(ctx.rollbackStatement[0]);
  else if (ctx.commitStatement) host.visit(ctx.commitStatement[0]);
  else if (ctx.executeImmediateStatement)
    host.visit(ctx.executeImmediateStatement[0]);
  else if (ctx.callStatement) host.visit(ctx.callStatement[0]);
  else if (ctx.selectStatement) {
    host.setProcedureTopLevelSelect(true);
    host.visit(ctx.selectStatement[0]);
    host.setProcedureTopLevelSelect(false);
  } else if (ctx.insertStatement) host.visit(ctx.insertStatement[0]);
  else if (ctx.updateStatement) host.visit(ctx.updateStatement[0]);
  else if (ctx.deleteStatement) host.visit(ctx.deleteStatement[0]);
  else if (ctx.createTableStatement) host.visit(ctx.createTableStatement[0]);
  else if (ctx.createViewStatement) host.visit(ctx.createViewStatement[0]);
  else if (ctx.commentStatement) host.visit(ctx.commentStatement[0]);
  else if (ctx.alterTableStatement) host.visit(ctx.alterTableStatement[0]);
  else if (ctx.dropStatement) host.visit(ctx.dropStatement[0]);
  else if (ctx.groomStatement) host.visit(ctx.groomStatement[0]);
  else if (ctx.generateStatisticsStatement)
    host.visit(ctx.generateStatisticsStatement[0]);
}

export function procedureLabel(_ctx: Record<string, CstNode[]>): void {
  // Syntax-only; label resolution deferred to future NZP rule
  void _ctx;
}
