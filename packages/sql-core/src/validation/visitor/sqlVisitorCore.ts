import { collectCstTokens } from "./cstTokens";
import { CstNode, type IRecognitionException, type IToken } from "chevrotain";
import { getAvailableTokenLocation, getTokenLocationOr } from "../tokenLocation";
import type { SqlParser } from "../../netezza/parser";
import { NETEZZA_SQL_PARSING_RUNTIME } from "../../parser/runtime";
import { ScopeBuilder } from "./scopeBuilder";
import type {
  Scope,
  TableInfo,
  ColumnInfo,
  ValidationError,
  TokenPosition,
} from "../types";
import type { SchemaProvider } from "../schemaProvider";
import type { ExternalOptionValueInfo } from "./externalTableConstants";
import * as commandVisitor from "./commandVisitor";
import * as ddlVisitor from "./ddlVisitor";
import * as dmlVisitor from "./dmlVisitor";
import { type DdlVisitorHost } from "./ddlVisitor";
import * as externalTableVisitor from "./externalTableVisitor";
import * as expressionVisitor from "./expressionVisitor";
import { type ExternalTableVisitorHost } from "./externalTableVisitor";
import * as modelVisitor from "./modelVisitor";
import * as procedureVisitor from "./procedureVisitor";
import * as procedureControlVisitor from "./procedureControlVisitor";
import { type ProcedureVisitorHost } from "./procedureVisitor";
import * as queryScopeVisitor from "./queryScopeVisitor";
import { type TypeComparisonVisitorHost } from "./typeComparisonVisitor";
import type {
  SqlVisitorHost,
  SqlVisitorQualificationTraits,
} from "./sqlVisitorHost";
import type { DatabaseSqlValidationProfile } from "@justybase/contracts";
import {
  formatQualifiedObjectName,
  stripIdentifierQuoting as stripNetezzaIdentifierQuoting,
} from "../identifierUtils";
import { NETEZZA_DIALECT_TRAITS } from "../dialectTraits";
import { parseWrappedProcedureStringBody } from "../procedureStringBody";
import { ProcedureScopeBuilder } from "../procedureScopeBuilder";
import { NETEZZA_SQL_VALIDATION_PROFILE } from "../netezzaProfile";
import { getOrderedCstTokens } from "../referenceTokenCollector";
import type { MacroReferenceRange } from "../../parser/runtime";

// Base visitor class from Chevrotain - lazily initialized
type BaseCstVisitorConstructor = ReturnType<
  SqlParser["getBaseCstVisitorConstructor"]
>;
let _BaseSqlVisitor: BaseCstVisitorConstructor | undefined;
function getBaseSqlVisitor(): BaseCstVisitorConstructor {
  if (!_BaseSqlVisitor) {
    _BaseSqlVisitor = NETEZZA_SQL_PARSING_RUNTIME.getSqlParserInstance()
      .getBaseCstVisitorConstructor();
  }
  return _BaseSqlVisitor!;
}

/**
 * Chevrotain's visitor-completeness check walks every grammar rule name. The
 * rule set is fixed per visitor class, so validate each subclass only once;
 * incremental validation constructs a visitor per statement.
 */
const validatedVisitorClasses = new WeakSet<object>();

const BOOLEAN_CONTEXT_TOKEN_TYPES = new Set([
  "Equals",
  "NotEquals",
  "LessThan",
  "GreaterThan",
  "LessThanEquals",
  "GreaterThanEquals",
  "Like",
  "In",
  "Between",
  "Is",
  "Exists",
  "Or",
  "And",
]);

