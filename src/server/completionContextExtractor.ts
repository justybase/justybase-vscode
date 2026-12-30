import { SqlLexer } from "../sqlParser";
import { resolveSqlParsingRuntime } from "../sqlParser/parsingRuntime";
import { TextDocument } from "vscode-languageserver-textdocument";
import type { DatabaseKind } from "../contracts/database";
import { SqlParser } from "../sql/sqlParser";
import { stripComments } from "../providers/parsers/commentStripper";
import { simpleHash } from "../providers/parsers/hashUtils";
import type { DocumentParseSession } from "../sqlParser/documentParseSession";
import { parseSemanticScopeWithParser } from "../providers/parsers/parserSqlContext";
import { toDocumentParseRequest } from "./documentParseRequest";
import { parseVariables } from "../providers/parsers/variableParser";
import { endsInsideUnclosedParen } from "../core/parenAwareText";
import { parseAlterTableContext } from "./completionAlterTableContext";
import { normalizeDialectQuotedIdentifiers, parseTablePathFragment, stripQuotes } from "./completionDialectAdapter";
import { shouldTreatSingleDotPathAsSchema, supportsDoubleDotPath } from "./completionPathUtils";
import {
  extractQualifierPathBeforeMultiply,
  isIdentifierToken,
} from "./completionCstUtils";
import {
  isPersistentDocumentDefinition,
  isProcedureLocalDefinition,
  mergeLocalDefinitions,
} from "./completionLocalDefinitionUtils";
import type {
  FromJoinContext,
  ParsedContext,
  StatementBoundary,
  TableTargetPathContext,
} from "./completionTypes";
import type { Position } from "vscode-languageserver/node";

/**
 * Extracts parser-derived completion context and statement-local cursor state.
 */
export class CompletionContextExtractor {
  private readonly parsedCache = new Map<string, ParsedContext>();
  /** Statement boundaries per document version + content hash. */
  private readonly statementCache = new Map<string, StatementBoundary[]>();
  private readonly MAX_CACHE_SIZE = 50;
  private readonly MAX_STATEMENT_CACHE_SIZE = 100;
  private readonly PARSER_PLACEHOLDER = "__JB_COMPLETION__";

  constructor(private readonly parseSession?: DocumentParseSession) {}

