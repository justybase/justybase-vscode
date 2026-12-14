import type { CstNode, TokenType } from "chevrotain";
import type { OrAlternative } from "../../../sqlParser/BaseSqlParser";
import * as netezzaLexer from "../../netezza/sql/lexer";
import * as mysqlLexer from "./lexer";
import { NetezzaSqlParser } from "../../netezza/sql/parser";

type AnyRule = () => CstNode;

/**
 * MySQL 8 parser layered on the shared CST grammar.
 *
 * The grammar intentionally covers the high-frequency authoring surface:
 * backtick names, database.table references, MySQL LIMIT forms, INSERT IGNORE,
 * ON DUPLICATE KEY UPDATE, common CREATE TABLE attributes and CTEs. It does
 * not attempt to model stored-program bodies or every vendor extension.
 */
export class MysqlSqlParser extends NetezzaSqlParser {
  mysqlOnDuplicateKeyUpdate!: AnyRule;
  mysqlColumnAttribute!: AnyRule;
  mysqlParenthesizedTail!: AnyRule;
  mysqlTableOption!: AnyRule;
  mysqlTableOptions!: AnyRule;
  mysqlFunctionCallGeneric!: AnyRule;
  mysqlDateArithCall!: AnyRule;
  mysqlConvertCall!: AnyRule;
  mysqlWindowClause!: AnyRule;
  mysqlLockingClause!: AnyRule;
  mysqlCreateIndexStatement!: AnyRule;
  mysqlReplaceStatement!: AnyRule;
  mysqlRenameTableStatement!: AnyRule;
  mysqlJsonTableSource!: AnyRule;

  public constructor() {
    super(mysqlLexer);
  }

  protected supportsEmptyQualifiedNameSegment(): boolean {
    return false;
  }

  protected getForeignKeyActions(): readonly string[] { return ['NO ACTION', 'RESTRICT', 'CASCADE', 'SET NULL', 'SET DEFAULT']; }

  protected supportsCommentOnColumn(): boolean {
    return false;
  }

  protected getAdditionalPrimaryExpressionAlternatives(): OrAlternative[] {
    return [
      {
        // INTERVAL amount unit as a primary (DATE_ADD handled separately).
        GATE: () => (this.LA(1).image ?? "").toUpperCase() === "INTERVAL",
        ALT: () => {
          this.CONSUME(netezzaLexer.Identifier); // INTERVAL
          this.SUBRULE(this.expression);
          this.CONSUME1(netezzaLexer.Identifier); // unit: DAY, MONTH, ...
        },
      },
    ];
  }

  protected getAdditionalTableSourceAlternatives(): OrAlternative[] {
    return [
      ...super.getAdditionalTableSourceAlternatives(),
      {
        GATE: () =>
          (this.LA(1).image ?? "").replace(/^"|"$/g, "").toUpperCase() === "JSON_TABLE" &&
          this.LA(2).tokenType === netezzaLexer.LParen,
        ALT: () => this.SUBRULE(this.mysqlJsonTableSource),
      },
    ];
  }

  protected getAdditionalStatementAlternatives(): OrAlternative[] {
    return [
      ...super.getAdditionalStatementAlternatives(),
      {
        GATE: () => this.LA(1).tokenType === netezzaLexer.Replace,
        ALT: () => this.SUBRULE(this.mysqlReplaceStatement),
      },
      {
        GATE: () =>
          this.LA(1).tokenType === netezzaLexer.Rename &&
          this.LA(2).tokenType === netezzaLexer.Table,
        ALT: () => this.SUBRULE(this.mysqlRenameTableStatement),
      },
    ];
  }

  private startsMysqlIndex(): boolean {
    if (this.LA(1).tokenType !== netezzaLexer.Create) {
      return false;
    }
    const second = (this.LA(2).image ?? "").replace(/^"|"$/g, "").toUpperCase();
    if (second === "INDEX") {
      return true;
    }
    const third = (this.LA(3).image ?? "").replace(/^"|"$/g, "").toUpperCase();
    return (second === "UNIQUE" || second === "FULLTEXT" || second === "SPATIAL") && third === "INDEX";
  }

  protected getNetezzaRelaxedNameTokens(): TokenType[] {
    return [...super.getNetezzaRelaxedNameTokens(), mysqlLexer.BacktickIdentifier];
  }

  protected getNetezzaIdentifierTokens(): TokenType[] {
    return [...super.getNetezzaIdentifierTokens(), mysqlLexer.BacktickIdentifier];
  }

  protected registerCreateTableDialectClauses(): void {
    this.OPTION7(() => this.SUBRULE(this.mysqlTableOptions));
  }