const ARITHMETIC_TOKEN_TYPES = new Set([
  "Plus",
  "Minus",
  "Multiply",
  "Divide",
  "Modulo",
  "Caret",
  "Concat",
]);
export class SqlVisitor
  extends getBaseSqlVisitor()
  implements
    DdlVisitorHost,
    ExternalTableVisitorHost,
    ProcedureVisitorHost,
    SqlVisitorHost,
    TypeComparisonVisitorHost
{
  private scopeBuilder: ScopeBuilder;
  private errors: ValidationError[] = [];
  private schemaProvider?: SchemaProvider;
  private readonly validationProfile: DatabaseSqlValidationProfile;
  private inOrderBy = false;
  private inWhere = false;
  private inProcedureContext = false;
  private inProcedureSqlContext = false;
  private inPerformContext = false;
  private procedureScope: ProcedureScopeBuilder | null = null;
  private procedureTopLevelSelect = false;
  private stringBodyOffsetShift = 0;
  private scriptCreatedProcedureSeed = new Set<string>();
  private scriptCreatedProcedures = new Set<string>();
  private scriptCreatedTableSeed: TableInfo[] = [];
  private scriptCreatedTables: TableInfo[] = [];
  private pendingRenameSource: TableInfo | undefined = undefined;
  private selectOutputAliasesStack: Array<Set<string>> = [];
  // Tracks aliases defined earlier in the current SELECT list (for Netezza alias reuse in select items)
  private selectListAliasesSoFar: Set<string> = new Set();
  private inSelectList = false;
  // In Netezza SQL, WHERE, GROUP BY, and HAVING can also reference SELECT aliases
  private canReferenceSelectAliases = false;
  /** Subqueries in expressions (IN, EXISTS, scalar subselect) — not CTE bodies. */
  private embeddedSelectDepth = 0;
  /** CTEs have their own duplicate-output diagnostic after explicit column aliases are applied. */
  private duplicateOutputWarningSuppressionDepth = 0;
  private macroReferenceRanges: readonly MacroReferenceRange[] = [];

  constructor(
    schemaProvider?: SchemaProvider,
    validationProfile: DatabaseSqlValidationProfile = NETEZZA_SQL_VALIDATION_PROFILE,
    macroReferenceRanges: readonly MacroReferenceRange[] = [],
  ) {
    super();
    this.scopeBuilder = new ScopeBuilder(validationProfile.databaseKind === 'postgresql');
    this.schemaProvider = schemaProvider;
    this.validationProfile = validationProfile;
    this.macroReferenceRanges = macroReferenceRanges;
    const visitorClass = this.constructor;
    if (!validatedVisitorClasses.has(visitorClass)) {
      this.validateVisitor();
      validatedVisitorClasses.add(visitorClass);
    }
  }

  setMacroReferenceRanges(
    ranges: readonly MacroReferenceRange[],
  ): void {
    this.macroReferenceRanges = ranges;
  }

  seedScriptCreatedProcedures(procedureNames: readonly string[]): void {
    this.scriptCreatedProcedureSeed = new Set(procedureNames);
    this.scriptCreatedProcedures = new Set(this.scriptCreatedProcedureSeed);
  }

  visitEmbeddedSelectNode(node: CstNode): void {
    const prevWhere = this.inWhere;
    this.inWhere = false;
    this.embeddedSelectDepth++;
    try {
      this.visit(node);
    } finally {
      this.embeddedSelectDepth--;
      this.inWhere = prevWhere;
    }
  }

  seedScriptCreatedTables(tables: readonly TableInfo[]): void {
    this.scriptCreatedTableSeed = tables.map((table) => ({
      ...table,
      columns: table.columns.map((column) => ({ ...column })),
    }));
    this.scriptCreatedTables = this.scriptCreatedTableSeed.map((table) => ({
      ...table,
      columns: table.columns.map((column) => ({ ...column })),
    }));
  }

  getScriptCreatedProcedureNames(): string[] {
    return Array.from(this.scriptCreatedProcedures);
  }

  getScriptScopeTables(): TableInfo[] {
    return this.scriptCreatedTables.map((table) => ({
      ...table,
      columns: table.columns.map((column) => ({ ...column })),
    }));
  }

  addScriptCreatedTable(table: TableInfo): void {
    this.scriptCreatedTables.push(table);
  }

  removeScriptCreatedTable(table: TableInfo): void {
    const matchesQualifier = (
      dropped: string | undefined,
      known: string | undefined,
    ): boolean =>
      dropped === undefined ||
      (known !== undefined && dropped.toUpperCase() === known.toUpperCase());

    this.scriptCreatedTables = this.scriptCreatedTables.filter(
      (knownTable) =>
        knownTable.name.toUpperCase() !== table.name.toUpperCase() ||
        !matchesQualifier(table.database, knownTable.database) ||
        !matchesQualifier(table.schema, knownTable.schema),
    );
  }

  getScopeBuilder(): ScopeBuilder {
    return this.scopeBuilder;
  }

  getSchemaProvider(): SchemaProvider | undefined {
    return this.schemaProvider;
  }

  hasMacroReferenceInCst(node: CstNode): boolean {
    const tokens = getOrderedCstTokens(node);
    const firstToken = tokens[0];
    const lastToken = tokens[tokens.length - 1];
    const startOffset = getAvailableTokenLocation(firstToken?.startOffset);
    if (!firstToken || !lastToken || startOffset === undefined) {
      return false;
    }
    const lastStartOffset =
      getAvailableTokenLocation(lastToken.startOffset) ?? startOffset;
    const endOffset =
      lastStartOffset + (lastToken.image?.length ?? 0);
    return this.macroReferenceRanges.some(
      (range) =>
        range.startOffset < endOffset && range.endOffset > startOffset,
    );
  }

  hasMacroReferenceInToken(token: IToken): boolean {
    const startOffset = getAvailableTokenLocation(token.startOffset);
    if (startOffset === undefined) return false;
    const endOffset = startOffset + (token.image?.length ?? 0);
    return this.macroReferenceRanges.some(
      (range) => range.startOffset < endOffset && range.endOffset > startOffset,
    );
  }

  getInProcedureContext(): boolean {
    return this.inProcedureContext;
  }

  getInProcedureSqlContext(): boolean {
    return this.inProcedureSqlContext;
  }

  setInProcedureSqlContext(value: boolean): void {
    this.inProcedureSqlContext = value;
  }

  setInProcedureContext(value: boolean): void {
    this.inProcedureContext = value;
  }

  getProcedureScope(): ProcedureScopeBuilder | null {
    return this.procedureScope;
  }

  getInOrderBy(): boolean {
    return this.inOrderBy;
  }

  setInOrderBy(value: boolean): void {
    this.inOrderBy = value;
  }

  getInWhere(): boolean {
    return this.inWhere;
  }

  setInWhere(value: boolean): void {
    this.inWhere = value;
  }

  getInPerformContext(): boolean {
    return this.inPerformContext;
  }

  setInPerformContext(value: boolean): void {
    this.inPerformContext = value;
  }

  getInSelectList(): boolean {
    return this.inSelectList;
  }

  setInSelectList(value: boolean): void {
    this.inSelectList = value;
  }

  getSelectListAliasesSoFar(): Set<string> {
    return this.selectListAliasesSoFar;
  }

  setSelectListAliasesSoFar(value: Set<string>): void {
    this.selectListAliasesSoFar = value;
  }

  getCanReferenceSelectAliases(): boolean {
    return this.canReferenceSelectAliases;
  }

  setCanReferenceSelectAliases(value: boolean): void {
    this.canReferenceSelectAliases = value;
  }

  getEmbeddedSelectDepth(): number {
    return this.embeddedSelectDepth;
  }

  setEmbeddedSelectDepth(value: number): void {
    this.embeddedSelectDepth = value;
  }

  getDuplicateOutputWarningSuppressionDepth(): number {
    return this.duplicateOutputWarningSuppressionDepth;
  }

  setDuplicateOutputWarningSuppressionDepth(value: number): void {
    this.duplicateOutputWarningSuppressionDepth = value;
  }

  setProcedureScope(scope: ProcedureScopeBuilder | null): void {
    this.procedureScope = scope;
  }

  getProcedureTopLevelSelect(): boolean {
    return this.procedureTopLevelSelect;
  }

  setProcedureTopLevelSelect(value: boolean): void {
    this.procedureTopLevelSelect = value;
  }

  getStringBodyOffsetShift(): number {
    return this.stringBodyOffsetShift;
  }

  setStringBodyOffsetShift(value: number): void {
    this.stringBodyOffsetShift = value;
  }

  getValidationProfile(): DatabaseSqlValidationProfile {
    return this.validationProfile;
  }

  addScriptCreatedProcedure(name: string): void {
    this.scriptCreatedProcedures.add(name);
  }

  hasScriptCreatedProcedure(name: string): boolean {
    return this.scriptCreatedProcedures.has(name);
  }

  formatRelationName(
    database: string | undefined,
    schema: string | undefined,
    name: string,
  ): string {
    return formatQualifiedObjectName(
      database,
      schema,
      name,
    );
  }

  // Dialect hooks. sql-core implements Netezza; product adapters subclass SqlVisitor to serve other
  // dialects, so grammar rules get their visitor methods in this one class.

  stripIdentifierQuoting(text: string): string {
    return stripNetezzaIdentifierQuoting(text);
  }

  getQualificationTraits(): SqlVisitorQualificationTraits {
    return NETEZZA_DIALECT_TRAITS.qualification;
  }

  parseProcedureStringBody(decodedBody: string): {
    beginProcBody?: CstNode;
    parserErrors: IRecognitionException[];
  } {
    return parseWrappedProcedureStringBody(decodedBody);
  }

  /** Netezza quoted identifiers are case-sensitive, so "dimdate" does not resolve to DIMDATE. */
  protected quotedIdentifiersAreCaseSensitive(): boolean {
    return true;
  }

  isDropTargetTableLike(): boolean {
    return this._dropTargetIsTableLike;
  }

  setDropTargetIsTableLike(value: boolean): void {
    this._dropTargetIsTableLike = value;
  }

  setPendingRenameSource(table: TableInfo | undefined): void {
    this.pendingRenameSource = table;
  }

  getPendingRenameSource(): TableInfo | undefined {
    return this.pendingRenameSource;
  }

  validateTableExists(table: TableInfo, tableNameNode: CstNode): void {
    if (table.isDynamicMacro || this.hasMacroReferenceInCst(tableNameNode)) {
      return;
    }
    if (!this.schemaProvider) return;

    const matchesScriptTable = this.scriptCreatedTables.some((knownTable) => {
      if (knownTable.name.toUpperCase() !== table.name.toUpperCase()) {
        return false;
      }

      const matchesQualifier = (
        requested: string | undefined,
        known: string | undefined,
      ): boolean =>
        requested === undefined ||
        (known !== undefined &&
          requested.toUpperCase() === known.toUpperCase());

      return (
        matchesQualifier(table.database, knownTable.database) &&
        matchesQualifier(table.schema, knownTable.schema)
      );
    });
    if (matchesScriptTable) return;

    // SchemaProvider implementations may return "true" when existence is unknown (e.g. cache not loaded).
    if (
      this.schemaProvider.tableExists(table.database, table.schema, table.name) &&
      !this.isQuotedNameCaseMismatch(table, tableNameNode)
    ) {
      return;
    }

    const token = this.getFirstTokenFromCst(tableNameNode);
    if (!token) return;

    const relationName = this.formatRelationName(
      table.database,
      table.schema,
      table.name,
    );
    // The diagnostic covers the whole object name as written, qualifiers included.
    this.addErrorAtPosition(
      `Relation '${relationName}' does not exist`,
      this.getCstSpanPosition(tableNameNode, token),
      "error",
      "SQL006",
    );
  }

  /**
   * Quoted identifiers are case-sensitive in Netezza: "dimdate" does not name DIMDATE.
   */
  isQuotedNameCaseMismatch(
    table: TableInfo,
    tableNameNode: CstNode,
  ): boolean {
    const nameTokens = collectCstTokens([tableNameNode]).filter(
      (token) => token.tokenType.name !== "Dot",
    );
    const last = nameTokens[nameTokens.length - 1];
    if (!this.quotedIdentifiersAreCaseSensitive()) return false;
    if (!last || !last.image.startsWith('"')) return false;
    const actual = this.schemaProvider?.getTable(
      table.database,
      table.schema,
      table.name,
    );
    return actual !== undefined && actual.name !== table.name;
  }

  /** Position spanning the first to the last token of a CST node. */
  getCstSpanPosition(node: CstNode, first: IToken): TokenPosition {
    let last = first;
    const visit = (current: CstNode): void => {
      const currentChildren = current.children ?? {};
      for (const key in currentChildren) {
        const value = currentChildren[key];
        if (!Array.isArray(value)) continue;
        for (const child of value) {
          if (this.isToken(child)) {
            if ((child.startOffset ?? 0) > (last.startOffset ?? 0)) last = child;
          } else if (this.isCstNode(child)) {
            visit(child);
          }
        }
      }
    };
    visit(node);
    const start = this.getTokenPosition(first);
    const end = this.getTokenPosition(last);
    return { ...start, endLine: end.endLine, endColumn: end.endColumn };
  }

  // Helper methods
  private getTokenPosition(token: IToken): TokenPosition {
    const startLine = getTokenLocationOr(token.startLine, 1);
    const startColumn = getTokenLocationOr(token.startColumn, 1);
    return {
      startLine,
      startColumn,
      endLine: getTokenLocationOr(token.endLine, startLine),
      endColumn:
        (getAvailableTokenLocation(token.endColumn) !== undefined
          ? token.endColumn! + 1
          : startColumn + (token.image?.length || 0)),
      offset: getTokenLocationOr(token.startOffset, 0),
    };
  }

  addError(
    message: string,
    token: IToken,
    severity: ValidationError["severity"] = "error",
    code = "SQL001",
    suggestedFix?: string,
  ): void {
    this.addErrorAtPosition(
      message,
      this.getTokenPosition(token),
      severity,
      code,
      suggestedFix,
    );
  }

  addErrorAtPosition(
    message: string,
    position: TokenPosition,
    severity: ValidationError["severity"] = "error",
    code = "SQL001",
    suggestedFix?: string,
  ): void {
    const resolvedPosition =
      this.stringBodyOffsetShift !== 0
        ? {
            ...position,
            offset: (position.offset ?? 0) + this.stringBodyOffsetShift,
          }
        : position;
    this.errors.push({
      message,
      severity,
      position: resolvedPosition,
      code,
      suggestedFix,
    });
  }

  getTokenText(token: IToken | IToken[] | undefined): string {
    if (!token) return "";
    if (Array.isArray(token)) {
      return token[0]?.image || "";
    }
    return token?.image || "";
  }

  isCstNode(value: unknown): value is CstNode {
    return (
      typeof value === "object" &&
      value !== null &&
      "name" in value &&
      "children" in value
    );
  }

  isToken(value: unknown): value is IToken {
    return (
      typeof value === "object" &&
      value !== null &&
      "image" in value &&
      "tokenType" in value
    );
  }

  getFirstTokenFromCst(node: CstNode): IToken | undefined {
    const children = node.children ?? {};

    for (const key in children) {
      const value = children[key];
      if (!Array.isArray(value)) continue;

      for (const child of value) {
        if (this.isToken(child)) return child;
        if (this.isCstNode(child)) {
          const token = this.getFirstTokenFromCst(child);
          if (token) return token;
        }
      }
    }

    return undefined;
  }

  getCurrentSelectOutputAliases(): Set<string> | undefined {
    return this.selectOutputAliasesStack[
      this.selectOutputAliasesStack.length - 1
    ];
  }

  pushSelectOutputAliases(value: Set<string>): void {
    this.selectOutputAliasesStack.push(value);
  }

  replaceCurrentSelectOutputAliases(value: Set<string>): void {
    this.selectOutputAliasesStack[this.selectOutputAliasesStack.length - 1] =
      value;
  }

  popSelectOutputAliases(): Set<string> | undefined {
    return this.selectOutputAliasesStack.pop();
  }

  private containsTokenType(
    node: CstNode,
    tokenTypeNames: Set<string>,
  ): boolean {
    const children = node.children ?? {};

    for (const key in children) {
      const value = children[key];
      if (!Array.isArray(value)) continue;

      for (const child of value) {
        if (this.isToken(child)) {
          const typeName = (child.tokenType as { name?: string } | undefined)
            ?.name;
          if (typeName && tokenTypeNames.has(typeName)) {
            return true;
          }
        } else if (this.isCstNode(child)) {
          if (this.containsTokenType(child, tokenTypeNames)) {
            return true;
          }
        }
      }
    }

    return false;
  }

  validateBooleanContext(
    expressionNode: CstNode,
    token: IToken,
    context: string,
  ): void {
    // If we see any comparison / boolean operators - assume boolean.
    if (this.containsTokenType(expressionNode, BOOLEAN_CONTEXT_TOKEN_TYPES)) {
      return;
    }

    // If it looks like arithmetic/concat without comparisons, flag as error (common mistake in ON/WHERE).
    if (this.containsTokenType(expressionNode, ARITHMETIC_TOKEN_TYPES)) {
      this.addError(
        `${context} expression must be boolean`,
        token,
        "error",
        "SQL010",
      );
    }
  }

  validateDataType(
    typeInfo: { name: string; params: string[] },
    token: IToken,
  ): void {
    // Locally declared PL/SQL types are known to the procedure scope even
    // though they are not builtin dialect types.
    if (this.getProcedureScope()?.hasType(typeInfo.name)) {
      return;
    }
    const spec = this.validationProfile.getTypeSpec(typeInfo.name);
    if (!spec) {
      this.addError(
        `Data type '${typeInfo.name}' does not exist`,
        token,
        "error",
        "SQL013",
      );
      return;
    }

    const normalizedParams = typeInfo.params.map((p) => p.toUpperCase());
    const hasAny = normalizedParams.includes("ANY");
    if (hasAny) {
      const isSingleAny =
        normalizedParams.length === 1 && normalizedParams[0] === "ANY";
      const canUseAny =
        isSingleAny &&
        this.inProcedureContext &&
        this.validationProfile.supportsProcedureAnySizeArgument(typeInfo.name);
      if (!canUseAny) {
        this.addError(
          `Invalid parameters for data type '${typeInfo.name}'`,
          token,
          "error",
          "SQL014",
        );
      }
      return;
    }

    if (
      typeInfo.params.length < spec.paramsMin ||
      typeInfo.params.length > spec.paramsMax
    ) {
      this.addError(
        `Invalid parameters for data type '${typeInfo.name}'`,
        token,
        "error",
        "SQL014",
      );
    }

    if (spec.warnIfNoLength && typeInfo.params.length === 0) {
      this.addError(
        `Type '${typeInfo.name}' should specify a length, e.g. ${spec.canonical}(10)`,
        token,
        "warning",
        "SQL012",
      );
    }
  }

  findDescendantCstNode(
    node: CstNode,
    targetName: string,
  ): CstNode | undefined {
    if (node.name === targetName) return node;

    const children = node.children ?? {};
    for (const key in children) {
      const value = children[key];
      if (!Array.isArray(value)) continue;

      for (const child of value) {
        if (!this.isCstNode(child)) continue;
        const found = this.findDescendantCstNode(child, targetName);
        if (found) return found;
      }
    }

    return undefined;
  }

  findDescendantCstNodeBounded(
    node: CstNode,
    targetName: string,
    boundaryRules: ReadonlySet<string> = SqlVisitor.expressionSearchBoundaries,
  ): CstNode | undefined {
    if (boundaryRules.has(node.name)) {
      return undefined;
    }
    if (node.name === targetName) return node;

    const children = node.children ?? {};
    for (const key in children) {
      const value = children[key];
      if (!Array.isArray(value)) continue;

      for (const child of value) {
        if (!this.isCstNode(child)) continue;
        const found = this.findDescendantCstNodeBounded(
          child,
          targetName,
          boundaryRules,
        );
        if (found) return found;
      }
    }

    return undefined;
  }

  private static readonly expressionSearchBoundaries = new Set([
    "subquery",
    "selectStatement",
    "withStatement",
  ]);

  applyKnownTableInfo(table: TableInfo, known: TableInfo): void {
    table.database ??= known.database;
    table.schema ??= known.schema;
    table.isCte = table.isCte || known.isCte;
    table.isTempTable = table.isTempTable || known.isTempTable;
    if (table.columns.length === 0 && known.columns.length > 0) {
      table.columns = known.columns;
    }
  }

  visitAs<T>(cstNode: CstNode): T {
    return this.visit(cstNode) as T;
  }

  statements(ctx: Record<string, CstNode[]>): {
    scope: Scope;
    errors: ValidationError[];
  } {
    this.scopeBuilder.reset();
    this.errors = [];
    this.scriptCreatedProcedures = new Set(this.scriptCreatedProcedureSeed);
    this.scriptCreatedTables = this.scriptCreatedTableSeed.map((table) => ({
      ...table,
      columns: table.columns.map((column) => ({ ...column })),
    }));
    for (const table of this.scriptCreatedTableSeed) {
      this.scopeBuilder.addTable({
        ...table,
        columns: table.columns.map((column) => ({ ...column })),
      });
    }

    if (ctx.statement) {
      ctx.statement.forEach((statement: CstNode) => {
        this.visit(statement);
      });
    }

    return {
      scope: this.scopeBuilder.getCurrentScope(),
      errors: this.errors,
    };
  }

  statement(ctx: Record<string, CstNode[]>): void {
    const postgresqlRule = Object.keys(ctx).find(name => name.startsWith('postgresql'));
    if (postgresqlRule && ctx[postgresqlRule]?.[0]) {
      this.visit(ctx[postgresqlRule][0]);
      return;
    }
    // Every `db2*` child of `statement` comes from the Db2-only statement
    // alternatives; clause rules appear under their own parents, never here.
    const db2Rule = Object.keys(ctx).find(name => name.startsWith('db2'));
    if (db2Rule && ctx[db2Rule]?.[0]) {
      this.visit(ctx[db2Rule][0]);
      return;
    }
    // Delegate to specific statement type
    if (ctx.selectStatement) {
      this.visit(ctx.selectStatement[0]);
    } else if (ctx.duckdbFromFirstStatement) {
      this.visit(ctx.duckdbFromFirstStatement[0]);
    } else if (ctx.duckdbCreateOrReplaceTableStatement) {
      this.visit(ctx.duckdbCreateOrReplaceTableStatement[0]);
    } else if (ctx.withAnyStatement) {
      this.visit(ctx.withAnyStatement[0]);
    } else if (ctx.createDatabaseStatement) {
      this.visit(ctx.createDatabaseStatement[0]);
    } else if (ctx.createGroupStatement) {
      this.visit(ctx.createGroupStatement[0]);
    } else if (ctx.createSequenceStatement) {
      this.visit(ctx.createSequenceStatement[0]);
    } else if (ctx.createSchemaStatement) {
      this.visit(ctx.createSchemaStatement[0]);
    } else if (ctx.createExternalTableStatement) {
      this.visit(ctx.createExternalTableStatement[0]);
    } else if (ctx.createTableStatement) {
      this.visit(ctx.createTableStatement[0]);
    } else if (ctx.createProcedureStatement) {
      this.visit(ctx.createProcedureStatement[0]);
    } else if (ctx.oracleAnonymousBlock) {
      this.visit(ctx.oracleAnonymousBlock[0]);
    } else if (ctx.oraclePackageUnit) {
      this.visit(ctx.oraclePackageUnit[0]);
    } else if (ctx.oracleTriggerUnit) {
      this.visit(ctx.oracleTriggerUnit[0]);
    } else if (ctx.createSynonymStatement) {
      this.visit(ctx.createSynonymStatement[0]);
    } else if (ctx.createViewStatement) {
      this.visit(ctx.createViewStatement[0]);
    } else if (ctx.commentStatement) {
      this.visit(ctx.commentStatement[0]);
    } else if (ctx.alterTableStatement) {
      this.visit(ctx.alterTableStatement[0]);
    } else if (ctx.dropStatement) {
      this.visit(ctx.dropStatement[0]);
    } else if (ctx.truncateStatement) {
      this.visit(ctx.truncateStatement[0]);
    } else if (ctx.groomStatement) {
      this.visit(ctx.groomStatement[0]);
    } else if (ctx.generateStatisticsStatement) {
      this.visit(ctx.generateStatisticsStatement[0]);
    } else if (ctx.showStatement) {
      this.visit(ctx.showStatement[0]);
    } else if (ctx.copyStatement) {
      this.visit(ctx.copyStatement[0]);
    } else if (ctx.lockStatement) {
      this.visit(ctx.lockStatement[0]);

    } else if (ctx.mergeStatement) {
      this.visit(ctx.mergeStatement[0]);
    } else if (ctx.reindexStatement) {
      this.visit(ctx.reindexStatement[0]);
    } else if (ctx.resetStatement) {
      this.visit(ctx.resetStatement[0]);
    } else if (ctx.withStatement) {
      this.visit(ctx.withStatement[0]);
    } else if (ctx.insertStatement) {
      this.visit(ctx.insertStatement[0]);
    } else if (ctx.updateStatement) {
      this.visit(ctx.updateStatement[0]);
    } else if (ctx.deleteStatement) {
      this.visit(ctx.deleteStatement[0]);
    } else if (ctx.commitStatement) {
      this.visit(ctx.commitStatement[0]);
    } else if (ctx.rollbackStatement) {
      this.visit(ctx.rollbackStatement[0]);
    } else if (ctx.beginStatement) {
      this.visit(ctx.beginStatement[0]);
    } else if (ctx.setStatement) {
      this.visit(ctx.setStatement[0]);
    } else if (ctx.variableSetStatement) {
      this.visit(ctx.variableSetStatement[0]);
    }
  }

  setStatement(ctx: Record<string, CstNode[]>): void {
    commandVisitor.visitCommandTail(this, ctx);
  }

  showStatement(ctx: Record<string, CstNode[]>): void {
    commandVisitor.visitCommandTail(this, ctx);
  }

  copyStatement(ctx: Record<string, CstNode[]>): void {
    commandVisitor.visitCommandTail(this, ctx);
  }

  lockStatement(ctx: Record<string, CstNode[]>): void {
    commandVisitor.lockStatement(this, ctx);
  }

  mergeStatement(ctx: Record<string, CstNode[]>): void {
    if (this.getValidationProfile().databaseKind === 'postgresql') {
      const scope = this.getScopeBuilder();
      scope.enterScope();
      try {
        if (ctx.tableName) {
          const table = this.visitAs<TableInfo>(ctx.tableName[0]);
          table.columns = this.getSchemaProvider()?.getTable(table.database, table.schema, table.name)?.columns ?? [];
          if (ctx.aliasOptional) table.alias = this.visitAs<string>(ctx.aliasOptional[0]);
          scope.addTable(table);
        }
        this.visitPostgresqlChildren(ctx);
      } finally { scope.exitScope(); }
    } else commandVisitor.visitCommandTail(this, ctx);
  }

  reindexStatement(ctx: Record<string, CstNode[]>): void {
    commandVisitor.visitCommandTail(this, ctx);
  }

  resetStatement(ctx: Record<string, CstNode[]>): void {
    commandVisitor.visitCommandTail(this, ctx);
  }

  beginStatement(ctx: Record<string, CstNode[]>): void {
    commandVisitor.visitCommandTail(this, ctx);
  }

  variableSetStatement(ctx: Record<string, CstNode[]>): void {
    commandVisitor.variableSetStatement(this, ctx);
  }

  selectStatement(ctx: Record<string, CstNode[]>): ColumnInfo[] {
    return queryScopeVisitor.selectStatement(this, ctx);
  }

  duckdbFromFirstStatement(ctx: Record<string, CstNode[]>): ColumnInfo[] {
    return queryScopeVisitor.selectStatement(this, ctx);
  }

  duckdbCreateOrReplaceTableStatement(ctx: Record<string, CstNode[]>): void {
    ddlVisitor.createTableStatement(this, ctx);
  }

  duckdbWhereAndSampleClause(ctx: Record<string, CstNode[]>): void {
    if (ctx.whereClause) this.visit(ctx.whereClause[0]);
    if (ctx.duckdbSampleClause) this.visit(ctx.duckdbSampleClause[0]);
    if (ctx.duckdbRepeatableClause) this.visit(ctx.duckdbRepeatableClause[0]);
  }

  duckdbSampleClause(): void {
    // Sampling syntax contains only sampling parameters and has no schema references.
  }

  duckdbRepeatableClause(): void {
    // REPEATABLE accepts a numeric seed only.
  }

  duckdbWindowAndQualifyClause(ctx: Record<string, CstNode[]>): void {
    if (ctx.duckdbWindowClause) this.visit(ctx.duckdbWindowClause[0]);
    if (ctx.duckdbQualifyClause) this.visit(ctx.duckdbQualifyClause[0]);
  }

  duckdbWindowClause(ctx: Record<string, CstNode[]>): void {
    for (const ruleName of ["partitionByClause", "orderByClause", "windowFrameClause"]) {
      for (const node of ctx[ruleName] ?? []) this.visit(node);
    }
  }

  duckdbQualifyClause(ctx: Record<string, CstNode[]>): void {
    if (ctx.expression) this.visit(ctx.expression[0]);
  }

  duckdbListLiteral(ctx: Record<string, CstNode[]>): void {
    if (ctx.expression) {
      ctx.expression.forEach((expression) => this.visit(expression));
    }
  }

  duckdbNamedArgument(ctx: Record<string, CstNode[]>): void {
    if (ctx.expression) this.visit(ctx.expression[0]);
  }

  setOperation(): void {
    // Syntax-only construct; no semantic checks needed.
  }

  parenthesizedSetStatement(ctx: Record<string, CstNode[]>): void {
    commandVisitor.parenthesizedSetStatement(this, ctx);
  }

  createSequenceStatement(ctx: Record<string, CstNode[]>): void {
    commandVisitor.createSequenceStatement(this, ctx);
  }

  createSchemaStatement(ctx: Record<string, CstNode[]>): void {
    commandVisitor.createSchemaStatement(this, ctx);
  }

  commentColumnTarget(): void {
    // Validated by commentStatement, which needs the whole path.
  }

  fromClause(ctx: Record<string, CstNode[]>): void {
    queryScopeVisitor.fromClause(this, ctx);
  }

  tableReference(ctx: Record<string, CstNode[]>): void {
    queryScopeVisitor.tableReference(this, ctx);
  }

  tableSource(ctx: Record<string, CstNode[]>): void {
    queryScopeVisitor.tableSource(this, ctx);
  }

  tableName(ctx: Record<string, CstNode[]>): TableInfo {
    return queryScopeVisitor.tableName(this, ctx);
  }

  qualifiedName(ctx: { identifier?: CstNode[]; Dot?: IToken[] }): {
    name: string;
    schema?: string;
    database?: string;
  } {
    return queryScopeVisitor.qualifiedName(this, ctx);
  }

  identifier(ctx: Record<string, IToken[]>): string {
    // Get the first token (identifier or keyword)
    for (const key in ctx) {
      const tokens = ctx[key];
      if (Array.isArray(tokens) && tokens.length > 0) {
        const text = this.getTokenText(tokens[0]);
        return this.getValidationProfile().databaseKind === 'postgresql' && !text.startsWith('"')
          ? text.toLowerCase() : this.stripIdentifierQuoting(text);
      }
    }
    return "";
  }

  aliasOptional(ctx: Record<string, CstNode[]>): string | undefined {
    if (ctx.alias) {
      return this.visitAs<string>(ctx.alias[0]);
    }
    return undefined;
  }

  alias(ctx: Record<string, CstNode[] | IToken[]>): string {
    if (ctx.identifier) {
      return this.stripIdentifierQuoting(
        this.visitAs<string>(ctx.identifier[0] as unknown as CstNode),
      );
    }
    const relaxedNameNode =
      ctx.netezzaRelaxedName?.[0] ?? ctx.sqliteRelaxedName?.[0];
    if (relaxedNameNode && this.isCstNode(relaxedNameNode)) {
      const token = this.getFirstTokenFromCst(relaxedNameNode);
      return this.stripIdentifierQuoting(this.getTokenText(token));
    }
    const token =
      (ctx.Identifier?.[0] as unknown as IToken | undefined) ||
      (ctx.QuotedIdentifier?.[0] as unknown as IToken | undefined);
    return this.stripIdentifierQuoting(this.getTokenText(token));
  }

  netezzaRelaxedName(): void {
    // Tokens are consumed by parent alias/columnReference handlers.
  }

  subquery(ctx: Record<string, CstNode[]>): TableInfo {
    return queryScopeVisitor.subquery(this, ctx);
  }

  joinClause(ctx: Record<string, CstNode[]>): void {
    queryScopeVisitor.joinClause(this, ctx);
  }

  selectClause(ctx: Record<string, CstNode[]>): ColumnInfo[] {
    return queryScopeVisitor.selectClause(this, ctx);
  }

  intoClause(): void {
    // INTO targets in NZPLSQL are variables, not table references.
  }

  selectList(ctx: Record<string, CstNode[]>): ColumnInfo[] {
    return queryScopeVisitor.selectList(this, ctx);
  }

  selectItem(ctx: Record<string, CstNode[]>): ColumnInfo[] {
    return queryScopeVisitor.selectItem(this, ctx);
  }

  starExpression(ctx: Record<string, CstNode[] | IToken[]>): ColumnInfo[] {
    return queryScopeVisitor.starExpression(this, ctx);
  }

  expression(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.expression(this, ctx);
  }

  orExpression(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.orExpression(this, ctx);
  }

  andExpression(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.andExpression(this, ctx);
  }

  notExpression(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.notExpression(this, ctx);
  }

  comparisonExpression(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.comparisonExpression(this, ctx);
  }

  comparisonRhs(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.comparisonRhs(this, ctx);
  }

  inExpression(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.inExpression(this, ctx);
  }

  betweenExpression(): void {
    // Handled by comparisonExpression
  }

  isExpression(): void {
    // Handled by comparisonExpression
  }

  literal(): void {
    // No validation needed for literals
  }

  typeLiteral(): void {
    // No validation needed for type literals (e.g., ABSTIME 'now', TIMESTAMP '2023-01-01')
  }

  additiveExpression(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.additiveExpression(this, ctx);
  }

  multiplicativeExpression(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.multiplicativeExpression(this, ctx);
  }

  unaryExpression(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.unaryExpression(this, ctx);
  }

  castExpression(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.castExpression(this, ctx);
  }

  primaryExpression(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.primaryExpression(this, ctx);
  }

  existsExpression(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.existsExpression(this, ctx);
  }

  sequenceValueExpression(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.sequenceValueExpression(this, ctx);
  }

  expressionList(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.expressionList(this, ctx);
  }

  columnReference(ctx: Record<string, CstNode[] | IToken[]>): void {
    expressionVisitor.columnReference(this, ctx);
  }

  functionCall(ctx: Record<string, CstNode[] | IToken[]>): void {
    expressionVisitor.functionCall(this, ctx);
  }

  functionArguments(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.functionArguments(this, ctx);
  }

  overClause(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.overClause(this, ctx);
  }

  filterClause(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.filterClause(this, ctx);
  }

  withinGroupClause(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.withinGroupClause(this, ctx);
  }

  partitionByClause(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.partitionByClause(this, ctx);
  }

  windowFrameClause(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.windowFrameClause(this, ctx);
  }

  frameBound(): void {
    // Syntax-only construct.
  }

  excludeClause(): void {
    // Syntax-only construct.
  }

  castFunctionExpression(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.castFunctionExpression(this, ctx);
  }

  extractExpression(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.extractExpression(this, ctx);
  }

  caseExpression(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.caseExpression(this, ctx);
  }

  whereClause(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.whereClause(this, ctx);
  }

  groupByClause(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.groupByClause(this, ctx);
  }

  groupByElement(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.groupByElement(this, ctx);
  }

  groupingSetsExpression(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.groupingSetsExpression(this, ctx);
  }

  groupingSet(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.groupingSet(this, ctx);
  }

  havingClause(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.havingClause(this, ctx);
  }

  orderByClause(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.orderByClause(this, ctx);
  }

  orderByItem(ctx: Record<string, CstNode[]>): void {
    expressionVisitor.orderByItem(this, ctx);
  }

  limitClause(): void {
    // No validation needed
  }

  fetchFirstClause(): void {
    // No validation needed
  }

  offsetClause(): void {
    // No validation needed
  }

  offsetFetchClause(): void {
    // No validation needed
  }

  createTableStatement(ctx: Record<string, CstNode[]>): void {
    ddlVisitor.createTableStatement(this, ctx);
  }

  db2TableOption(): void { /* Physical table options do not introduce query scope. */ }
  db2PartitionClause(): void { /* Partition metadata does not introduce query scope. */ }
  db2PartitionKeyList(): void { /* Partition metadata does not introduce query scope. */ }
  db2PartitionNullOrder(): void { /* Partition null ordering does not introduce query scope. */ }
  db2PartitionDefinition(): void { /* Partition metadata does not introduce query scope. */ }
  db2PartitionBoundary(): void { /* Partition boundary expressions are not query rows. */ }
  db2PartitionInclusivity(): void { /* Partition boundary attributes have no query scope. */ }
  db2ConstraintAttributes(): void { /* Enforcement attributes do not introduce query scope. */ }
  db2AlterTablePartitionAction(ctx: Record<string, CstNode[]>): void {
    // Partition boundaries are literal ranges, not query scope. Visiting the
    // action keeps ALTER TABLE from reporting a missing action.
    for (const node of ctx.db2PartitionRangeDefinition ?? []) {
      this.visit(node);
    }
    for (const node of ctx.qualifiedName ?? []) {
      this.visit(node);
    }
  }
  db2PartitionRangeDefinition(ctx: Record<string, CstNode[]>): void {
    for (const node of [
      ...(ctx.db2PartitionStartClause ?? []),
      ...(ctx.db2PartitionEndClause ?? []),
    ]) {
      this.visit(node);
    }
  }
  db2PartitionStartClause(ctx: Record<string, CstNode[]>): void {
    for (const node of ctx.db2PartitionBoundaryValue ?? []) this.visit(node);
  }
  db2PartitionEndClause(ctx: Record<string, CstNode[]>): void {
    for (const node of ctx.db2PartitionBoundaryValue ?? []) this.visit(node);
  }
  db2PartitionBoundaryValue(): void { /* Boundary literals are not query rows. */ }
  db2PartitionKeywordOrIdentifier(): void { /* The PARTITION keyword has no query scope. */ }
  db2CreateIndexStatement(): void { /* Index keys resolve against the target table, not query scope. */ }
  db2IndexTailToken(): void { /* Physical index options have no query scope. */ }
  db2IndexKeyList(): void { /* Index keys are not query rows. */ }
  db2IndexKeyColumn(): void { /* Index keys are not query rows. */ }
  db2RenameTableStatement(): void { /* Rename targets carry no query scope. */ }
  db2AdminCommandStatement(): void { /* Utility options have no query scope. */ }
  db2CreateTriggerStatement(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.db2CreateTriggerStatement(this, ctx);
  }
  db2LabelStatement(): void { /* Label text is a literal. */ }
  db2ExportStatement(ctx: Record<string, CstNode[]>): void {
    for (const node of ctx.selectStatement ?? []) this.visit(node);
    for (const node of ctx.withAnyStatement ?? []) this.visit(node);
  }
  db2ImportStatement(): void { /* Import target modes are utility options. */ }
  db2EndBlockKeyword(): void { /* Structural END keyword. */ }
  db2CompoundBody(): void { /* Compound bodies compile in their own scope. */ }
  db2IdentityClause(): void { /* Identity generation options do not introduce query scope. */ }
  db2IdentityOptionToken(): void { /* Identity generation options do not introduce query scope. */ }
  db2CommentConstraint(): void { /* Constraint comments carry no query scope. */ }
  db2RefreshTableStatement(ctx: Record<string, CstNode[]>): void {
    // REFRESH TABLE resolves a materialized query table; report it like any
    // other relation reference so the table-existence check still applies.
    for (const node of ctx.qualifiedName ?? []) this.visit(node);
  }
  db2AlterTableOptionAction(): void { /* Physical table options have no query scope. */ }
  db2CompressClause(): void { /* Physical table options have no query scope. */ }
  db2DataCaptureClause(): void { /* Capture modes have no query scope. */ }
  db2OnCommitClause(): void { /* Temporary-table lifecycle has no query scope. */ }
  db2NotLoggedInitiallyClause(): void { /* Logging mode has no query scope. */ }
  db2DataInitiallyDeferredClause(): void { /* MQT refresh policy has no query scope. */ }
  db2DistributeClause(): void { /* Distribution keys are physical metadata. */ }
  db2CreateAliasStatement(): void { /* Alias targets need no query scope. */ }
  db2CreateSynonymStatement(): void { /* Synonym targets need no query scope. */ }
  db2CreateNicknameStatement(): void { /* Nickname targets need no query scope. */ }
  db2DeclareGlobalTempTable(): void { /* Temporary-table declaration has no query scope. */ }
  db2ExecuteImmediateStatement(): void { /* Dynamic SQL text is a literal. */ }
  db2CursorStatement(): void { /* Cursor control has no query scope. */ }
  db2SetRegister(): void { /* The special-register name is a keyword, not a column. */ }
  db2ProcedureUnit(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.db2ProcedureUnit(this, ctx);
  }
  db2ProgramToken(): void { /* Body token soup carries no query scope. */ }
  db2ProgramKeyword(): void { /* Body token soup carries no query scope. */ }
  db2IsolationClause(): void { /* Isolation level is a physical hint. */ }
  db2OptimizeForClause(): void { /* Optimizer hint has no query scope. */ }
  db2ForClause(): void { /* Read-only / update hint has no query scope. */ }
  db2ValuesQuery(ctx: Record<string, CstNode[]>): void {
    for (const node of ctx.expression ?? []) this.visit(node);
  }
  db2TableResultClause(ctx: Record<string, CstNode[]>): void {
    for (const node of ctx.insertStatement ?? []) this.visit(node);
    for (const node of ctx.updateStatement ?? []) this.visit(node);
    for (const node of ctx.deleteStatement ?? []) this.visit(node);
    for (const node of ctx.selectStatement ?? []) this.visit(node);
  }
  postgresqlTableOption(): void { /* Physical table options do not introduce query scope. */ }

  createDatabaseStatement(ctx: Record<string, CstNode[]>): void {
    commandVisitor.visitCommandTail(this, ctx);
  }

  createGroupStatement(ctx: Record<string, CstNode[]>): void {
    commandVisitor.visitCommandTail(this, ctx);
  }

  createExternalTableStatement(ctx: Record<string, CstNode[]>): void {
    ddlVisitor.createExternalTableStatement(this, ctx);
  }

  externalTableUsingClause(ctx: Record<string, CstNode[]>): void {
    externalTableVisitor.externalTableUsingClause(this, ctx);
  }

  externalTableOptionList(ctx: Record<string, CstNode[]>): void {
    externalTableVisitor.externalTableOptionList(this, ctx);
  }

  externalTableOption(ctx: Record<string, CstNode[]>): void {
    externalTableVisitor.externalTableOption(this, ctx);
  }

  externalTableOptionValue(
    ctx: Record<string, CstNode[] | IToken[]>,
  ): ExternalOptionValueInfo {
    return externalTableVisitor.externalTableOptionValue(this, ctx);
  }

  externalTableNumericValue(
    ctx: Record<string, IToken[]>,
  ): ExternalOptionValueInfo {
    return externalTableVisitor.externalTableNumericValue(this, ctx);
  }

  externalTableParenthesizedValue(
    ctx: Record<string, CstNode[] | IToken[]>,
  ): ExternalOptionValueInfo {
    return externalTableVisitor.externalTableParenthesizedValue(this, ctx);
  }

  externalTableParenthesizedElement(
    ctx: Record<string, CstNode[] | IToken[]>,
  ): ExternalOptionValueInfo {
    return externalTableVisitor.externalTableParenthesizedElement(this, ctx);
  }

  createProcedureStatement(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.createProcedureStatement(this, ctx);
  }

  oracleProgramUnit(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleProgramUnit(this, ctx);
  }

  oracleModelClause(ctx: Record<string, CstNode[] | IToken[]>): void {
    modelVisitor.oracleModelClause(this, ctx);
  }

  oracleModelColumns(ctx: Record<string, CstNode[] | IToken[]>): void {
    this.visitPostgresqlChildren(ctx as Record<string, CstNode[]>);
  }

  oracleModelPredicate(ctx: Record<string, CstNode[] | IToken[]>): void {
    this.visitPostgresqlChildren(ctx as Record<string, CstNode[]>);
  }


  oracleModelCellRef(ctx: Record<string, CstNode[] | IToken[]>): void {
    this.visitPostgresqlChildren(ctx as Record<string, CstNode[]>);
  }

  oracleModelRule(ctx: Record<string, CstNode[] | IToken[]>): void {
    this.visitPostgresqlChildren(ctx as Record<string, CstNode[]>);
  }

  oracleModelExpression(ctx: Record<string, CstNode[] | IToken[]>): void {
    this.visitPostgresqlChildren(ctx as Record<string, CstNode[]>);
  }

  oracleModelOperand(ctx: Record<string, CstNode[] | IToken[]>): void {
    this.visitPostgresqlChildren(ctx as Record<string, CstNode[]>);
  }

  oracleModelFunctionCall(ctx: Record<string, CstNode[] | IToken[]>): void {
    this.visitPostgresqlChildren(ctx as Record<string, CstNode[]>);
  }

  oracleModelOrderBy(ctx: Record<string, CstNode[] | IToken[]>): void {
    this.visitPostgresqlChildren(ctx as Record<string, CstNode[]>);
  }

  oracleAnonymousBlock(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleAnonymousBlock(this, ctx);
  }

  oraclePackageUnit(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oraclePackageUnit(this, ctx);
  }

  oraclePackageMember(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oraclePackageMember(this, ctx);
  }

  oraclePackageRoutine(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oraclePackageRoutine(this, ctx);
  }

  oracleTriggerUnit(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleTriggerUnit(this, ctx);
  }

  oracleTriggerHeader(): void {
    procedureVisitor.oracleTriggerHeader();
  }

  oracleVariableDeclarations(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleVariableDeclarations(this, ctx);
  }

  oracleVariableDeclaration(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleVariableDeclaration(this, ctx);
  }

  oracleDeclaration(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleDeclaration(this, ctx);
  }

  oracleTypeDeclaration(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleTypeDeclaration(this, ctx);
  }

  oracleCursorDeclaration(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleCursorDeclaration(this, ctx);
  }

  oracleSubtypeDeclaration(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleSubtypeDeclaration(this, ctx);
  }

  oracleTypeReference(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleTypeReference(this, ctx);
  }

  oracleRecordField(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleRecordField(this, ctx);
  }

  oraclePragmaDeclaration(): void {
    // PRAGMA declarations carry no scope symbols.
    return;
  }

  oracleCursorStatement(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleCursorStatement(this, ctx);
  }

  oracleLabelDefinition(): void {
    // Labels carry no scope symbols.
    return;
  }

  oracleExitStatement(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleExitStatement(this, ctx);
  }

  oracleContinueStatement(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleContinueStatement(this, ctx);
  }

  oracleRaiseStatement(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleRaiseStatement(this, ctx);
  }

  oracleCaseStatement(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleCaseStatement(this, ctx);
  }

  oracleCallStatement(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleCallStatement(this, ctx);
  }

  oracleSavepointStatement(): void {
    // Savepoint names carry no scope symbols.
    return;
  }

  oracleRollbackToStatement(): void {
    // Savepoint names carry no scope symbols.
    return;
  }

  oracleBulkCollectStatement(): void {
    // Bulk-collect targets are not scope-validated beyond the token stream.
    return;
  }

  oracleBlockBody(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleBlockBody(this, ctx);
  }

  oracleBlockStatement(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleBlockStatement(this, ctx);
  }

  oracleTokenStatement(): void {
    // Unsupported PL/SQL statements remain syntax-checked token sequences.
  }

  oracleProgramToken(): void {
    // Token-soup leaves carry no validation semantics.
    return;
  }

  oracleConditionalBody(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleConditionalBody(this, ctx);
  }

  oracleIfStatement(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleIfStatement(this, ctx);
  }

  oracleElsifClause(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleElsifClause(this, ctx);
  }

  oracleLoopStatement(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleLoopStatement(this, ctx);
  }

  oracleWhileStatement(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleWhileStatement(this, ctx);
  }

  oracleForStatement(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleForStatement(this, ctx);
  }

  oracleForHeader(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleForHeader(this, ctx);
  }

  oracleExceptionBlock(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleExceptionBlock(this, ctx);
  }

  oracleWhenClause(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleWhenClause(this, ctx);
  }

  oracleExceptionBody(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleExceptionBody(this, ctx);
  }

  oracleNullStatement(): void {
    // NULL is a valid no-op PL/SQL statement.
  }

  procedureArguments(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.procedureArguments(this, ctx);
  }

  procedureArgument(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.procedureArgument(this, ctx);
  }

  oracleProcedureArgumentWithMode(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleProcedureArgumentWithMode(this, ctx);
  }

  oracleProcedureArgumentWithoutMode(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleProcedureArgumentWithoutMode(this, ctx);
  }

  oracleParameterDefault(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.oracleParameterDefault(this, ctx);
  }

  procedureArgumentMode(): void {
    procedureVisitor.procedureArgumentMode();
  }

  procedureReturnType(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.procedureReturnType(this, ctx);
  }

  procedureSignatureSpec(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.procedureSignatureSpec(this, ctx);
  }

  executeAsClause(): void {
    procedureVisitor.executeAsClause();
  }

  procedureBody(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.procedureBody(this, ctx);
  }

  beginProcBody(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.beginProcBody(this, ctx);
  }

  procedureBlock(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.procedureBlock(this, ctx);
  }

  autocommitClause(): void {
    procedureVisitor.autocommitClause();
  }

  procedureDeclareSection(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.procedureDeclareSection(this, ctx);
  }

  variableDeclarations(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.variableDeclarations(this, ctx);
  }

  variableDeclaration(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.variableDeclaration(this, ctx);
  }

  procedureTypeAnchorKind(): void {
    // Syntax-only construct (%TYPE / %ROWTYPE anchor).
  }

  procedureStatements(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.procedureStatements(this, ctx);
  }

  procedureStatement(ctx: Record<string, CstNode[]>): void {
    procedureVisitor.procedureStatement(this, ctx);
  }

  arrayAssignmentStatement(ctx: Record<string, CstNode[]>): void {
    procedureControlVisitor.arrayAssignmentStatement(this, ctx);
  }

  assignmentStatement(ctx: Record<string, CstNode[]>): void {
    procedureControlVisitor.assignmentStatement(this, ctx);
  }

  returnStatement(ctx: Record<string, CstNode[]>): void {
    procedureControlVisitor.returnStatement(this, ctx);
  }

  ifStatement(ctx: Record<string, CstNode[]>): void {
    procedureControlVisitor.ifStatement(this, ctx);
  }

  elsifClause(ctx: Record<string, CstNode[]>): void {
    procedureControlVisitor.elsifClause(this, ctx);
  }

  procedureLabel(_ctx: Record<string, CstNode[]>): void {
    procedureVisitor.procedureLabel(_ctx);
  }

  loopStatement(ctx: Record<string, CstNode[]>): void {
    procedureControlVisitor.loopStatement(this, ctx);
  }

  whileStatement(ctx: Record<string, CstNode[]>): void {
    procedureControlVisitor.whileStatement(this, ctx);
  }

  forStatement(ctx: Record<string, CstNode[]>): void {
    procedureControlVisitor.forStatement(this, ctx);
  }

  exitStatement(ctx: Record<string, CstNode[]>): void {
    procedureControlVisitor.exitStatement(this, ctx);
  }

  raiseStatement(ctx: Record<string, CstNode[]>): void {
    procedureControlVisitor.raiseStatement(this, ctx);
  }

  rollbackStatement(): void {
    // No validation needed
  }

  commitStatement(): void {
    // No validation needed
  }

  callStatement(ctx: Record<string, CstNode[]>): void {
    dmlVisitor.callStatement(this, ctx);
  }

  executeImmediateStatement(ctx: Record<string, CstNode[]>): void {
    procedureControlVisitor.executeImmediateStatement(this, ctx);
  }

  performStatement(ctx: Record<string, CstNode[]>): void {
    procedureControlVisitor.performStatement(this, ctx);
  }

  arrayMethodStatement(ctx: Record<string, CstNode[]>): void {
    procedureControlVisitor.arrayMethodStatement(this, ctx);
  }

  exceptionBlock(ctx: Record<string, CstNode[]>): void {
    procedureControlVisitor.exceptionBlock(this, ctx);
  }

  whenClause(ctx: Record<string, CstNode[]>): void {
    procedureControlVisitor.whenClause(this, ctx);
  }

  createViewStatement(ctx: Record<string, CstNode[]>): void {
    commandVisitor.createViewStatement(this, ctx);
  }

  commentStatement(ctx: Record<string, CstNode[]>): void {
    commandVisitor.commentStatement(this, ctx);
  }

  alterTableStatement(ctx: Record<string, CstNode[]>): void {
    ddlVisitor.alterTableStatement(this, ctx);
  }

  alterTableAction(ctx: Record<string, CstNode[]>): void {
    ddlVisitor.alterTableAction(this, ctx);
  }

  alterTableAddColumnAction(ctx: Record<string, CstNode[]>): void {
    ddlVisitor.alterTableAddColumnAction(this, ctx);
  }

  alterTableAddConstraintAction(ctx: Record<string, CstNode[]>): void {
    ddlVisitor.alterTableAddConstraintAction(this, ctx);
  }

  alterTableAlterColumnAction(ctx: Record<string, CstNode[]>): void {
    ddlVisitor.alterTableAlterColumnAction(this, ctx);
  }

  alterTableDropColumnAction(ctx: Record<string, CstNode[]>): void {
    ddlVisitor.alterTableDropColumnAction(this, ctx);
  }

  alterTableDropConstraintAction(): void {
    ddlVisitor.alterTableDropConstraintAction();
  }

  alterTableModifyColumnAction(ctx: Record<string, CstNode[]>): void {
    ddlVisitor.alterTableModifyColumnAction(this, ctx);
  }

  alterTableOwnerAction(ctx: Record<string, CstNode[]>): void {
    ddlVisitor.alterTableOwnerAction(this, ctx);
  }

  alterTableRenameColumnAction(ctx: Record<string, CstNode[]>): void {
    ddlVisitor.alterTableRenameColumnAction(this, ctx);
  }

  alterTableRenameTableAction(ctx: Record<string, CstNode[]>): void {
    ddlVisitor.alterTableRenameTableAction(this, ctx);
  }

  alterTableSetPrivilegesAction(ctx: Record<string, CstNode[]>): void {
    ddlVisitor.alterTableSetPrivilegesAction(this, ctx);
  }

  alterTableCascadeRestrictClause(): void {
    ddlVisitor.alterTableCascadeRestrictClause();
  }

  alterObjectStatement(ctx: Record<string, CstNode[]>): void {
    commandVisitor.visitCommandTail(this, ctx);
  }

  private _dropTargetIsTableLike = false;

  dropStatement(ctx: Record<string, CstNode[]>): void {
    ddlVisitor.dropStatement(this, ctx);
  }

  dropTargetList(ctx: Record<string, CstNode[]>): void {
    ddlVisitor.dropTargetList(this, ctx);
  }

  dropTarget(ctx: Record<string, CstNode[]>): void {
    ddlVisitor.dropTarget(this, ctx);
  }

  truncateStatement(ctx: Record<string, CstNode[]>): void {
    commandVisitor.truncateStatement(this, ctx);
  }

  explainStatement(ctx: Record<string, CstNode[]>): void {
    commandVisitor.explainStatement(this, ctx);
  }

  commandTail(ctx: Record<string, CstNode[]>): void {
    commandVisitor.commandTail(this, ctx);
  }

  commandTailToken(): void {
    // No validation needed
  }

  constraintDefinition(ctx: Record<string, CstNode[]>): void {
    commandVisitor.constraintDefinition(this, ctx);
  }

  primaryKeyConstraint(): void {
    // No validation needed
  }

  uniqueConstraint(): void {
    // No validation needed
  }

  foreignKeyConstraint(): void {
    // No validation needed
  }

  checkConstraint(ctx: Record<string, CstNode[]>): void {
    commandVisitor.checkConstraint(this, ctx);
  }

  columnList(): void {
    // No validation needed
  }

  groomStatement(ctx: Record<string, CstNode[]>): void {
    commandVisitor.groomStatement(this, ctx);
  }

  generateStatisticsStatement(ctx: Record<string, CstNode[]>): void {
    commandVisitor.generateStatisticsStatement(this, ctx);
  }

  groomModeClause(): void {
    // No validation needed
  }

  groomReclaimClause(): void {
    // No validation needed
  }

  generateStatisticsColumnsClause(): void {
    // No validation needed
  }

  grantStatement(): void {
    // Uses commandTail; the object-class rule lives in netezzaSyntaxRestrictions.
  }

  revokeStatement(): void {
    // Uses commandTail; the object-class rule lives in netezzaSyntaxRestrictions.
  }

  createUserStatement(): void {
    // Uses commandTail — no deep validation
  }

  createSynonymStatement(): void {
    // Uses commandTail — no deep validation
  }

  distributeClause(): void {
    // No validation needed at this level
  }

  organizeClause(): void {
    // No validation needed at this level
  }

  tableTypeClause(): void {
    // No validation needed
  }

  columnDefinitionList(ctx: Record<string, CstNode[]>): ColumnInfo[] {
    return commandVisitor.columnDefinitionList(this, ctx);
  }

  columnOrConstraintDefinition(ctx: Record<string, CstNode[]>): ColumnInfo | void {
    return commandVisitor.columnOrConstraintDefinition(this, ctx);
  }

  tableConstraintDefinition(ctx: Record<string, CstNode[]>): void {
    commandVisitor.tableConstraintDefinition(this, ctx);
  }

  columnDefinition(ctx: Record<string, CstNode[]>): ColumnInfo {
    return commandVisitor.columnDefinition(this, ctx);
  }

  columnName(ctx: Record<string, CstNode[]>): string {
    return commandVisitor.columnName(this, ctx);
  }

  typeName(ctx: Record<string, CstNode[] | IToken[]>): {
    name: string;
    params: string[];
  } {
    return commandVisitor.typeName(this, ctx);
  }

  typeNameWord(ctx: Record<string, IToken[]>): string {
    return commandVisitor.typeNameWord(this, ctx);
  }

  typeArgument(ctx: Record<string, IToken[]>): string {
    return commandVisitor.typeArgument(this, ctx);
  }

  withAnyStatement(ctx: Record<string, CstNode[]>): ColumnInfo[] {
    return queryScopeVisitor.withAnyStatement(this, ctx);
  }

  withStatement(ctx: Record<string, CstNode[]>): ColumnInfo[] {
    return queryScopeVisitor.withStatement(this, ctx);
  }

  cteDefinition(ctx: Record<string, CstNode[]>): void {
    queryScopeVisitor.cteDefinition(this, ctx);
  }

  cteColumnList(ctx: Record<string, CstNode[]>): string[] {
    return queryScopeVisitor.cteColumnList(this, ctx);
  }

  viewColumnAliasList(ctx: Record<string, CstNode[]>): string[] {
    return queryScopeVisitor.viewColumnAliasList(this, ctx);
  }


  /** Visit PostgreSQL nodes through the same column/scope checks as shared SQL. */
  postgresqlPostfixExpression(ctx: Record<string, CstNode[]>): void { this.visitPostgresqlChildren(ctx); }
  postgresqlJsonExpression(ctx: Record<string, CstNode[]>): void { this.visitPostgresqlChildren(ctx); }
  arrayExpression(ctx: Record<string, CstNode[]>): void { this.visitPostgresqlChildren(ctx); }
  postgresqlReturning(ctx: Record<string, CstNode[]>): void {
    const scope = this.getScopeBuilder();
    const target = scope.getCurrentScopeTables()[0];
    const aliases = target ? (ctx.identifier ?? []).map(node => ({ ...target, alias: this.visitAs<string>(node) })) : [];
    aliases.forEach(alias => scope.addTable(alias));
    try { this.visitPostgresqlChildren(ctx); }
    finally { aliases.forEach(alias => scope.removeTable(alias)); }
  }
  postgresqlUsingClause(ctx: Record<string, CstNode[]>): void { this.visitPostgresqlChildren(ctx); }
  postgresqlWindowClause(ctx: Record<string, CstNode[]>): void { this.visitPostgresqlChildren(ctx); }
  postgresqlWindowSpec(ctx: Record<string, CstNode[]>): void { this.visitPostgresqlChildren(ctx); }
  postgresqlValuesQuery(ctx: Record<string, CstNode[]>): ColumnInfo[] { this.visitPostgresqlChildren(ctx); return []; }
  postgresqlAlterAction(ctx: Record<string, CstNode[]>): void { if (ctx.typeName) this.visit(ctx.typeName[0]); }
  postgresqlCreateRoutine(): void { /* Procedural bodies remain opaque. */ }
  postgresqlDoStatement(): void { /* Procedural bodies remain opaque. */ }
  postgresqlAtomicBody(): void { /* Routine-local scope is not the outer script scope. */ }
  postgresqlRoutineArgument(): void { /* Signature names are not query columns. */ }
  postgresqlRoutineType(): void { /* Types carry no query scope. */ }
  postgresqlRoutineTypeWord(): void { /* Types carry no query scope. */ }
  postgresqlRoutineTableColumn(): void { /* Signature names are not query columns. */ }
  postgresqlRoutineOption(): void { /* Routine attributes carry no query scope. */ }
  postgresqlRoutineAttribute(): void { /* Routine attributes carry no query scope. */ }
  postgresqlRoutineSecurityOption(): void { /* Routine attributes carry no query scope. */ }
  postgresqlRoutineSet(): void { /* SET values are configuration strings. */ }
  postgresqlRoutineBody(): void { /* Procedural bodies remain opaque. */ }
  postgresqlRoutineSetValue(): void { /* SET values are configuration strings. */ }
  postgresqlReloptionValue(): void { /* Storage option values carry no scope. */ }
  postgresqlCreateType(ctx: Record<string, CstNode[]>): void { if (ctx.typeName) this.visit(ctx.typeName[0]); }
  postgresqlCreateIndex(): void { /* Index expressions are resolved against their target, not outer query scope. */ }
  postgresqlJsonTable(ctx: Record<string, CstNode[]>): ColumnInfo[] {
    for (const node of ctx.expression ?? []) this.visit(node);
    return (ctx.postgresqlJsonTableColumn ?? [])
      .flatMap(node => this.visitAs<ColumnInfo[]>(node) ?? []);
  }
  postgresqlJsonTableColumn(ctx: Record<string, CstNode[]>): ColumnInfo[] {
    const nested = ctx.postgresqlJsonTableNested?.[0];
    if (nested) return this.visitAs<ColumnInfo[]>(nested) ?? [];
    const regular = ctx.postgresqlJsonTableRegularColumn?.[0];
    return regular ? this.visitAs<ColumnInfo[]>(regular) ?? [] : [];
  }
  postgresqlJsonTableRegularColumn(ctx: Record<string, CstNode[]>): ColumnInfo[] {
    const name = ctx.identifier?.[0];
    if (!name) return [];
    return [{
      name: this.visitAs<string>(name),
      dataType: ctx.postgresqlRoutineType?.[0] ? this.getCstText(ctx.postgresqlRoutineType[0]) : undefined,
    }];
  }
  postgresqlJsonTableNested(ctx: Record<string, CstNode[]>): ColumnInfo[] {
    return (ctx.postgresqlJsonTableColumn ?? [])
      .flatMap(node => this.visitAs<ColumnInfo[]>(node) ?? []);
  }
  postgresqlJsonTableWrapper(): void { /* Formatting option. */ }
  postgresqlJsonTableQuotes(): void { /* Formatting option. */ }
  postgresqlJsonTableOnClause(): void { /* Error-handling option. */ }
  postgresqlMergeWhen(ctx: Record<string, CstNode[]>): void { this.visitPostgresqlChildren(ctx); }
  postgresqlTransaction(): void { /* Session control has no column scope. */ }
  postgresqlOnConflict(ctx: Record<string, CstNode[]>): void {
    const scope = this.getScopeBuilder();
    const target = scope.getCurrentScopeTables()[0];
    const excluded = target ? { ...target, alias: 'excluded' } : undefined;
    if (excluded) scope.addTable(excluded);
    try { this.visitPostgresqlChildren(ctx); }
    finally { if (excluded) scope.removeTable(excluded); }
  }
  private visitPostgresqlChildren(ctx: Record<string, CstNode[]>): void {
    for (const key in ctx) for (const child of ctx[key]) {
      if (this.isCstNode(child)) this.visit(child);
    }
  }

  insertStatement(ctx: Record<string, CstNode[]>): void {
    dmlVisitor.insertStatement(this, ctx);
  }

  insertWithClause(ctx: Record<string, CstNode[]>): void {
    dmlVisitor.insertWithClause(this, ctx);
  }

  insertCteDefinition(ctx: Record<string, CstNode[]>): void {
    dmlVisitor.insertCteDefinition(this, ctx);
  }

  valuesClause(ctx: Record<string, CstNode[]>): void {
    dmlVisitor.valuesClause(this, ctx);
  }

  updateStatement(ctx: Record<string, CstNode[]>): void {
    dmlVisitor.updateStatement(this, ctx);
  }

  updateSetItem(ctx: Record<string, CstNode[]>): void {
    dmlVisitor.updateSetItem(this, ctx);
  }

  deleteStatement(ctx: Record<string, CstNode[]>): void {
    dmlVisitor.deleteStatement(this, ctx);
  }

  tempClause(): void {
    // No validation needed
  }

  selectModifier(): void {
    // No validation needed
  }

  getCstText(node: CstNode): string {
    const tokens: string[] = [];
    const walk = (current: CstNode | IToken): void => {
      if ("tokenType" in current && current.tokenType) {
        tokens.push(current.image ?? "");
        return;
      }
      const cst = current as CstNode;
      const cstChildren = cst.children ?? {};
      for (const key in cstChildren) {
        for (const child of cstChildren[key]) {
          if (typeof child === "object" && child !== null && "name" in child) {
            walk(child as CstNode);
          } else if (
            typeof child === "object" &&
            child !== null &&
            "tokenType" in child
          ) {
            walk(child as IToken);
          }
        }
      }
    };
    walk(node);
    return tokens.join(" ");
  }

  getErrors(): ValidationError[] {
    return this.errors;
  }

  getScope(): Scope {
    return this.scopeBuilder.getCurrentScope();
  }
}