  public getParsedContext(
    document: TextDocument,
    databaseKind?: DatabaseKind,
    cursorOffset?: number,
  ): ParsedContext {
    const text = document.getText();
    const normalizedText = normalizeDialectQuotedIdentifiers(text, databaseKind);
    const normalizedCursorOffset =
      cursorOffset === undefined
        ? undefined
        : Math.max(0, Math.min(cursorOffset, normalizedText.length));

    const statementBoundary =
      normalizedCursorOffset !== undefined
        ? this.getStatementAtPosition(
            normalizedText,
            normalizedCursorOffset,
            document.uri,
            document.version,
            databaseKind,
          )
        : null;

    const persistentScopeText = (() => {
      if (normalizedCursorOffset === undefined) {
        return stripComments(normalizedText);
      }
      const boundary = statementBoundary?.start ?? normalizedText.length;
      return stripComments(normalizedText.substring(0, boundary));
    })();

    const cursorAwareNetezzaScope =
      databaseKind === "netezza" && normalizedCursorOffset !== undefined;
    const cacheScopeText = cursorAwareNetezzaScope
      ? normalizedText
      : persistentScopeText;
    const cursorCacheKey =
      databaseKind === "oracle" || databaseKind === "netezza"
        ? normalizedCursorOffset ?? "full"
        : "shared";
    const contentHash = simpleHash(
      `${databaseKind ?? "default"}:${cacheScopeText}:${statementBoundary?.start ?? "full"}:${cursorCacheKey}`,
    );

    const cleanText = stripComments(normalizedText);
    const parsedVariables = (() => {
      try {
        return parseVariables(cleanText);
      } catch {
        return [];
      }
    })();

    const cached = this.parsedCache.get(contentHash);
    if (cached) {
      return {
        ...cached,
        cleanText,
        variables: parsedVariables,
      };
    }

    const allLocalDefs = (() => {
      try {
        const scopeText = (() => {
          if (databaseKind === "oracle") {
            return cleanText;
          }
          if (databaseKind === "netezza" && normalizedCursorOffset !== undefined) {
            // Mid-edit procedure bodies (e.g. `V := `) do not parse. Replace the
            // cursor with a placeholder so DECLARE variables remain discoverable.
            return this.insertCompletionPlaceholder(
              normalizedText,
              normalizedCursorOffset,
            );
          }
          return persistentScopeText;
        })();
        const definitions = this.getSemanticScope(
          document,
          scopeText,
          undefined,
          databaseKind,
        ).localDefinitions;
        if (
          databaseKind === "netezza" &&
          normalizedCursorOffset !== undefined &&
          !definitions.some((def) => isProcedureLocalDefinition(def)) &&
          /\bBEGIN_PROC\b/i.test(normalizedText)
        ) {
          // A word typed where a procedure statement starts (`BEGIN V_|`) is
          // not a statement on its own; parse it as an assignment instead.
          const assignmentText = this.insertCompletionPlaceholder(
            normalizedText,
            normalizedCursorOffset,
            " := NULL;",
          );
          const retried = this.getSemanticScope(document, assignmentText, undefined, databaseKind).localDefinitions;
          if (retried.some((def) => isProcedureLocalDefinition(def))) {
            return retried;
          }
          // An unfinished line (`IF |`) breaks any placeholder; drop the line
          // so the DECLARE section still parses.
          const lineStart = normalizedText.lastIndexOf("\n", Math.max(0, normalizedCursorOffset - 1)) + 1;
          const lineEndIndex = normalizedText.indexOf("\n", normalizedCursorOffset);
          const lineEnd = lineEndIndex < 0 ? normalizedText.length : lineEndIndex;
          const withoutLine = `${normalizedText.slice(0, lineStart)}${" ".repeat(lineEnd - lineStart)}${normalizedText.slice(lineEnd)}`;
          const withoutLineDefinitions = this.getSemanticScope(document, withoutLine, undefined, databaseKind).localDefinitions;
          if (withoutLineDefinitions.some((def) => isProcedureLocalDefinition(def))) {
            return withoutLineDefinitions;
          }
        }
        return definitions;
      } catch {
        return [];
      }
    })();
    const scopedLocalDefs = allLocalDefs.filter((def) => {
      if (databaseKind !== "netezza" || !isProcedureLocalDefinition(def)) {
        return true;
      }
      return (
        normalizedCursorOffset !== undefined &&
        def.scopeStart !== undefined &&
        def.scopeEnd !== undefined &&
        normalizedCursorOffset >= def.scopeStart &&
        normalizedCursorOffset <= def.scopeEnd
      );
    });
    const localDefs = (() => {
      const persistentDefinitions = scopedLocalDefs.filter(
        (def) =>
          isPersistentDocumentDefinition(def) ||
          isProcedureLocalDefinition(def),
      );
      if (databaseKind !== "oracle" || normalizedCursorOffset === undefined) {
        return persistentDefinitions;
      }

      try {
        const visibleDefinitions = this.getSemanticScope(
          document,
          cleanText,
          normalizedCursorOffset,
          databaseKind,
        ).visibleLocalDefinitions;
        return mergeLocalDefinitions(persistentDefinitions, visibleDefinitions);
      } catch {
        return persistentDefinitions;
      }
    })();

    const parsed: ParsedContext = {
      contentHash,
      cleanText,
      allLocalDefs: scopedLocalDefs,
      localDefs,
      variables: parsedVariables,
    };

    if (this.parsedCache.size >= this.MAX_CACHE_SIZE) {
      const firstKey = this.parsedCache.keys().next().value;
      if (firstKey !== undefined) {
        this.parsedCache.delete(firstKey);
      }
    }

    this.parsedCache.set(contentHash, parsed);
    return parsed;
  }

  public getVisibleLocalDefinitionsForFromJoin(
    localDefs: import("../providers/types").LocalDefinition[],
    statementSql: string,
    statementOffset: number,
    databaseKind?: DatabaseKind,
    documentUri?: string,
    documentVersion?: number,
  ): import("../providers/types").LocalDefinition[] {
    if (!statementSql) {
      return localDefs;
    }

    try {
      const parserFriendly = this.prepareParserFriendlySql(
        statementSql,
        statementOffset,
        databaseKind,
      );
      const visibleDefsInPrefix = this.getSemanticScopeFromParts(
        documentUri,
        documentVersion,
        parserFriendly.sql,
        parserFriendly.cursorOffset,
        databaseKind,
      ).visibleLocalDefinitions;
      return mergeLocalDefinitions(localDefs, visibleDefsInPrefix);
    } catch {
      return localDefs;
    }
  }