  protected registerDialectExtensions(): void {
    this.RULE("mysqlOnDuplicateKeyUpdate", () => {
      this.CONSUME(netezzaLexer.On);
      this.CONSUME(netezzaLexer.Identifier); // DUPLICATE
      this.CONSUME(netezzaLexer.Key);
      this.CONSUME(netezzaLexer.Update);
      this.AT_LEAST_ONE_SEP({
        SEP: netezzaLexer.Comma,
        DEF: () => this.SUBRULE(this.updateSetItem),
      });
    });

    this.RULE("mysqlColumnAttribute", () => {
      this.OR([
        { ALT: () => this.SUBRULE(this.mysqlParenthesizedTail) },
        {
          GATE: () => this.LA(1).tokenType !== netezzaLexer.LParen
            && this.LA(1).tokenType !== netezzaLexer.RParen
            && this.LA(1).tokenType !== netezzaLexer.Distribute
            && this.LA(1).tokenType !== netezzaLexer.Organize,
          ALT: () => this.SUBRULE(this.commandTailToken),
        },
      ]);
    });

    this.RULE("mysqlParenthesizedTail", () => {
      this.CONSUME(netezzaLexer.LParen);
      this.MANY({
        GATE: () => this.LA(1).tokenType !== netezzaLexer.RParen,
        DEF: () => this.SUBRULE(this.mysqlColumnAttribute),
      });
      this.CONSUME(netezzaLexer.RParen);
    });

    this.RULE("mysqlTableOption", () => {
      this.OR([
        { ALT: () => this.SUBRULE(this.mysqlParenthesizedTail) },
        {
          GATE: () => this.LA(1).tokenType !== netezzaLexer.LParen
            && this.LA(1).tokenType !== netezzaLexer.RParen
            && this.LA(1).tokenType !== netezzaLexer.Distribute
            && this.LA(1).tokenType !== netezzaLexer.Organize,
          ALT: () => this.SUBRULE(this.commandTailToken),
        },
      ]);
    });

    this.RULE("mysqlTableOptions", () => {
      this.AT_LEAST_ONE(() => this.SUBRULE(this.mysqlTableOption));
    });

    this.OVERRIDE_RULE("qualifiedName", () => {
      this.SUBRULE(this.identifier);
      this.OPTION(() => {
        this.CONSUME(netezzaLexer.Dot);
        this.SUBRULE1(this.identifier);
      });
    });

    this.OVERRIDE_RULE("limitClause", () => {
      this.CONSUME(netezzaLexer.Limit);
      this.CONSUME(netezzaLexer.NumberLiteral);
      this.OPTION(() => {
        this.OR([
          {
            ALT: () => {
              this.CONSUME(netezzaLexer.Comma);
              this.CONSUME1(netezzaLexer.NumberLiteral);
            },
          },
          {
            ALT: () => {
              this.CONSUME(netezzaLexer.Offset);
              this.CONSUME2(netezzaLexer.NumberLiteral);
            },
          },
        ]);
      });
    });

    this.OVERRIDE_RULE("insertStatement", () => {
      this.CONSUME(netezzaLexer.Insert);
      this.OPTION({
        GATE: () =>
          this.LA(1).tokenType === netezzaLexer.Identifier &&
          this.LA(1).image.toUpperCase() === "IGNORE",
        DEF: () => this.CONSUME(netezzaLexer.Identifier),
      });
      this.CONSUME(netezzaLexer.Into);
      this.SUBRULE(this.tableName);
      this.OPTION1(() => {
        this.CONSUME(netezzaLexer.LParen);
        this.AT_LEAST_ONE_SEP({
          SEP: netezzaLexer.Comma,
          DEF: () => this.SUBRULE(this.identifier),
        });
        this.CONSUME(netezzaLexer.RParen);
      });
      this.OR([
        {
          GATE: () => this.LA(1).tokenType === netezzaLexer.Set,
          ALT: () => {
            this.CONSUME(netezzaLexer.Set);
            this.AT_LEAST_ONE_SEP1({
              SEP: netezzaLexer.Comma,
              DEF: () => this.SUBRULE(this.updateSetItem),
            });
          },
        },
        { ALT: () => this.SUBRULE(this.valuesClause) },
        { ALT: () => this.SUBRULE(this.selectStatement) },
        { ALT: () => this.SUBRULE(this.insertWithClause) },
      ]);
      this.OPTION2(() => this.SUBRULE(this.mysqlOnDuplicateKeyUpdate));
    });

    this.OVERRIDE_RULE("functionCall", () => {
      this.OR([
        {
          GATE: () =>
            ["DATE_ADD", "DATE_SUB", "ADDDATE", "SUBDATE"].includes(
              (this.LA(1).image ?? "").toUpperCase(),
            ) && this.LA(2).tokenType === netezzaLexer.LParen,
          ALT: () => this.SUBRULE(this.mysqlDateArithCall),
        },
        {
          GATE: () =>
            (this.LA(1).image ?? "").toUpperCase() === "CONVERT" &&
            this.LA(2).tokenType === netezzaLexer.LParen,
          ALT: () => this.SUBRULE(this.mysqlConvertCall),
        },
        { ALT: () => this.SUBRULE(this.mysqlFunctionCallGeneric) },
      ]);
    });

    this.RULE("mysqlFunctionCallGeneric", () => {
      this.OR1([
        { ALT: () => this.CONSUME(netezzaLexer.Identifier) },
        { ALT: () => this.CONSUME(netezzaLexer.QuotedIdentifier) },
        { ALT: () => this.CONSUME(mysqlLexer.BacktickIdentifier) },
        { ALT: () => this.CONSUME(netezzaLexer.Next) },
        { ALT: () => this.CONSUME(netezzaLexer.Replace) },
        { ALT: () => this.CONSUME(netezzaLexer.Random) },
        { ALT: () => this.CONSUME(netezzaLexer.Value) },
        { ALT: () => this.CONSUME(netezzaLexer.IsNull) },
        { ALT: () => this.CONSUME(netezzaLexer.If) },
        { ALT: () => this.CONSUME(netezzaLexer.Database) },
        { ALT: () => this.CONSUME(netezzaLexer.User) },
        { ALT: () => this.CONSUME(netezzaLexer.Schema) },
        { ALT: () => this.CONSUME(netezzaLexer.Left) },
        { ALT: () => this.CONSUME(netezzaLexer.Right) },
        { ALT: () => this.CONSUME(netezzaLexer.Truncate) },
      ]);
      this.CONSUME(netezzaLexer.LParen);
      this.OPTION(() => {
        this.OR2([
          { ALT: () => this.CONSUME(netezzaLexer.Distinct) },
          { ALT: () => this.CONSUME(netezzaLexer.All) },
        ]);
      });
      this.OPTION1(() => this.SUBRULE(this.functionArguments));
      this.CONSUME1(netezzaLexer.RParen);
      this.OPTION2(() => this.SUBRULE(this.filterClause));
      this.OPTION3(() => this.SUBRULE(this.withinGroupClause));
      this.OPTION4(() => this.SUBRULE(this.overClause));
    });

    // DATE_ADD/DATE_SUB/ADDDATE/SUBDATE(expr, INTERVAL expr unit)
    this.RULE("mysqlDateArithCall", () => {
      this.CONSUME(netezzaLexer.Identifier);
      this.CONSUME(netezzaLexer.LParen);
      this.SUBRULE(this.expression);
      this.CONSUME(netezzaLexer.Comma);
      this.CONSUME2(netezzaLexer.Identifier); // INTERVAL (no dedicated token)
      this.SUBRULE1(this.expression);
      this.CONSUME1(netezzaLexer.Identifier); // unit: DAY, MONTH, YEAR, HOUR, ...
      this.CONSUME(netezzaLexer.RParen);
    });

    // CONVERT(expr USING charset) | CONVERT(expr, type)
    this.RULE("mysqlConvertCall", () => {
      this.CONSUME(netezzaLexer.Identifier); // CONVERT
      this.CONSUME(netezzaLexer.LParen);
      this.SUBRULE(this.expression);
      this.OR([
        {
          ALT: () => {
            this.CONSUME(netezzaLexer.Using);
            this.CONSUME1(netezzaLexer.Identifier); // charset name
          },
        },
        {
          ALT: () => {
            this.CONSUME(netezzaLexer.Comma);
            this.SUBRULE(this.typeName);
          },
        },
      ]);
      this.CONSUME(netezzaLexer.RParen);
    });

    // MySQL infix DIV and MOD(keyword operators.
    this.OVERRIDE_RULE("multiplicativeExpression", () => {
      this.SUBRULE(this.unaryExpression);
      this.MANY({
        GATE: () => {
          const tokenType = this.LA(1).tokenType;
          return tokenType === netezzaLexer.Multiply
            || tokenType === netezzaLexer.Divide
            || tokenType === netezzaLexer.Modulo
            || tokenType === netezzaLexer.Caret
            || tokenType === mysqlLexer.DivKeyword
            || tokenType === mysqlLexer.BitwiseAnd
            || tokenType === mysqlLexer.BitwiseOr
            || (this.LA(1).image ?? "").toUpperCase() === "MOD";
        },
        DEF: () => {
        this.OR([
          { ALT: () => this.CONSUME(netezzaLexer.Multiply) },
          { ALT: () => this.CONSUME(netezzaLexer.Divide) },
          { ALT: () => this.CONSUME(netezzaLexer.Modulo) },
          { ALT: () => this.CONSUME(netezzaLexer.Caret) },
          { ALT: () => this.CONSUME(mysqlLexer.DivKeyword) },
          { ALT: () => this.CONSUME(mysqlLexer.BitwiseAnd) },
          { ALT: () => this.CONSUME(mysqlLexer.BitwiseOr) },
          {
            GATE: () => (this.LA(1).image ?? "").toUpperCase() === "MOD",
            ALT: () => this.CONSUME(netezzaLexer.Identifier),
          },
        ]);
        this.SUBRULE1(this.unaryExpression);
        },
      });
    });

    // MySQL table-value constructor: VALUES ROW(...), ROW(...) alongside
    // the shared parenthesized-row form.
    this.OVERRIDE_RULE("valuesClause", () => {
      this.CONSUME(netezzaLexer.Values);
      this.AT_LEAST_ONE_SEP({
        SEP: netezzaLexer.Comma,
        DEF: () => {
          this.OR([
            {
              GATE: () => this.LA(1).tokenType === netezzaLexer.Row,
              ALT: () => {
                this.CONSUME(netezzaLexer.Row); // ROW
                this.CONSUME(netezzaLexer.LParen);
                this.AT_LEAST_ONE_SEP1({
                  SEP: netezzaLexer.Comma,
                  DEF: () => this.SUBRULE(this.expression),
                });
                this.CONSUME(netezzaLexer.RParen);
              },
            },
            {
              ALT: () => {
                this.CONSUME1(netezzaLexer.LParen);
                this.AT_LEAST_ONE_SEP2({
                  SEP: netezzaLexer.Comma,
                  DEF: () => this.SUBRULE1(this.expression),
                });
                this.CONSUME1(netezzaLexer.RParen);
              },
            },
          ]);
        },
      });
    });

    // GROUP BY ... WITH ROLLUP (MySQL rollup modifier).
    this.OVERRIDE_RULE("groupByClause", () => {
      this.CONSUME(netezzaLexer.GroupBy);
      this.AT_LEAST_ONE_SEP({
        SEP: netezzaLexer.Comma,
        DEF: () => this.SUBRULE(this.groupByElement),
      });
      this.OPTION({
        GATE: () => this.LA(1).tokenType === netezzaLexer.With,
        DEF: () => {
          this.CONSUME(netezzaLexer.With);
          this.CONSUME(netezzaLexer.Identifier); // ROLLUP
        },
      });
    });

    // Aggregate ORDER BY / SEPARATOR inside function arguments
    // (GROUP_CONCAT(expr ORDER BY x SEPARATOR ',') and friends).
    this.OVERRIDE_RULE("functionArguments", () => {
      this.OR([
        { ALT: () => this.CONSUME(netezzaLexer.Multiply) },
        {
          ALT: () =>
            this.AT_LEAST_ONE_SEP({
              SEP: netezzaLexer.Comma,
              DEF: () => this.SUBRULE(this.expression),
            }),
        },
      ]);
      this.OPTION(() => this.SUBRULE(this.orderByClause));
      this.OPTION1({
        GATE: () => (this.LA(1).image ?? "").toUpperCase() === "SEPARATOR",
        DEF: () => {
          this.CONSUME(netezzaLexer.Identifier); // SEPARATOR
          this.SUBRULE1(this.expression);
        },
      });
    });

    // VALUES as a subquery/table primary: (VALUES ROW(1), ROW(2)).
    this.OVERRIDE_RULE("subquery", () => {
      this.CONSUME(netezzaLexer.LParen);
      this.OR([
        { ALT: () => this.SUBRULE(this.selectStatement) },
        { ALT: () => this.SUBRULE(this.withStatement) },
        { ALT: () => this.SUBRULE(this.valuesClause) },
      ]);
      this.CONSUME(netezzaLexer.RParen);
    });

    this.OVERRIDE_RULE("typeNameWord", () => {
      this.OR([
        { ALT: () => this.CONSUME(netezzaLexer.Identifier) },
        { ALT: () => this.CONSUME(netezzaLexer.QuotedIdentifier) },
        { ALT: () => this.CONSUME(mysqlLexer.BacktickIdentifier) },
        { ALT: () => this.CONSUME(netezzaLexer.To) },
        { ALT: () => this.CONSUME(netezzaLexer.Set) },
      ]);
    });

    this.OVERRIDE_RULE("typeArgument", () => {
      this.OR([
        { ALT: () => this.CONSUME(netezzaLexer.NumberLiteral) },
        { ALT: () => this.CONSUME(netezzaLexer.Identifier) },
        { ALT: () => this.CONSUME(netezzaLexer.QuotedIdentifier) },
        { ALT: () => this.CONSUME(mysqlLexer.BacktickIdentifier) },
        { ALT: () => this.CONSUME(netezzaLexer.StringLiteral) },
      ]);
    });

    this.OVERRIDE_RULE("columnDefinition", () => {
      this.SUBRULE(this.columnName);
      this.SUBRULE(this.typeName);
      // MySQL has many optional attributes (AUTO_INCREMENT, COMMENT, COLLATE,
      // ON UPDATE, generated-column clauses, ...). commandTailToken gives them
      // a bounded, token-based syntax without swallowing the next column.
      this.MANY({
        GATE: () =>
          this.LA(1).tokenType !== netezzaLexer.Comma &&
          this.LA(1).tokenType !== netezzaLexer.RParen,
        DEF: () => this.SUBRULE(this.mysqlColumnAttribute),
      });
    });

    this.OVERRIDE_RULE("cteDefinition", () => {
      this.SUBRULE(this.identifier);
      this.OPTION(() => this.SUBRULE(this.cteColumnList));
      this.CONSUME(netezzaLexer.As);
      this.OPTION1(() => this.CONSUME(netezzaLexer.All));
      this.CONSUME(netezzaLexer.LParen);
      this.OR([
        { ALT: () => this.SUBRULE(this.withStatement) },
        { ALT: () => this.SUBRULE(this.selectStatement) },
      ]);
      this.CONSUME(netezzaLexer.RParen);
    });

    this.OVERRIDE_RULE("insertCteDefinition", () => {
      this.SUBRULE(this.identifier);
      this.OPTION({
        GATE: () =>
          this.LA(1).tokenType === netezzaLexer.LParen &&
          this.LA(2).tokenType !== netezzaLexer.Select &&
          this.LA(2).tokenType !== netezzaLexer.With &&
          this.LA(2).tokenType !== netezzaLexer.Recursive,
        DEF: () => this.SUBRULE(this.cteColumnList),
      });
      this.OPTION1(() => this.CONSUME(netezzaLexer.As));
      this.CONSUME(netezzaLexer.LParen);
      this.OR([
        { ALT: () => this.SUBRULE(this.withStatement) },
        { ALT: () => this.SUBRULE(this.selectStatement) },
      ]);
      this.CONSUME(netezzaLexer.RParen);
    });

    // OVER window_name in addition to OVER (...).
    this.OVERRIDE_RULE("overClause", () => {
      this.CONSUME(netezzaLexer.Over);
      this.OR([
        {
          ALT: () => {
            this.CONSUME(netezzaLexer.LParen);
            this.OPTION(() => this.SUBRULE(this.partitionByClause));
            this.OPTION1(() => this.SUBRULE(this.orderByClause));
            this.OPTION2(() => this.SUBRULE(this.windowFrameClause));
            this.CONSUME(netezzaLexer.RParen);
          },
        },
        { ALT: () => this.SUBRULE(this.identifier) },
      ]);
    });

    // Named analytic windows: WINDOW w AS (spec) [, ...]
    this.RULE("mysqlWindowClause", () => {
      this.CONSUME(netezzaLexer.Identifier); // WINDOW
      this.AT_LEAST_ONE_SEP({
        SEP: netezzaLexer.Comma,
        DEF: () => {
          this.SUBRULE(this.identifier);
          this.CONSUME(netezzaLexer.As);
          this.CONSUME(netezzaLexer.LParen);
          this.OPTION(() => this.SUBRULE(this.partitionByClause));
          this.OPTION1(() => this.SUBRULE(this.orderByClause));
          this.OPTION2(() => this.SUBRULE(this.windowFrameClause));
          this.CONSUME(netezzaLexer.RParen);
        },
      });
    });

    // FOR UPDATE | FOR SHARE | FOR NO KEY UPDATE | FOR KEY SHARE
    // [OF columns] [NOWAIT | SKIP LOCKED]
    this.RULE("mysqlLockingClause", () => {
      this.CONSUME(netezzaLexer.For);
      this.OR([
        { ALT: () => this.CONSUME(netezzaLexer.Update) },
        {
          GATE: () => (this.LA(1).image ?? "").toUpperCase() === "NO",
          ALT: () => {
            this.CONSUME(netezzaLexer.Identifier); // NO
            this.CONSUME(netezzaLexer.Key);
            this.CONSUME1(netezzaLexer.Update);
          },
        },
        {
          GATE: () => (this.LA(1).image ?? "").toUpperCase() === "KEY",
          ALT: () => {
            this.CONSUME1(netezzaLexer.Key);
            this.CONSUME1(netezzaLexer.Identifier); // SHARE
          },
        },
        { ALT: () => this.CONSUME2(netezzaLexer.Identifier) }, // SHARE
      ]);
      this.OPTION(() => {
        this.CONSUME(netezzaLexer.Of);
        this.AT_LEAST_ONE_SEP({
          SEP: netezzaLexer.Comma,
          DEF: () => this.SUBRULE(this.columnReference),
        });
      });
      this.OPTION1(() => {
        this.OR1([
          {
            GATE: () => (this.LA(1).image ?? "").toUpperCase() === "NOWAIT",
            ALT: () => this.CONSUME3(netezzaLexer.Identifier),
          },
          {
            GATE: () => (this.LA(1).image ?? "").toUpperCase() === "SKIP",
            ALT: () => {
              this.CONSUME4(netezzaLexer.Identifier); // SKIP
              this.CONSUME5(netezzaLexer.Identifier); // LOCKED
            },
          },
        ]);
      });
    });

    // Shared select tail plus MySQL WINDOW clause and locking clauses.
    this.OVERRIDE_RULE("selectStatement", () => {
      this.SUBRULE(this.selectClause);
      this.OPTION(() => this.SUBRULE(this.fromClause));
      this.OPTION1(() => this.SUBRULE(this.whereClause));
      this.OPTION2(() => this.SUBRULE(this.groupByClause));
      this.OPTION3(() => this.SUBRULE(this.havingClause));
      this.MANY({
        GATE: () => (this.LA(1).image ?? "").toUpperCase() === "WINDOW",
        DEF: () => this.SUBRULE(this.mysqlWindowClause),
      });
      this.OPTION4(() => this.SUBRULE(this.orderByClause));
      this.OPTION5(() => this.SUBRULE(this.limitClause));
      this.OPTION6(() => this.SUBRULE(this.fetchFirstClause));
      this.OPTION7({
        GATE: () => this.supportsStandaloneOffsetClause(),
        DEF: () => this.SUBRULE(this.offsetClause),
      });
      this.MANY1({
        GATE: () => this.LA(1).tokenType === netezzaLexer.For,
        DEF: () => this.SUBRULE(this.mysqlLockingClause),
      });
      this.MANY2(() => {
        this.SUBRULE(this.setOperation);
        this.OR7([
          {
            ALT: () => {
              this.CONSUME(netezzaLexer.LParen);
              this.OR8([
                { ALT: () => this.SUBRULE1(this.withStatement) },
                { ALT: () => this.SUBRULE1(this.selectStatement) },
              ]);
              this.CONSUME(netezzaLexer.RParen);
            },
          },
          {
            ALT: () => {
              this.OR9([
                { ALT: () => this.SUBRULE2(this.withStatement) },
                { ALT: () => this.SUBRULE2(this.selectStatement) },
              ]);
            },
          },
        ]);
      });
    });

    // LATERAL derived tables and derived column lists.
    this.OVERRIDE_RULE("tableSource", () => {
      this.OPTION({
        GATE: () => (this.LA(1).image ?? "").toUpperCase() === "LATERAL",
        DEF: () => this.CONSUME(netezzaLexer.Identifier), // LATERAL
      });
      this.OR([
        { ALT: () => this.SUBRULE(this.subquery) },
        ...this.getAdditionalTableSourceAlternatives(),
        { ALT: () => this.SUBRULE(this.tableName) },
      ]);
      this.OPTION3({
        GATE: () => {
          const token1 = this.LA(1).tokenType;
          const token2 = this.LA(2).tokenType;
          const token3 = this.LA(3).tokenType;
          if ((this.LA(1).image ?? "").toUpperCase() === "WINDOW") {
            return false;
          }
          if (token1 === netezzaLexer.Join || token1 === netezzaLexer.Natural) {
            return false;
          }
          if (
            token1 === netezzaLexer.Inner ||
            token1 === netezzaLexer.Left ||
            token1 === netezzaLexer.Right ||
            token1 === netezzaLexer.Full ||
            token1 === netezzaLexer.Cross
          ) {
            return token2 !== netezzaLexer.Join && !(token2 === netezzaLexer.Outer && token3 === netezzaLexer.Join);
          }
          return true;
        },
        DEF: () => this.SUBRULE(this.aliasOptional),
      });
      this.OPTION4({
        GATE: () => this.LA(1).tokenType === netezzaLexer.LParen,
        DEF: () => this.SUBRULE(this.cteColumnList),
      });
    });

    // Statement dispatch with CREATE INDEX ahead of the shared create-table
    // lookahead (mirrors the Oracle fix; UNIQUE lexes as its own token).
    this.OVERRIDE_RULE("statement", () => {
      this.OR([
        {
          GATE: () => this.startsMysqlIndex(),
          ALT: () => this.SUBRULE(this.mysqlCreateIndexStatement),
        },
        { ALT: () => this.SUBRULE(this.createTableStatement) },
        { ALT: () => this.SUBRULE(this.createSequenceStatement) },
        {
          GATE: () => this.supportsCreateSchema(),
          ALT: () => this.SUBRULE(this.createSchemaStatement),
        },
        { ALT: () => this.SUBRULE(this.createDatabaseStatement) },
        { ALT: () => this.SUBRULE(this.createGroupStatement) },
        ...this.getAdditionalStatementAlternatives(),
        {
          GATE: () =>
            this.LA(2).tokenType === netezzaLexer.View ||
            (this.LA(2).tokenType === netezzaLexer.Materialized &&
              this.LA(3).tokenType === netezzaLexer.View) ||
            (this.LA(2).tokenType === netezzaLexer.Or &&
              this.LA(3).tokenType === netezzaLexer.Replace &&
              (this.LA(4).tokenType === netezzaLexer.View ||
                (this.LA(4).tokenType === netezzaLexer.Materialized &&
                  this.LA(5).tokenType === netezzaLexer.View))),
          ALT: () => this.SUBRULE(this.createViewStatement),
        },
        { ALT: () => this.SUBRULE(this.commentStatement) },
        { ALT: () => this.SUBRULE(this.alterTableStatement) },
        { ALT: () => this.SUBRULE(this.dropStatement) },
        { ALT: () => this.SUBRULE(this.truncateStatement) },
        { ALT: () => this.SUBRULE(this.explainStatement) },
        { ALT: () => this.SUBRULE(this.grantStatement) },
        { ALT: () => this.SUBRULE(this.revokeStatement) },
        { ALT: () => this.SUBRULE(this.showStatement) },
        { ALT: () => this.SUBRULE(this.copyStatement) },
        { ALT: () => this.SUBRULE(this.lockStatement) },
        { ALT: () => this.SUBRULE(this.mergeStatement) },
        { ALT: () => this.SUBRULE(this.reindexStatement) },
        { ALT: () => this.SUBRULE(this.resetStatement) },
        {
          GATE: () => this.LA(2).tokenType === netezzaLexer.User,
          ALT: () => this.SUBRULE(this.createUserStatement),
        },
        { ALT: () => this.SUBRULE(this.withAnyStatement) },
        {
          GATE: () =>
            this.LA(1).tokenType === netezzaLexer.LParen && this.LA(2).tokenType === netezzaLexer.Select,
          ALT: () => this.SUBRULE(this.parenthesizedSetStatement),
        },
        { ALT: () => this.SUBRULE(this.selectStatement) },
        { ALT: () => this.SUBRULE(this.insertStatement) },
        { ALT: () => this.SUBRULE(this.updateStatement) },
        { ALT: () => this.SUBRULE(this.deleteStatement) },
        { ALT: () => this.SUBRULE(this.commitStatement) },
        { ALT: () => this.SUBRULE(this.rollbackStatement) },
        {
          GATE: () =>
            this.LA(1).tokenType === netezzaLexer.Call ||
            (this.LA(1).tokenType === netezzaLexer.Exec &&
              this.LA(2).tokenType !== netezzaLexer.Immediate) ||
            (this.LA(1).tokenType === netezzaLexer.Execute &&
              this.LA(2).tokenType !== netezzaLexer.Immediate),
          ALT: () => this.SUBRULE(this.callStatement),
        },
        { ALT: () => this.SUBRULE(this.beginStatement) },
        { ALT: () => this.SUBRULE(this.setStatement) },
      ]);
    });

    // CREATE [UNIQUE] INDEX [index] ON table (columns/expressions) [options]
    this.RULE("mysqlCreateIndexStatement", () => {
      this.CONSUME(netezzaLexer.Create);
      this.OPTION({
        GATE: () =>
          ["UNIQUE", "FULLTEXT", "SPATIAL"].includes(
            (this.LA(1).image ?? "").replace(/^"|"$/g, "").toUpperCase(),
          ),
        DEF: () => {
          this.OR([
            { ALT: () => this.CONSUME(netezzaLexer.Unique) },
            { ALT: () => this.CONSUME(netezzaLexer.Identifier) },
          ]);
        },
      });
      this.CONSUME(mysqlLexer.MysqlIndex);
      this.SUBRULE(this.identifier);
      this.CONSUME(netezzaLexer.On);
      this.SUBRULE(this.qualifiedName);
      this.CONSUME(netezzaLexer.LParen);
      this.AT_LEAST_ONE_SEP({
        SEP: netezzaLexer.Comma,
        DEF: () => this.SUBRULE(this.expression),
      });
      this.CONSUME(netezzaLexer.RParen);
      this.OPTION1(() => this.SUBRULE(this.commandTail));
    });

    // REPLACE INTO table [(columns)] {VALUES ... | SELECT ...}
    this.RULE("mysqlReplaceStatement", () => {
      this.CONSUME(netezzaLexer.Replace);
      this.OPTION(() => this.CONSUME(netezzaLexer.Into));
      this.SUBRULE(this.tableName);
      this.OPTION1(() => {
        this.CONSUME(netezzaLexer.LParen);
        this.AT_LEAST_ONE_SEP({
          SEP: netezzaLexer.Comma,
          DEF: () => this.SUBRULE(this.identifier),
        });
        this.CONSUME(netezzaLexer.RParen);
      });
      this.OR([
        { ALT: () => this.SUBRULE(this.valuesClause) },
        { ALT: () => this.SUBRULE(this.selectStatement) },
        { ALT: () => this.SUBRULE(this.insertWithClause) },
      ]);
    });

    // RENAME TABLE old TO new [, ...]
    this.RULE("mysqlRenameTableStatement", () => {
      this.CONSUME(netezzaLexer.Rename);
      this.CONSUME(netezzaLexer.Table);
      this.AT_LEAST_ONE_SEP({
        SEP: netezzaLexer.Comma,
        DEF: () => {
          this.SUBRULE(this.qualifiedName);
          this.CONSUME(netezzaLexer.To);
          this.SUBRULE1(this.qualifiedName);
        },
      });
    });

    // DELETE ... [WHERE] [ORDER BY] [LIMIT] (single-table MySQL form).
    this.OVERRIDE_RULE("deleteStatement", () => {
      this.CONSUME(netezzaLexer.Delete);
      this.OPTION({
        GATE: () =>
          ["LOW_PRIORITY", "QUICK", "IGNORE"].includes(
            (this.LA(1).image ?? "").toUpperCase(),
          ),
        DEF: () => this.CONSUME(netezzaLexer.Identifier),
      });
      this.CONSUME(netezzaLexer.From);
      this.SUBRULE(this.tableName);
      this.OPTION1(() => this.SUBRULE(this.aliasOptional));
      this.OPTION2(() => this.SUBRULE(this.whereClause));
      this.OPTION3(() => this.SUBRULE(this.orderByClause));
      this.OPTION4(() => this.SUBRULE(this.limitClause));
    });

    // UPDATE [LOW_PRIORITY|IGNORE] table [[AS] alias] joins SET ... [WHERE] [ORDER BY] [LIMIT]
    this.OVERRIDE_RULE("updateStatement", () => {
      this.CONSUME(netezzaLexer.Update);
      this.OPTION({
        GATE: () =>
          ["LOW_PRIORITY", "IGNORE"].includes((this.LA(1).image ?? "").toUpperCase()),
        DEF: () => this.CONSUME(netezzaLexer.Identifier),
      });
      this.SUBRULE(this.tableName);
      this.OPTION1(() => this.SUBRULE(this.aliasOptional));
      this.MANY({
        GATE: () => (this.LA(1).image ?? "").toUpperCase() !== "SET" && this.LA(1).tokenType !== netezzaLexer.Semicolon,
        DEF: () => this.SUBRULE(this.commandTailToken),
      });
      this.CONSUME(netezzaLexer.Set);
      this.AT_LEAST_ONE_SEP({
        SEP: netezzaLexer.Comma,
        DEF: () => this.SUBRULE(this.updateSetItem),
      });
      this.OPTION2(() => this.SUBRULE(this.whereClause));
      this.OPTION3(() => this.SUBRULE(this.orderByClause));
      this.OPTION4(() => this.SUBRULE(this.limitClause));
    });

    // Bounded CREATE PROCEDURE: header tokens to ')', BEGIN..END body as
    // program tokens (nested BEGIN..END inside the body is not modeled).
    this.OVERRIDE_RULE("createProcedureStatement", () => {
      this.CONSUME(netezzaLexer.Create);
      this.CONSUME(netezzaLexer.Procedure);
      this.SUBRULE(this.qualifiedName);
      this.CONSUME(netezzaLexer.LParen);
      this.MANY({
        GATE: () => this.LA(1).tokenType !== netezzaLexer.RParen,
        DEF: () => this.SUBRULE(this.commandTailToken),
      });
      this.CONSUME(netezzaLexer.RParen);
      this.CONSUME(netezzaLexer.Begin);
      this.MANY1({
        GATE: () => this.LA(1).tokenType !== netezzaLexer.End,
        DEF: () => {
          this.OR([
            { ALT: () => this.CONSUME(netezzaLexer.Semicolon) },
            { ALT: () => this.SUBRULE1(this.commandTailToken) },
          ]);
        },
      });
      this.CONSUME(netezzaLexer.End);
    });

    // JSON_TABLE(json, path COLUMNS (name type [PATH '...'] [, ...])) source.
    this.RULE("mysqlJsonTableSource", () => {
      this.CONSUME(netezzaLexer.Identifier); // JSON_TABLE
      this.CONSUME(netezzaLexer.LParen);
      this.SUBRULE(this.expression);
      this.CONSUME(netezzaLexer.Comma);
      this.SUBRULE1(this.expression);
      this.CONSUME1(netezzaLexer.Identifier); // COLUMNS
      this.CONSUME1(netezzaLexer.LParen);
      this.AT_LEAST_ONE_SEP({
        SEP: netezzaLexer.Comma,
        DEF: () => {
          this.SUBRULE(this.identifier);
          this.MANY({
            GATE: () =>
              this.LA(1).tokenType !== netezzaLexer.Comma &&
              this.LA(1).tokenType !== netezzaLexer.RParen &&
              !["PATH", "DEFAULT", "ERROR"].includes((this.LA(1).image ?? "").toUpperCase()),
            DEF: () => this.SUBRULE(this.typeNameWord),
          });
          this.OPTION({
            GATE: () => (this.LA(1).image ?? "").toUpperCase() === "PATH",
            DEF: () => {
              this.CONSUME2(netezzaLexer.Identifier); // PATH
              this.SUBRULE(this.literal);
            },
          });
          this.OPTION1({
            GATE: () =>
              ["DEFAULT", "ERROR"].includes((this.LA(1).image ?? "").toUpperCase()),
            DEF: () => {
              this.CONSUME3(netezzaLexer.Identifier);
              this.OPTION2(() => this.SUBRULE1(this.literal));
            },
          });
        },
      });
      this.CONSUME(netezzaLexer.RParen);
      this.CONSUME1(netezzaLexer.RParen);
    });

    // tableReference with a MANY gate so trailing clause keywords
    // (WINDOW, WHERE, GROUP BY, ORDER BY, LIMIT, FOR, set operations)
    // are not mistaken for join starts.
    this.OVERRIDE_RULE("tableReference", () => {
      this.SUBRULE(this.tableSource);
      this.MANY({
        GATE: () =>
          !["WINDOW", "WHERE", "GROUP", "ORDER", "LIMIT", "FOR", "HAVING", "UNION", "INTERSECT", "EXCEPT"].includes(
            (this.LA(1).image ?? "").replace(/^"|"$/g, "").toUpperCase(),
          ),
        DEF: () => this.SUBRULE(this.joinClause),
      });
    });

    // STRAIGHT_JOIN as its own join operator plus the shared join forms.
    this.OVERRIDE_RULE("joinClause", () => {
      this.OR([
        {
          GATE: () => (this.LA(1).image ?? "").toUpperCase() === "STRAIGHT_JOIN",
          ALT: () => {
            this.CONSUME(netezzaLexer.Identifier); // STRAIGHT_JOIN
            this.SUBRULE(this.tableSource);
            this.CONSUME(netezzaLexer.On);
            this.SUBRULE(this.expression);
          },
        },
        {
          ALT: () => {
            let isNaturalJoin = false;
            this.OPTION(() => {
              this.CONSUME(netezzaLexer.Natural);
              isNaturalJoin = true;
            });
            this.OPTION1(() =>
              this.OR1([
                { ALT: () => this.CONSUME(netezzaLexer.Inner) },
                { ALT: () => this.CONSUME(netezzaLexer.Left) },
                { ALT: () => this.CONSUME(netezzaLexer.Right) },
                { ALT: () => this.CONSUME(netezzaLexer.Full) },
                { ALT: () => this.CONSUME(netezzaLexer.Cross) },
              ]),
            );
            this.OPTION2(() => this.CONSUME(netezzaLexer.Outer));
            this.CONSUME(netezzaLexer.Join);
            this.SUBRULE1(this.tableSource);
            this.OPTION3({
              GATE: () => !isNaturalJoin,
              DEF: () =>
                this.OR2([
                  {
                    ALT: () => {
                      this.CONSUME1(netezzaLexer.On);
                      this.SUBRULE1(this.expression);
                    },
                  },
                  {
                    ALT: () => {
                      this.CONSUME(netezzaLexer.Using);
                      this.SUBRULE(this.columnList);
                    },
                  },
                ]),
            });
          },
        },
      ]);
    });

    // ALTER TABLE ... ADD INDEX in addition to shared alter actions.
    this.OVERRIDE_RULE("alterTableStatement", () => {
      this.CONSUME(netezzaLexer.Alter);
      this.CONSUME(netezzaLexer.Table);
      this.SUBRULE(this.qualifiedName);
      this.OR([
        {
          GATE: () =>
            this.LA(1).tokenType === netezzaLexer.Add &&
            this.LA(2).tokenType === mysqlLexer.MysqlIndex,
          ALT: () => {
            this.CONSUME(netezzaLexer.Add);
            this.CONSUME(mysqlLexer.MysqlIndex);
            this.SUBRULE(this.identifier);
            this.CONSUME(netezzaLexer.LParen);
            this.AT_LEAST_ONE_SEP({
              SEP: netezzaLexer.Comma,
              DEF: () => this.SUBRULE(this.expression),
            });
            this.CONSUME(netezzaLexer.RParen);
          },
        },
        { ALT: () => this.SUBRULE(this.alterTableAction) },
      ]);
    });

    // CREATE TABLE ... [LIKE source] ahead of the shared CTAS/column forms.
    this.OVERRIDE_RULE("createTableStatement", () => {
      this.CONSUME(netezzaLexer.Create);
      this.OPTION({
        GATE: () => this.supportsTableTypeClause(),
        DEF: () => this.SUBRULE(this.tableTypeClause),
      });
      this.CONSUME(netezzaLexer.Table);
      this.OPTION6(() => {
        this.CONSUME(netezzaLexer.If);
        this.CONSUME(netezzaLexer.Not);
        this.CONSUME(netezzaLexer.Exists);
      });
      this.SUBRULE(this.qualifiedName);
      this.registerCreateTableNameDialectClauses();
      this.OR([
        {
          GATE: () => (this.LA(1).image ?? "").toUpperCase() === "LIKE",
          ALT: () => {
            this.CONSUME(netezzaLexer.Like);
            this.SUBRULE1(this.qualifiedName);
          },
        },
        {
          ALT: () => {
            this.CONSUME(netezzaLexer.As);
            this.OR1([
              {
                ALT: () => {
                  this.CONSUME(netezzaLexer.LParen);
                  this.OR2([
                    { ALT: () => this.SUBRULE(this.withStatement) },
                    { ALT: () => this.SUBRULE(this.selectStatement) },
                  ]);
                  this.CONSUME(netezzaLexer.RParen);
                },
              },
              {
                ALT: () => {
                  this.OR3([
                    { ALT: () => this.SUBRULE1(this.withStatement) },
                    { ALT: () => this.SUBRULE1(this.selectStatement) },
                  ]);
                },
              },
            ]);
          },
        },
        {
          GATE: () => {
            const second = this.LA(2).tokenType;
            const third = this.LA(3).tokenType;
            return (
              (second === netezzaLexer.Identifier || second === netezzaLexer.QuotedIdentifier) &&
              (third === netezzaLexer.Comma || third === netezzaLexer.RParen)
            );
          },
          ALT: () => {
            this.SUBRULE(this.columnList);
            this.CONSUME1(netezzaLexer.As);
            this.OR4([
              { ALT: () => this.SUBRULE2(this.withStatement) },
              { ALT: () => this.SUBRULE2(this.selectStatement) },
            ]);
          },
        },
        {
          ALT: () => {
            this.CONSUME1(netezzaLexer.LParen);
            this.SUBRULE(this.columnDefinitionList);
            this.CONSUME1(netezzaLexer.RParen);
          },
        },
      ]);
      this.registerCreateTableDialectClauses();
    });

    // COLLATE postfix on the cast-expression level.
    this.OVERRIDE_RULE("castExpression", () => {
      this.SUBRULE(this.primaryExpression);
      this.MANY({
        GATE: () =>
          this.LA(1).tokenType === netezzaLexer.DoubleColon ||
          (this.LA(1).image ?? "").toUpperCase() === "COLLATE",
        DEF: () => {
          this.OR([
            {
              ALT: () => {
                this.CONSUME(netezzaLexer.DoubleColon);
                this.SUBRULE(this.typeName);
              },
            },
            {
              ALT: () => {
                this.CONSUME(netezzaLexer.Identifier); // COLLATE
                this.SUBRULE(this.identifier);
              },
            },
          ]);
        },
      });
    });
  }
}

export class SqlParser extends MysqlSqlParser {}

let parserInstance: SqlParser | undefined;

export function createSqlParserInstance(): SqlParser {
  return new SqlParser();
}

export function getSqlParserInstance(): SqlParser {
  parserInstance ??= createSqlParserInstance();
  return parserInstance;
}

export const sqlParser = {
  get input(): unknown[] {
    return getSqlParserInstance().input;
  },
  set input(value: unknown[]) {
    getSqlParserInstance().input = value as never;
  },
  get errors(): unknown[] {
    return getSqlParserInstance().errors;
  },
  set errors(value: unknown[]) {
    getSqlParserInstance().errors = value as never;
  },
  getBaseCstVisitorConstructor(): ReturnType<SqlParser["getBaseCstVisitorConstructor"]> {
    return getSqlParserInstance().getBaseCstVisitorConstructor();
  },
  getBaseCstVisitorConstructorWithDefaults(): ReturnType<
    SqlParser["getBaseCstVisitorConstructorWithDefaults"]
  > {
    return getSqlParserInstance().getBaseCstVisitorConstructorWithDefaults();
  },
  getSerializedGastProductions(): ReturnType<SqlParser["getSerializedGastProductions"]> {
    return getSqlParserInstance().getSerializedGastProductions();
  },
} as unknown as SqlParser;