  private getSemanticScope(
    document: TextDocument,
    sql: string,
    cursorOffset?: number,
    databaseKind?: DatabaseKind,
  ) {
    if (this.parseSession) {
      return this.parseSession.getSemanticScope({
        ...toDocumentParseRequest(document, sql, databaseKind),
        cursorOffset,
      });
    }
    return parseSemanticScopeWithParser(sql, cursorOffset, databaseKind);
  }

  private getSemanticScopeFromParts(
    documentUri: string | undefined,
    documentVersion: number | undefined,
    sql: string,
    cursorOffset?: number,
    databaseKind?: DatabaseKind,
  ) {
    if (this.parseSession && documentUri !== undefined && documentVersion !== undefined) {
      return this.parseSession.getSemanticScope({
        documentUri,
        documentVersion,
        sql,
        cursorOffset,
        databaseKind,
      });
    }
    return parseSemanticScopeWithParser(sql, cursorOffset, databaseKind);
  }

  public getStatementAtPosition(
    text: string,
    offset: number,
    documentUri?: string,
    documentVersion?: number,
    databaseKind?: DatabaseKind,
  ): StatementBoundary | null {
    if (documentUri !== undefined && documentVersion !== undefined) {
      const cacheKey = `${documentUri}:${documentVersion}:${databaseKind}:${simpleHash(text)}`;
      let cached = this.statementCache.get(cacheKey);
      if (!cached) {
        cached = SqlParser.splitStatementsWithPositions(text, databaseKind).map(
          (statement) => ({
            sql: statement.sql,
            start: statement.startOffset,
            end: statement.endOffset,
          }),
        );

        if (this.statementCache.size >= this.MAX_STATEMENT_CACHE_SIZE) {
          const firstKey = this.statementCache.keys().next().value;
          if (firstKey !== undefined) {
            this.statementCache.delete(firstKey);
          }
        }

        this.statementCache.set(cacheKey, cached);
      }

      const inRange = cached.find(
        (statement) => offset >= statement.start && offset <= statement.end + 1,
      );
      if (inRange) {
        return inRange;
      }
    }

    const statement =
      documentUri !== undefined && documentVersion !== undefined
        ? SqlParser.getStatementAtPosition(text, offset, {
            documentId: documentUri,
            version: documentVersion,
          }, databaseKind)
        : SqlParser.getStatementAtPosition(text, offset, undefined, databaseKind);
    if (!statement) {
      return null;
    }

    return {
      sql: statement.sql,
      start: statement.start,
      end: statement.end,
    };
  }

  public parseFromJoinContext(
    statementPrefix: string,
    linePrefix: string,
    prevLine: string,
    databaseKind?: DatabaseKind,
  ): FromJoinContext | undefined {
    const normalizedStatementPrefix = normalizeDialectQuotedIdentifiers(
      statementPrefix,
      databaseKind,
    );
    const normalizedLinePrefix = normalizeDialectQuotedIdentifiers(
      linePrefix,
      databaseKind,
    );
    const normalizedPrevLine = normalizeDialectQuotedIdentifiers(
      prevLine,
      databaseKind,
    );

    const sameLineFragment =
      this.getSameLineFromJoinFragment(normalizedLinePrefix);
    const sameLineTrimmed = sameLineFragment ? sameLineFragment.trim() : "";
    const hasCompletedSameLineTarget =
      sameLineFragment !== undefined &&
      /\s$/.test(sameLineFragment) &&
      sameLineTrimmed.length > 0 &&
      !/,$/.test(sameLineTrimmed);
    const hasCompletedMultiLineTarget =
      /\s$/.test(normalizedLinePrefix) &&
      /(?:FROM|JOIN)\s*$/i.test(normalizedPrevLine) &&
      normalizedLinePrefix.trim().length > 0;
    if (hasCompletedSameLineTarget || hasCompletedMultiLineTarget) {
      return undefined;
    }

    if (
      !this.isFromJoinCursorContext(normalizedLinePrefix, normalizedPrevLine)
    ) {
      return undefined;
    }

    const lexResult = SqlLexer.tokenize(normalizedStatementPrefix);
    if (lexResult.errors.length > 0 || lexResult.tokens.length === 0) {
      return this.parseFromJoinContextFromLineFallback(
        normalizedLinePrefix,
        normalizedPrevLine,
        databaseKind,
      );
    }

    const tokens = lexResult.tokens;
    const boundaryTokens = new Set([
      "Where",
      "On",
      "Group",
      "Having",
      "Order",
      "Limit",
      "Union",
      "Intersect",
      "Except",
      "Semicolon",
    ]);

    let fromJoinIndex = -1;
    for (let i = tokens.length - 1; i >= 0; i--) {
      const tokenName = tokens[i].tokenType.name;
      if (tokenName === "From" || tokenName === "Join") {
        fromJoinIndex = i;
        break;
      }
      if (boundaryTokens.has(tokenName)) {
        return undefined;
      }
    }

    if (fromJoinIndex === -1) {
      return this.parseFromJoinContextFromLineFallback(
        normalizedLinePrefix,
        normalizedPrevLine,
        databaseKind,
      );
    }

    const fromJoinToken = tokens[fromJoinIndex];
    const fragmentStart =
      (fromJoinToken.endOffset ?? fromJoinToken.startOffset ?? 0) + 1;
    const fragment = normalizedStatementPrefix.substring(fragmentStart);
    const parsedFragment = parseTablePathFragment(
      this.stripFromJoinListContinuation(fragment),
      databaseKind,
    );
    if (!parsedFragment) {
      return this.parseFromJoinContextFromLineFallback(
        normalizedLinePrefix,
        normalizedPrevLine,
        databaseKind,
      );
    }
    return parsedFragment;
  }

  public parseFromJoinContextFromLineFallback(
    linePrefix: string,
    prevLine: string,
    databaseKind?: DatabaseKind,
  ): FromJoinContext | undefined {
    const sameLineFragment = this.getSameLineFromJoinFragment(linePrefix);
    if (sameLineFragment !== undefined) {
      const parsed = parseTablePathFragment(
        this.stripFromJoinListContinuation(sameLineFragment.replace(/^\s+/, "")),
        databaseKind,
      );
      if (parsed) {
        return parsed;
      }
    }

    if (/(?:FROM|JOIN)\s*$/i.test(prevLine)) {
      const parsed = parseTablePathFragment(
        this.stripFromJoinListContinuation(linePrefix.replace(/^\s+/, "")),
        databaseKind,
      );
      if (parsed) {
        return parsed;
      }
    }

    return undefined;
  }

  public parseUpdateDropTruncateContext(
    statementPrefix: string,
    databaseKind?: DatabaseKind,
  ): TableTargetPathContext | undefined {
    const normalizedStatementPrefix = normalizeDialectQuotedIdentifiers(
      statementPrefix,
      databaseKind,
    );
    const lexResult = SqlLexer.tokenize(normalizedStatementPrefix);
    if (lexResult.tokens.length === 0) {
      return undefined;
    }

    const tokens = lexResult.tokens;
    for (let index = tokens.length - 1; index >= 0; index--) {
      const token = tokens[index];
      const tokenName = token.tokenType.name;

      if (
        tokenName === "Into" &&
        tokens[index - 1]?.tokenType.name === "Insert"
      ) {
        const fragmentStart = (token.endOffset ?? token.startOffset ?? 0) + 1;
        const parsed = parseTablePathFragment(
          normalizedStatementPrefix.substring(fragmentStart),
          databaseKind,
        );
        if (parsed) {
          return { path: parsed, targetType: "table" };
        }
        continue;
      }

      if (
        tokenName === "Call" ||
        tokenName === "Execute" ||
        tokenName === "Exec"
      ) {
        const fragmentStart = (token.endOffset ?? token.startOffset ?? 0) + 1;
        const parsed = parseTablePathFragment(
          normalizedStatementPrefix.substring(fragmentStart),
          databaseKind,
        );
        if (parsed) {
          return { path: parsed, targetType: "procedure" };
        }
        continue;
      }

      if (tokenName === "Update") {
        const hasSetAfter = tokens
          .slice(index + 1)
          .some((nextToken) => nextToken.tokenType.name === "Set");
        if (hasSetAfter) {
          continue;
        }

        const fragmentStart = (token.endOffset ?? token.startOffset ?? 0) + 1;
        const parsed = parseTablePathFragment(
          normalizedStatementPrefix.substring(fragmentStart),
          databaseKind,
        );
        if (parsed) {
          return { path: parsed, targetType: "table" };
        }
        continue;
      }

      if (tokenName === "For") {
        const synonymIndex = tokens
          .slice(0, index)
          .map((candidate) => candidate.tokenType.name)
          .lastIndexOf("Synonym");
        if (synonymIndex >= 0) {
          let actionIndex = synonymIndex - 1;
          if (
            tokens[actionIndex]?.tokenType.name === "Replace" &&
            tokens[actionIndex - 1]?.tokenType.name === "Or" &&
            tokens[actionIndex - 2]?.tokenType.name === "Create"
          ) {
            actionIndex -= 2;
          }

          const actionTokenName = tokens[actionIndex]?.tokenType.name;
          if (actionTokenName === "Create" || actionTokenName === "Alter") {
            const fragmentStart =
              (token.endOffset ?? token.startOffset ?? 0) + 1;
            const parsed = parseTablePathFragment(
              normalizedStatementPrefix.substring(fragmentStart),
              databaseKind,
            );
            if (parsed) {
              const synonymPath =
                parsed.kind === "db_dot" &&
                supportsDoubleDotPath(databaseKind) &&
                (databaseKind === "netezza" ||
                  !shouldTreatSingleDotPathAsSchema(databaseKind))
                  ? {
                      kind: "db_double_dot" as const,
                      dbName: parsed.dbName,
                      partial: parsed.partial,
                    }
                  : parsed;
              return { path: synonymPath, targetType: "table" };
            }
          }
        }
        continue;
      }

      let targetType: TableTargetPathContext["targetType"] | undefined;
      if (tokenName === "Table") {
        targetType = "table";
      } else if (tokenName === "View") {
        targetType = "view";
      } else if (tokenName === "Procedure") {
        targetType = "procedure";
      }

      if (targetType) {
        let actionIndex = index - 1;
        if (
          tokenName === "Table" &&
          (tokens[actionIndex]?.tokenType.name === "Temp" ||
            tokens[actionIndex]?.tokenType.name === "Temporary")
        ) {
          actionIndex -= 1;
        }

        if (
          tokens[actionIndex]?.tokenType.name === "Replace" &&
          tokens[actionIndex - 1]?.tokenType.name === "Or" &&
          tokens[actionIndex - 2]?.tokenType.name === "Create"
        ) {
          actionIndex -= 2;
        }

        const actionTokenName = tokens[actionIndex]?.tokenType.name;
        const supportsCreateAction =
          actionTokenName === "Create" &&
          (targetType === "table" || targetType === "view");
        const isValidAction =
          actionTokenName === "Drop" ||
          actionTokenName === "Alter" ||
          supportsCreateAction ||
          (tokenName === "Table" &&
            (actionTokenName === "Truncate" || actionTokenName === "Groom"));

        if (!isValidAction) {
          continue;
        }

        if (actionTokenName === "Alter" && tokenName === "Table") {
          const alterContext = parseAlterTableContext(
            normalizedStatementPrefix,
            normalizedStatementPrefix.length,
            databaseKind,
          );
          if (alterContext?.kind === "action") {
            continue;
          }
          if (alterContext?.kind === "table_target") {
            return { path: alterContext.path, targetType };
          }
        }

        const fragmentStart = (token.endOffset ?? token.startOffset ?? 0) + 1;
        const parsed = parseTablePathFragment(
          normalizedStatementPrefix.substring(fragmentStart),
          databaseKind,
        );
        if (parsed) {
          return { path: parsed, targetType };
        }
        continue;
      }

      if (
        tokenName === "Select" ||
        tokenName === "Insert" ||
        tokenName === "Delete" ||
        tokenName === "With" ||
        tokenName === "Semicolon"
      ) {
        break;
      }
    }

    return undefined;
  }

  public prepareParserFriendlySql(
    sql: string,
    cursorOffset: number,
    databaseKind?: DatabaseKind,
  ): { sql: string; cursorOffset: number } {
    let normalizedSql = normalizeDialectQuotedIdentifiers(sql, databaseKind);
    let normalizedCursorOffset = cursorOffset;

    const incompleteBracketMatch = /\.\s*\[[^\]\r\n,)]*$/.exec(
      normalizedSql.substring(0, normalizedCursorOffset),
    );
    if (incompleteBracketMatch && incompleteBracketMatch.index !== undefined) {
      const dotIndex = normalizedCursorOffset - incompleteBracketMatch[0].length;
      const replacement = `.${this.PARSER_PLACEHOLDER}`;
      normalizedSql =
        normalizedSql.substring(0, dotIndex) +
        replacement +
        normalizedSql.substring(normalizedCursorOffset);
      normalizedCursorOffset = dotIndex + replacement.length;
    }

    return {
      sql: this.createParserFriendlyText(normalizedSql, normalizedCursorOffset, databaseKind),
      cursorOffset: normalizedCursorOffset,
    };
  }

  public extractCurrentIdentifierPrefix(linePrefix: string): string {
    const match = linePrefix.match(/([A-Za-z_][A-Za-z0-9_$"]*)$/);
    return match ? stripQuotes(match[1]) : "";
  }

  public extractQualifierColumnContext(
    linePrefix: string,
    databaseKind?: DatabaseKind,
  ): { qualifier: string; columnPrefix: string } | undefined {
    if (databaseKind === 'postgresql') {
      const match = linePrefix.match(/("(?:[^"]|"")*"|[\p{L}_][\p{L}\p{N}_$]*)\.([\p{L}\p{N}_$]*|"(?:[^"]|"")*)$/u);
      return match ? { qualifier: match[1], columnPrefix: stripQuotes(match[2]) } : undefined;
    }
    const partialMatch = linePrefix.match(
      /(\[[^\]\r\n]+\]|"[^"\r\n]+"|[#A-Za-z_][A-Za-z0-9_$"]*)\.([A-Za-z_][A-Za-z0-9_$"]*)$/,
    );
    if (partialMatch) {
      return {
        qualifier: stripQuotes(partialMatch[1]),
        columnPrefix: stripQuotes(partialMatch[2]),
      };
    }

    const qualifier = this.extractQualifierBeforeDot(linePrefix);
    if (qualifier) {
      return { qualifier, columnPrefix: "" };
    }

    return undefined;
  }

  public extractQualifierBeforeDot(linePrefix: string): string | undefined {
    const dottedQualifierMatch = linePrefix.match(
      /(\[[^\]\r\n]+\]|"[^"\r\n]+"|[#A-Za-z0-9_$"]+)\.$/,
    );
    if (dottedQualifierMatch) {
      return stripQuotes(dottedQualifierMatch[1]);
    }

    const bracketQualifierMatch = linePrefix.match(
      /(\[[^\]\r\n]+\]|"[^"\r\n]+"|[#A-Za-z0-9_$"]+)\.\s*\[[^\]\r\n]*$/,
    );
    if (bracketQualifierMatch) {
      return stripQuotes(bracketQualifierMatch[1]);
    }

    if (!linePrefix.endsWith(".")) {
      return undefined;
    }

    let index = linePrefix.length - 2;
    while (index >= 0 && this.isIdentifierCharacter(linePrefix[index])) {
      index--;
    }

    const qualifier = linePrefix
      .substring(index + 1, linePrefix.length - 1)
      .trim();
    return qualifier || undefined;
  }

  public extractQualifierBeforeDotAndStar(
    linePrefix: string,
    databaseKind?: DatabaseKind,
  ): { qualifier: string; fullMatch: string } | undefined {
    const lexResult = resolveSqlParsingRuntime({ databaseKind }).SqlLexer.tokenize(
      linePrefix,
    );
    if (lexResult.errors.length > 0 || lexResult.tokens.length === 0) {
      return undefined;
    }

    const tokens = lexResult.tokens;
    const starIndex = tokens.length - 1;
    if (tokens[starIndex].tokenType.name !== "Multiply") {
      return undefined;
    }

    const dottedQualifier = extractQualifierPathBeforeMultiply(tokens, starIndex);
    if (dottedQualifier) {
      return {
        qualifier: dottedQualifier.qualifier,
        fullMatch: linePrefix.substring(Math.max(0, dottedQualifier.startOffset)),
      };
    }

    const identifierToken = tokens[starIndex - 1];
    if (!isIdentifierToken(identifierToken)) {
      return undefined;
    }

    const boundaryOffset = (identifierToken.startOffset ?? 0) - 1;
    if (boundaryOffset >= 0) {
      const boundaryChar = linePrefix[boundaryOffset];
      if (boundaryChar && !/[\s,(]/.test(boundaryChar)) {
        return undefined;
      }
    }

    return {
      qualifier: stripQuotes(identifierToken.image),
      fullMatch: linePrefix.substring(
        Math.max(0, identifierToken.startOffset ?? 0),
      ),
    };
  }

  public getLinePrefix(document: TextDocument, position: Position): string {
    const fullLine = this.getLineText(document, position.line);
    return fullLine.substring(0, Math.min(position.character, fullLine.length));
  }

  public getLineText(document: TextDocument, line: number): string {
    if (line < 0) {
      return "";
    }
    const lines = document.getText().split(/\r?\n/);
    return lines[line] || "";
  }

  private getSameLineFromJoinFragment(linePrefix: string): string | undefined {
    const matches = Array.from(linePrefix.matchAll(/\b(?:FROM|JOIN)\b/gi));
    const lastMatch = matches[matches.length - 1];
    if (!lastMatch || lastMatch.index === undefined) {
      return undefined;
    }
    return linePrefix.substring(lastMatch.index + lastMatch[0].length);
  }

  /**
   * When the FROM/JOIN fragment contains a comma (multi-table list), only the
   * part after the last comma is the pending target. `FROM A, |` must suggest
   * the next table instead of being treated as a completed target.
   */
  private stripFromJoinListContinuation(fragment: string): string {
    let parenthesisDepth = 0;
    let quoteEnd: string | undefined;
    let commaIndex = -1;

    for (let index = 0; index < fragment.length; index += 1) {
      const character = fragment[index];

      if (quoteEnd) {
        if (character === quoteEnd) {
          const escapedQuote = fragment[index + 1] === quoteEnd;
          if (escapedQuote) {
            index += 1;
          } else {
            quoteEnd = undefined;
          }
        }
        continue;
      }

      if (character === '"' || character === "'" || character === "`") {
        quoteEnd = character;
        continue;
      }
      if (character === "[") {
        quoteEnd = "]";
        continue;
      }
      if (character === "(") {
        parenthesisDepth += 1;
        continue;
      }
      if (character === ")") {
        parenthesisDepth = Math.max(0, parenthesisDepth - 1);
        continue;
      }
      if (character === "," && parenthesisDepth === 0) {
        commaIndex = index;
      }
    }

    if (commaIndex < 0) {
      return fragment;
    }
    return fragment.substring(commaIndex + 1);
  }

  private isFromJoinCursorContext(
    linePrefix: string,
    prevLine: string,
  ): boolean {
    const sameLine = this.getSameLineFromJoinFragment(linePrefix) !== undefined;
    const multiLine = /(?:FROM|JOIN)\s*$/i.test(prevLine);
    return sameLine || multiLine;
  }

  /**
   * Insert a placeholder identifier at the cursor so an incomplete procedure
   * body still parses for local-definition discovery.
   */
  private insertCompletionPlaceholder(
    text: string,
    cursorOffset: number,
    suffix = "",
  ): string {
    const clamped = Math.max(0, Math.min(cursorOffset, text.length));
    const quotedIdentifier = this.getQuotedIdentifierSpanAtOffset(text, clamped);
    let start = quotedIdentifier?.start ?? clamped;
    let end = quotedIdentifier?.end ?? clamped;

    if (!quotedIdentifier) {
      while (
        start > 0 &&
        text[start - 1] !== '"' &&
        this.isNetezzaIdentifierCharacter(text[start - 1])
      ) {
        start -= 1;
      }
      while (
        end < text.length &&
        text[end] !== '"' &&
        this.isNetezzaIdentifierCharacter(text[end])
      ) {
        end += 1;
      }
    }

    return `${text.substring(0, start)} ${this.PARSER_PLACEHOLDER}${suffix} ${text.substring(end)}`;
  }

  private isNetezzaIdentifierCharacter(char: string): boolean {
    // eslint-disable-next-line no-misleading-character-class
    return /[#A-Za-z0-9_$\u00C0-\u024F\u1E00-\u1EFF\u0300-\u036F]/.test(char);
  }

  private getQuotedIdentifierSpanAtOffset(
    text: string,
    offset: number,
  ): { start: number; end: number } | undefined {
    let quoteStart = -1;

    for (let index = 0; index < text.length; index += 1) {
      if (text[index] !== '"') {
        continue;
      }
      if (quoteStart < 0) {
        quoteStart = index;
        continue;
      }
      if (text[index + 1] === '"') {
        index += 1;
        continue;
      }

      const end = index + 1;
      if (quoteStart <= offset && offset <= end) {
        return { start: quoteStart, end };
      }
      quoteStart = -1;
    }

    if (quoteStart >= 0 && quoteStart <= offset) {
      return { start: quoteStart, end: text.length };
    }
    return undefined;
  }

  private createParserFriendlyText(text: string, cursorOffset: number, databaseKind?: DatabaseKind): string {
    if (cursorOffset <= 0 || cursorOffset > text.length) {
      return text;
    }

    const prevChar = text[cursorOffset - 1];
    const nextChar = cursorOffset < text.length ? text[cursorOffset] : "";
    // A column prefix can temporarily be a keyword (e.g. d.to). Keep the
    // parser in the identifier branch without moving any source offsets.
    if (!this.isIdentifierCharacter(nextChar) && /[a-zA-Z]/.test(prevChar)) {
      let start = cursorOffset - 1;
      while (start > 0 && /[A-Za-z0-9_$]/.test(text[start - 1])) start--;
      if (text[start - 1] === "." && /[A-Za-z]/.test(text[start])) {
        const prefix = text.slice(start, cursorOffset);
        const token = resolveSqlParsingRuntime({ databaseKind }).SqlLexer.tokenize(prefix).tokens[0];
        if (token && !isIdentifierToken(token)) {
          return text.slice(0, start) + "_" + text.slice(start + 1);
        }
      }
    }
    if (prevChar === "." && !this.isIdentifierCharacter(nextChar)) {
      return `${text.substring(0, cursorOffset)}${this.PARSER_PLACEHOLDER}${text.substring(cursorOffset)}`;
    }

    return text;
  }

  private isIdentifierCharacter(char: string): boolean {
    if (!char) {
      return false;
    }
    return /[#A-Za-z0-9_$"]/.test(char);
  }

  /**
   * Detect INSERT INTO table (column-list) context for column completion.
   */
  public parseInsertColumnListContext(
    statementPrefix: string,
    databaseKind?: DatabaseKind,
  ): { tablePath: string; database?: string; schema?: string; table: string } | undefined {
    const normalized = normalizeDialectQuotedIdentifiers(
      statementPrefix,
      databaseKind,
    );
    const insertIntoMatch = normalized.match(/\bINSERT\s+INTO\s+/i);
    if (!insertIntoMatch || insertIntoMatch.index === undefined) {
      return undefined;
    }

    let cursor = insertIntoMatch.index + insertIntoMatch[0].length;
    const tableMatch = normalized.slice(cursor).match(/^[\w".]+(?:\.[\w".]+)*/);
    if (!tableMatch) {
      return undefined;
    }

    const tablePath = tableMatch[0];
    cursor += tablePath.length;

    while (cursor < normalized.length && /\s/.test(normalized[cursor] ?? "")) {
      cursor += 1;
    }
    if (normalized[cursor] !== "(") {
      return undefined;
    }
    if (!endsInsideUnclosedParen(normalized, cursor)) {
      return undefined;
    }
    const parsed = parseTablePathFragment(tablePath, databaseKind);
    if (!parsed) {
      return undefined;
    }

    if (parsed.kind === "db_double_dot") {
      return {
        tablePath,
        database: parsed.dbName,
        table: stripQuotes(parsed.partial || tablePath.split(".").pop() || ""),
      };
    }
    if (parsed.kind === "db_dot") {
      return {
        tablePath,
        database: parsed.dbName,
        table: stripQuotes(parsed.partial || tablePath.split(".").pop() || ""),
      };
    }
    if (parsed.kind === "db_schema_dot") {
      return {
        tablePath,
        database: parsed.dbName,
        schema: parsed.schemaName,
        table: stripQuotes(parsed.partial || tablePath.split(".").pop() || ""),
      };
    }
    if (parsed.kind === "from_join_name") {
      const parts = tablePath.split(".");
      const table = stripQuotes(parts[parts.length - 1] ?? "");
      const schema =
        parts.length >= 2 ? stripQuotes(parts[parts.length - 2] ?? "") : undefined;
      return { tablePath, schema, table };
    }

    return undefined;
  }
}
