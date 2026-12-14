import { tokenMatcher, type CstNode, type TokenType } from 'chevrotain';
import type { OrAlternative } from '../../../sqlParser/BaseSqlParser';
import * as baseLexer from '../../netezza/sql/lexer';
import * as mssqlLexer from './lexer';
import { NetezzaSqlParser } from '../../netezza/sql/parser';

type AnyRule = () => CstNode;

/** Tokens not covered by the shared command-tail token rule. */
const MSSQL_PROGRAM_TOKENS: TokenType[] = [
  mssqlLexer.MsSqlTop,
  mssqlLexer.MsSqlOutput,
  mssqlLexer.MsSqlApply,
  mssqlLexer.MsSqlCrossApply,
  mssqlLexer.MsSqlOuterApply,
  mssqlLexer.MsSqlTry,
  mssqlLexer.MsSqlCatch,
  mssqlLexer.MsSqlRecompile,
  mssqlLexer.MsSqlEncryption,
  mssqlLexer.MsSqlPercent,
  baseLexer.Semicolon,
  baseLexer.Select,
  baseLexer.From,
  baseLexer.Where,
  baseLexer.Declare,
  baseLexer.End,
  baseLexer.If,
  baseLexer.Then,
  baseLexer.Else,
  baseLexer.While,
  baseLexer.Loop,
  baseLexer.Return,
  baseLexer.Execute,
  baseLexer.As,
  baseLexer.Using,
  baseLexer.On,
  baseLexer.When,
  baseLexer.Match,
  baseLexer.Not,
  baseLexer.Into,
  baseLexer.Update,
  baseLexer.Set,
  baseLexer.Insert,
  baseLexer.Values,
  baseLexer.Or,
  baseLexer.Is,
  baseLexer.Null,
  baseLexer.And,
  baseLexer.In,
  baseLexer.Like,
];

/**
 * T-SQL parser layered on the shared CST grammar (Db2-style thin dialect layer).
 *
 * Netezza-only surfaces (LIMIT, DB..TABLE, GROOM, DISTRIBUTE ON) are disabled.
 */
export class MsSqlSqlParser extends NetezzaSqlParser {
	mssqlTopClause!: AnyRule;
	mssqlOutputClause!: AnyRule;
	mssqlApplyClause!: AnyRule;
	mssqlProgramToken!: AnyRule;
	mssqlProgramKeyword!: AnyRule;
	mssqlBeginEndUnit!: AnyRule;
	mssqlProcedureBody!: AnyRule;
	mssqlTryCastCall!: AnyRule;
	mssqlTryConvertCall!: AnyRule;
	mssqlConvertCall!: AnyRule;
	mssqlJsonObjectCall!: AnyRule;
	mssqlBeginTranStatement!: AnyRule;
	mssqlPivotClause!: AnyRule;
	mssqlUnpivotClause!: AnyRule;
	mssqlWindowClause!: AnyRule;
	mssqlCreateIndexStatement!: AnyRule;
	mssqlDeclareStatement!: AnyRule;

	public constructor() {
		super(mssqlLexer);
	}

  protected getNetezzaRelaxedNameTokens() {
    return [
      ...super.getNetezzaRelaxedNameTokens(),
      mssqlLexer.MsSqlBracketedIdentifier,
      mssqlLexer.MsSqlVariable,
      mssqlLexer.MsSqlTempTableIdentifier,
    ];
  }

  protected getNetezzaIdentifierTokens() {
    return [
      ...super.getNetezzaIdentifierTokens(),
      mssqlLexer.MsSqlTempTableIdentifier,
    ];
  }

  protected supportsTableTypeClause(): boolean {
    return false;
  }

  protected getForeignKeyActions(): readonly string[] { return ['NO ACTION', 'CASCADE', 'SET NULL', 'SET DEFAULT']; }

  protected supportsDropIfExistsBeforeTarget(): boolean {
    return true;
  }

	protected supportsEmptyQualifiedNameSegment(): boolean {
		return false;
	}

	protected supportsCommentOnColumn(): boolean {
		return false;
	}

	protected registerCreateTableDialectClauses(): void {
		// MSSQL has no Netezza DISTRIBUTE ON / ORGANIZE ON clauses.
	}

	protected registerAlterTableDialectRule(): void {
		this.OVERRIDE_RULE('alterTableStatement', () => {
			this.CONSUME(baseLexer.Alter);
			this.CONSUME(baseLexer.Table);
			this.SUBRULE(this.qualifiedName);
			this.OPTION(() => this.SUBRULE(this.alterTableAction));
		});
	}

	protected getAdditionalDropObjectAlternatives(): OrAlternative[] {
		return [];
	}

	protected getAdditionalExplainOptionAlternatives(): OrAlternative[] {
		return [];
	}

  protected getAdditionalStatementAlternatives(): OrAlternative[] {
    return [
      {
        GATE: () =>
          this.LA(1).tokenType === baseLexer.Identifier
          && this.LA(1).image.toUpperCase() === 'GO',
        ALT: () => this.CONSUME(baseLexer.Identifier),
      },
      {
        GATE: () => this.startsMsSqlCreateProcedure(),
        ALT: () => this.SUBRULE(this.createProcedureStatement),
      },
      {
        GATE: () => this.LA(1).tokenType === baseLexer.Declare,
        ALT: () => this.SUBRULE(this.mssqlDeclareStatement),
      },
    ];
  }

  private mssqlFunctionAhead(): boolean {
    let offset = 1;
    while (this.LA(offset + 1).tokenType === baseLexer.Dot) offset += 2;
    return this.LA(offset + 1).tokenType === baseLexer.LParen;
  }

  private startsMsSqlIndex(): boolean {
    if (this.LA(1).tokenType !== baseLexer.Create) {
      return false;
    }
    const second = (this.LA(2).image ?? '').replace(/^"|"$/g, '').toUpperCase();
    if (second === 'INDEX') {
      return true;
    }
    const third = (this.LA(3).image ?? '').replace(/^"|"$/g, '').toUpperCase();
    return second === 'UNIQUE' && third === 'INDEX';
  }

  private startsMsSqlCreateProcedure(): boolean {
    if (this.LA(1).tokenType !== baseLexer.Create) {
      return false;
    }
    if (
      this.LA(2).tokenType === baseLexer.Procedure
      || this.LA(2).tokenType === mssqlLexer.MsSqlProc
    ) {
      return true;
    }
    return (
      this.LA(2).tokenType === baseLexer.Or
      && this.LA(3).tokenType === baseLexer.Replace
      && (this.LA(4).tokenType === baseLexer.Procedure
        || this.LA(4).tokenType === mssqlLexer.MsSqlProc)
    );
  }

  protected registerDialectExtensions(): void {
    this.OVERRIDE_RULE('alterTableAddConstraintAction', () => {
      this.CONSUME(baseLexer.Add);
      this.OR([
        { ALT: () => this.SUBRULE(this.tableConstraintDefinition) },
        { ALT: () => this.SUBRULE(this.columnDefinition) },
      ]);
    });
    this.OVERRIDE_RULE('alterTableAlterColumnAction', () => {
      this.CONSUME(baseLexer.Alter);
      this.CONSUME(baseLexer.Column);
      this.SUBRULE(this.columnDefinition);
    });

    this.RULE('mssqlTopClause', () => {
			this.CONSUME(mssqlLexer.MsSqlTop);
			this.OR([
				{
					ALT: () => {
						this.CONSUME(baseLexer.LParen);
						this.CONSUME(baseLexer.NumberLiteral);
						this.CONSUME(baseLexer.RParen);
					},
				},
				{ ALT: () => this.CONSUME1(baseLexer.NumberLiteral) },
			]);
			this.OPTION(() => this.CONSUME(mssqlLexer.MsSqlPercent));
			this.OPTION1(() => {
				this.CONSUME(baseLexer.With);
				this.CONSUME(baseLexer.Ties);
			});
		});

		this.RULE('mssqlOutputClause', () => {
			this.CONSUME(mssqlLexer.MsSqlOutput);
			this.AT_LEAST_ONE_SEP({
				SEP: baseLexer.Comma,
				DEF: () => this.SUBRULE(this.expression),
			});
			this.OPTION(() => {
				this.CONSUME(baseLexer.Into);
				this.SUBRULE(this.qualifiedName);
			});
		});

		this.RULE('mssqlApplyClause', () => {
			this.OR([
				{ ALT: () => this.CONSUME(mssqlLexer.MsSqlCrossApply) },
				{ ALT: () => this.CONSUME(mssqlLexer.MsSqlOuterApply) },
			]);
			this.SUBRULE(this.tableSource);
		});

    this.RULE('mssqlProgramToken', () => {
      this.OR([
        { ALT: () => this.SUBRULE(this.commandTailToken) },
        { ALT: () => this.SUBRULE(this.mssqlProgramKeyword) },
      ]);
    });

    this.RULE('mssqlProgramKeyword', () => {
      this.OR(this.getTokenAlternatives(MSSQL_PROGRAM_TOKENS));
    });

    /**
     * Thin BEGIN…END block. Starts with BEGIN so the rule FIRST set is {Begin}
     * (a catch-all leading MANY would overlap every DML alternative and blow up
     * Chevrotain's self-analysis). Nested depth is not modeled in v1.
     */
    this.RULE('mssqlBeginEndUnit', () => {
      this.CONSUME(baseLexer.Begin);
      this.MANY1({
        GATE: () => this.LA(1).tokenType !== baseLexer.End,
        DEF: () => this.SUBRULE1(this.mssqlProgramToken),
      });
      this.CONSUME(baseLexer.End);
      this.OPTION1(() => {
        this.OR([
          { ALT: () => this.CONSUME(mssqlLexer.MsSqlTry) },
          { ALT: () => this.CONSUME(mssqlLexer.MsSqlCatch) },
        ]);
      });
      // `BEGIN CATCH ... END CATCH` immediately following END TRY (no
      // statement separator between the two blocks in T-SQL batches).
      this.OPTION2({
        GATE: () =>
          this.LA(1).tokenType === baseLexer.Begin
          && this.LA(2).tokenType === mssqlLexer.MsSqlCatch,
        DEF: () => {
          this.CONSUME1(baseLexer.Begin);
          this.CONSUME1(mssqlLexer.MsSqlCatch);
          this.MANY2({
            GATE: () => this.LA(1).tokenType !== baseLexer.End,
            DEF: () => this.SUBRULE2(this.mssqlProgramToken),
          });
          this.CONSUME1(baseLexer.End);
          this.CONSUME2(mssqlLexer.MsSqlCatch);
        },
      });
    });

    // VALUES as a subquery/table primary: (VALUES (1), (2)).
    this.OVERRIDE_RULE('subquery', () => {
      this.CONSUME(baseLexer.LParen);
      this.OR([
        { ALT: () => this.SUBRULE(this.selectStatement) },
        { ALT: () => this.SUBRULE(this.withStatement) },
        { ALT: () => this.SUBRULE(this.valuesClause) },
      ]);
      this.CONSUME(baseLexer.RParen);
    });

    // TRY_CONVERT(type, expr) — type-first comma form.
    this.RULE('mssqlTryConvertCall', () => {
      this.CONSUME(baseLexer.Identifier);
      this.CONSUME(baseLexer.LParen);
      this.SUBRULE(this.typeName);
      this.CONSUME(baseLexer.Comma);
      this.SUBRULE(this.expression);
      this.CONSUME(baseLexer.RParen);
    });

    // CONVERT(type, expr [, style])
    this.RULE('mssqlConvertCall', () => {
      this.CONSUME(baseLexer.Identifier); // CONVERT
      this.CONSUME(baseLexer.LParen);
      this.SUBRULE(this.typeName);
      this.CONSUME(baseLexer.Comma);
      this.SUBRULE(this.expression);
      this.OPTION(() => {
        this.CONSUME1(baseLexer.Comma);
        this.SUBRULE1(this.expression);
      });
      this.CONSUME(baseLexer.RParen);
    });

    // JSON_OBJECT(key: value | KEY key VALUE value, ...) — T-SQL colon form
    // does not lex through the generic argument grammar (no Colon token in
    // the shared lexer; MsSqlColon covers it here).
    this.RULE('mssqlJsonObjectCall', () => {
      this.CONSUME(baseLexer.Identifier); // JSON_OBJECT
      this.CONSUME(baseLexer.LParen);
      this.AT_LEAST_ONE_SEP({
        SEP: baseLexer.Comma,
        DEF: () => {
          this.OPTION({
            GATE: () => (this.LA(1).image ?? '').toUpperCase() === 'KEY',
            DEF: () => this.CONSUME1(baseLexer.Identifier), // KEY
          });
          this.SUBRULE(this.expression);
          this.OR([
            { ALT: () => this.CONSUME(mssqlLexer.MsSqlColon) },
            { ALT: () => this.CONSUME(baseLexer.Value) },
          ]);
          this.SUBRULE1(this.expression);
        },
      });
      this.CONSUME(baseLexer.RParen);
    });

    // AT TIME ZONE postfix on the cast-expression level.
    this.OVERRIDE_RULE('castExpression', () => {
      this.SUBRULE(this.primaryExpression);
      this.MANY({
        GATE: () =>
          this.LA(1).tokenType === baseLexer.DoubleColon
          || (this.LA(1).image ?? '').toUpperCase() === 'AT',
        DEF: () => {
          this.OR([
            {
              ALT: () => {
                this.CONSUME(baseLexer.DoubleColon);
                this.SUBRULE(this.typeName);
              },
            },
            {
              ALT: () => {
                this.CONSUME(baseLexer.Identifier); // AT
                this.CONSUME1(baseLexer.Identifier); // TIME
                this.CONSUME2(baseLexer.Identifier); // ZONE
                this.SUBRULE1(this.expression);
              },
            },
          ]);
        },
      });
    });

    // TRY_CAST(expr AS type) — AS form does not fit generic args.
    this.RULE('mssqlTryCastCall', () => {
      this.CONSUME(baseLexer.Identifier);
      this.CONSUME(baseLexer.LParen);
      this.SUBRULE(this.expression);
      this.CONSUME(baseLexer.As);
      this.SUBRULE(this.typeName);
      this.CONSUME(baseLexer.RParen);
    });

    this.OVERRIDE_RULE('primaryExpression', () => {
      this.OR([
        {
          GATE: () => {
            const la1 = this.LA(1);
            const la2 = this.LA(2);
            return tokenMatcher(la1, baseLexer.NumberLiteral)
              || la1.tokenType === baseLexer.BracedVariable
              || la1.tokenType === baseLexer.BracesOnlyVariable
              || la1.tokenType === baseLexer.DollarNumber
              || la1.tokenType === baseLexer.DollarIdentifier
              || la1.tokenType === baseLexer.StringLiteral
              || la1.tokenType === baseLexer.Null
              || ((la1.tokenType === baseLexer.Identifier || la1.tokenType === baseLexer.QuotedIdentifier)
                && la2.tokenType === baseLexer.StringLiteral);
          },
          ALT: () => this.SUBRULE(this.literal),
        },
        {
          GATE: () => this.LA(1).tokenType === baseLexer.IsNull && this.LA(2).tokenType === baseLexer.LParen,
          ALT: () => {
            this.CONSUME(baseLexer.IsNull);
            this.CONSUME1(baseLexer.LParen);
            this.OPTION(() => this.OR1([
              { ALT: () => this.CONSUME(baseLexer.Distinct) },
              { ALT: () => this.CONSUME(baseLexer.All) },
            ]));
            this.OPTION1(() => this.SUBRULE(this.functionArguments));
            this.CONSUME1(baseLexer.RParen);
          },
        },
        {
          GATE: () =>
            (this.LA(1).image ?? '').toUpperCase() === 'JSON_OBJECT'
            && this.LA(2).tokenType === baseLexer.LParen,
          ALT: () => this.SUBRULE(this.mssqlJsonObjectCall),
        },
        {
          GATE: () =>
            (this.LA(1).image ?? '').toUpperCase() === 'CONVERT'
            && this.LA(2).tokenType === baseLexer.LParen,
          ALT: () => this.SUBRULE(this.mssqlConvertCall),
        },
        {
          GATE: () =>
            (this.LA(1).image ?? '').toUpperCase() === 'TRY_CONVERT'
            && this.LA(2).tokenType === baseLexer.LParen,
          ALT: () => this.SUBRULE(this.mssqlTryConvertCall),
        },
        {
          GATE: () =>
            (this.LA(1).image ?? '').toUpperCase() === 'TRY_CAST'
            && this.LA(2).tokenType === baseLexer.LParen,
          ALT: () => this.SUBRULE(this.mssqlTryCastCall),
        },
        { GATE: () => this.mssqlFunctionAhead(), ALT: () => this.SUBRULE(this.functionCall) },
        { ALT: () => this.SUBRULE(this.castFunctionExpression) },
        { ALT: () => this.SUBRULE(this.extractExpression) },
        { ALT: () => this.SUBRULE(this.caseExpression) },
        { ALT: () => this.SUBRULE(this.existsExpression) },
        { ALT: () => this.SUBRULE(this.subquery) },
        { ALT: () => this.SUBRULE(this.expressionList) },
        ...this.getAdditionalPrimaryExpressionAlternatives(),
        { ALT: () => this.SUBRULE(this.columnReference) },
        { ALT: () => this.CONSUME(baseLexer.Parameter) },
      ]);
    });

    // OVER window_name in addition to OVER (...).
    this.OVERRIDE_RULE('overClause', () => {
      this.CONSUME(baseLexer.Over);
      this.OR([
        {
          ALT: () => {
            this.CONSUME(baseLexer.LParen);
            this.OPTION(() => this.SUBRULE(this.partitionByClause));
            this.OPTION1(() => this.SUBRULE(this.orderByClause));
            this.OPTION2(() => this.SUBRULE(this.windowFrameClause));
            this.CONSUME(baseLexer.RParen);
          },
        },
        { ALT: () => this.SUBRULE(this.identifier) },
      ]);
    });

    // WINDOW w AS (spec) [, ...] named analytic windows.
    this.RULE('mssqlWindowClause', () => {
      this.CONSUME(baseLexer.Identifier); // WINDOW
      this.AT_LEAST_ONE_SEP({
        SEP: baseLexer.Comma,
        DEF: () => {
          this.SUBRULE(this.identifier);
          this.CONSUME(baseLexer.As);
          this.CONSUME(baseLexer.LParen);
          this.OPTION(() => this.SUBRULE(this.partitionByClause));
          this.OPTION1(() => this.SUBRULE(this.orderByClause));
          this.OPTION2(() => this.SUBRULE(this.windowFrameClause));
          this.CONSUME(baseLexer.RParen);
        },
      });
    });

    // Table-valued functions in FROM (STRING_SPLIT, OPENJSON, GENERATE_SERIES)
    // plus OPENJSON WITH column definitions and derived column lists.
    this.OVERRIDE_RULE('tableSource', () => {
      this.OR([
        {
          GATE: () =>
            (this.LA(1).tokenType === baseLexer.Identifier
              || this.LA(1).tokenType === baseLexer.QuotedIdentifier
              || this.LA(1).tokenType === mssqlLexer.MsSqlBracketedIdentifier)
            && this.LA(2).tokenType === baseLexer.LParen,
          ALT: () => this.SUBRULE(this.functionCall),
        },
        { ALT: () => this.SUBRULE(this.subquery) },
        ...this.getAdditionalTableSourceAlternatives(),
        { ALT: () => this.SUBRULE(this.tableName) },
      ]);
      this.OPTION3({
        GATE: () => this.LA(1).tokenType === baseLexer.With && this.LA(2).tokenType === baseLexer.LParen,
        DEF: () => {
          this.CONSUME1(baseLexer.With);
          this.CONSUME2(baseLexer.LParen);
          this.AT_LEAST_ONE_SEP({
            SEP: baseLexer.Comma,
            DEF: () => {
              this.SUBRULE(this.identifier);
              this.SUBRULE(this.typeName);
              this.OPTION(() => this.SUBRULE(this.literal));
            },
          });
          this.CONSUME2(baseLexer.RParen);
        },
      });
      this.OPTION4({
        GATE: () => {
          if ((this.LA(1).image ?? '').toUpperCase() === 'WINDOW') {
            return false;
          }
          const token1 = this.LA(1).tokenType;
          const token2 = this.LA(2).tokenType;
          const token3 = this.LA(3).tokenType;
          if (token1 === baseLexer.Join || token1 === baseLexer.Natural) {
            return false;
          }
          if (
            token1 === baseLexer.Inner ||
            token1 === baseLexer.Left ||
            token1 === baseLexer.Right ||
            token1 === baseLexer.Full ||
            token1 === baseLexer.Cross
          ) {
            return token2 !== baseLexer.Join && !(token2 === baseLexer.Outer && token3 === baseLexer.Join);
          }
          return true;
        },
        DEF: () => this.SUBRULE(this.aliasOptional),
      });
      this.OPTION5({
        GATE: () => this.LA(1).tokenType === baseLexer.LParen,
        DEF: () => this.SUBRULE(this.cteColumnList),
      });
    });

    // CREATE [UNIQUE] INDEX [index] ON table (columns/expressions) [options]
    this.RULE('mssqlCreateIndexStatement', () => {
      this.CONSUME(baseLexer.Create);
      this.OPTION({
        GATE: () => (this.LA(1).image ?? '').toUpperCase() === 'UNIQUE',
        DEF: () => this.CONSUME(baseLexer.Unique),
      });
      this.CONSUME(mssqlLexer.MsSqlIndex);
      this.SUBRULE(this.identifier);
      this.CONSUME(baseLexer.On);
      this.SUBRULE(this.qualifiedName);
      this.CONSUME(baseLexer.LParen);
      this.AT_LEAST_ONE_SEP({
        SEP: baseLexer.Comma,
        DEF: () => this.SUBRULE(this.expression),
      });
      this.CONSUME(baseLexer.RParen);
      this.OPTION1(() => this.SUBRULE(this.whereClause));
      this.OPTION2(() => this.SUBRULE(this.commandTail));
    });

    // BEGIN TRANSACTION ... COMMIT|ROLLBACK [TRANSACTION] — bounded
    // program-token body between the transaction markers.
    this.RULE('mssqlBeginTranStatement', () => {
      this.CONSUME(baseLexer.Begin);
      this.CONSUME(baseLexer.Identifier); // TRANSACTION
      this.MANY({
        GATE: () =>
          this.LA(1).tokenType !== baseLexer.Commit
          && this.LA(1).tokenType !== baseLexer.Rollback,
        DEF: () => {
          this.OR([
            {
              GATE: () => this.LA(1).tokenType === baseLexer.Semicolon,
              ALT: () => this.CONSUME(baseLexer.Semicolon),
            },
            {
              GATE: () => this.LA(1).tokenType !== baseLexer.Semicolon,
              ALT: () => this.SUBRULE(this.mssqlProgramToken),
            },
          ]);
        },
      });
      this.OR1([
        { ALT: () => this.CONSUME(baseLexer.Commit) },
        { ALT: () => this.CONSUME(baseLexer.Rollback) },
      ]);
      this.OPTION(() => this.CONSUME1(baseLexer.Identifier)); // TRANSACTION
    });

    // DECLARE @var type [= expr] [, ...] — bounded program-token tail.
    this.RULE('mssqlDeclareStatement', () => {
      this.CONSUME(baseLexer.Declare);
      this.MANY({
        GATE: () => this.LA(1).tokenType !== baseLexer.Semicolon,
        DEF: () => this.SUBRULE(this.mssqlProgramToken),
      });
    });

    // Statement dispatch with CREATE INDEX ahead of the shared create-table
    // lookahead (UNIQUE lexes as its own token, INDEX as MsSqlIndex).
    this.OVERRIDE_RULE('statement', () => {
      this.OR([
        {
          GATE: () => this.startsMsSqlIndex(),
          ALT: () => this.SUBRULE(this.mssqlCreateIndexStatement),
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
            this.LA(2).tokenType === baseLexer.View ||
            (this.LA(2).tokenType === baseLexer.Materialized &&
              this.LA(3).tokenType === baseLexer.View) ||
            (this.LA(2).tokenType === baseLexer.Or &&
              this.LA(3).tokenType === baseLexer.Replace &&
              (this.LA(4).tokenType === baseLexer.View ||
                (this.LA(4).tokenType === baseLexer.Materialized &&
                  this.LA(5).tokenType === baseLexer.View))),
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
          GATE: () => this.LA(2).tokenType === baseLexer.User,
          ALT: () => this.SUBRULE(this.createUserStatement),
        },
        { ALT: () => this.SUBRULE(this.withAnyStatement) },
        {
          GATE: () =>
            this.LA(1).tokenType === baseLexer.LParen && this.LA(2).tokenType === baseLexer.Select,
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
            this.LA(1).tokenType === baseLexer.Call ||
            (this.LA(1).tokenType === baseLexer.Exec &&
              this.LA(2).tokenType !== baseLexer.Immediate) ||
            (this.LA(1).tokenType === baseLexer.Execute &&
              this.LA(2).tokenType !== baseLexer.Immediate),
          ALT: () => this.SUBRULE(this.callStatement),
        },
        { ALT: () => this.SUBRULE(this.beginStatement) },
        { ALT: () => this.SUBRULE(this.setStatement) },
      ]);
    });

    // Standalone T-SQL blocks (BEGIN…END) route through beginStatement so the
    // shared `statement` OR stays cheap to self-analyze (thin acyclic body).
    this.OVERRIDE_RULE('beginStatement', () => {
      this.OR([
        {
          GATE: () =>
            this.LA(1).tokenType === baseLexer.Begin
            && (this.LA(2).image ?? '').toUpperCase() === 'TRANSACTION',
          ALT: () => this.SUBRULE(this.mssqlBeginTranStatement),
        },
        { ALT: () => this.SUBRULE(this.mssqlBeginEndUnit) },
      ]);
    });

    this.RULE('mssqlProcedureBody', () => {
      this.OR([
        {
          GATE: () => this.LA(1).tokenType === baseLexer.Begin,
          ALT: () => this.SUBRULE(this.mssqlBeginEndUnit),
        },
        {
          ALT: () => {
            this.MANY(() => this.SUBRULE(this.mssqlProgramToken));
          },
        },
      ]);
    });

    this.OVERRIDE_RULE('identifier', () => {
      this.OR([
        { ALT: () => this.CONSUME(baseLexer.Identifier) },
        { ALT: () => this.CONSUME(baseLexer.QuotedIdentifier) },
        { ALT: () => this.CONSUME(mssqlLexer.MsSqlBracketedIdentifier) },
        { ALT: () => this.CONSUME(mssqlLexer.MsSqlVariable) },
        { ALT: () => this.CONSUME(mssqlLexer.MsSqlTempTableIdentifier) },
      ]);
    });

    this.OVERRIDE_RULE('mergeStatement', () => {
      this.CONSUME(baseLexer.Merge);
      this.OPTION(() => this.CONSUME(baseLexer.Into));
      this.SUBRULE(this.tableName);
      this.AT_LEAST_ONE(() => this.SUBRULE(this.mssqlProgramToken));
    });

    this.OVERRIDE_RULE('procedureArguments', () => {
      this.AT_LEAST_ONE_SEP({
        SEP: baseLexer.Comma,
        DEF: () => this.SUBRULE(this.procedureArgument),
      });
    });

    this.OVERRIDE_RULE('procedureArgument', () => {
      this.SUBRULE(this.identifier);
      this.OPTION(() => this.SUBRULE(this.typeName));
      this.OPTION1(() => {
        this.CONSUME(baseLexer.Equals);
        this.SUBRULE(this.expression);
      });
      this.OPTION2(() => this.CONSUME(mssqlLexer.MsSqlOutput));
    });

    this.OVERRIDE_RULE('selectClause', () => {
			this.CONSUME(baseLexer.Select);
			this.OPTION(() => this.SUBRULE(this.selectModifier));
			this.OPTION1(() => this.SUBRULE(this.mssqlTopClause));
			this.SUBRULE(this.selectList);
			this.OPTION2(() => this.SUBRULE(this.intoClause));
		});

		this.OVERRIDE_RULE('starExpression', () => {
			this.OPTION(() => {
				this.SUBRULE(this.identifier);
				this.CONSUME(baseLexer.Dot);
			});
			this.CONSUME(baseLexer.Multiply);
		});

		// No LIMIT (Netezza-only). Prefer OFFSET/FETCH.
		this.OVERRIDE_RULE('selectStatement', () => {
			this.SUBRULE(this.selectClause);
			this.OPTION(() => this.SUBRULE(this.fromClause));
			this.OPTION1(() => this.SUBRULE(this.whereClause));
			this.OPTION2(() => this.SUBRULE(this.groupByClause));
			this.OPTION3(() => this.SUBRULE(this.havingClause));
			this.OPTION9({
				GATE: () => (this.LA(1).image ?? '').toUpperCase() === 'WINDOW',
				DEF: () => this.SUBRULE(this.mssqlWindowClause),
			});
			this.OPTION4(() => this.SUBRULE(this.orderByClause));
			this.OPTION5(() => this.SUBRULE(this.offsetFetchClause));
			this.OPTION6(() => this.SUBRULE(this.fetchFirstClause));
			this.MANY(() => {
				this.SUBRULE(this.setOperation);
				this.OR7([
					{
						ALT: () => {
							this.CONSUME(baseLexer.LParen);
							this.OR8([
								{ ALT: () => this.SUBRULE1(this.withStatement) },
								{ ALT: () => this.SUBRULE1(this.selectStatement) },
							]);
							this.CONSUME(baseLexer.RParen);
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

		// PIVOT (aggregate FOR col IN (values)) — T-SQL relational operator.
		this.RULE('mssqlPivotClause', () => {
			this.CONSUME(baseLexer.Identifier); // PIVOT
			this.CONSUME(baseLexer.LParen);
			this.SUBRULE(this.expression);
			this.CONSUME(baseLexer.For);
			this.SUBRULE(this.identifier);
			this.CONSUME(baseLexer.In);
			this.CONSUME1(baseLexer.LParen);
			this.AT_LEAST_ONE_SEP({
				SEP: baseLexer.Comma,
				DEF: () => this.SUBRULE1(this.identifier),
			});
			this.CONSUME(baseLexer.RParen);
			this.CONSUME1(baseLexer.RParen);
		});

		// UNPIVOT (value FOR name IN (cols))
		this.RULE('mssqlUnpivotClause', () => {
			this.CONSUME(baseLexer.Identifier); // UNPIVOT
			this.CONSUME(baseLexer.LParen);
			this.SUBRULE(this.identifier);
			this.CONSUME(baseLexer.For);
			this.SUBRULE1(this.identifier);
			this.CONSUME(baseLexer.In);
			this.CONSUME1(baseLexer.LParen);
			this.AT_LEAST_ONE_SEP({
				SEP: baseLexer.Comma,
				DEF: () => this.SUBRULE2(this.identifier),
			});
			this.CONSUME(baseLexer.RParen);
			this.CONSUME1(baseLexer.RParen);
		});

		this.OVERRIDE_RULE('tableReference', () => {
			this.SUBRULE(this.tableSource);
			this.OPTION({
				GATE: () => (this.LA(1).image ?? '').toUpperCase() === 'PIVOT',
				DEF: () => this.SUBRULE(this.mssqlPivotClause),
			});
			this.OPTION1({
				GATE: () => (this.LA(1).image ?? '').toUpperCase() === 'UNPIVOT',
				DEF: () => this.SUBRULE(this.mssqlUnpivotClause),
			});
			// Gate mirrors tableSource's alias gate: without it, a following
			// WINDOW clause is swallowed here as a bare alias
			// (FROM t WINDOW w AS (...) failed at the window name).
			this.OPTION2({
				GATE: () => (this.LA(1).image ?? '').replace(/^"|"$/g, '').toUpperCase() !== 'WINDOW',
				DEF: () => this.SUBRULE(this.aliasOptional),
			});
			this.MANY({
				GATE: () =>
					!['WINDOW', 'WHERE', 'GROUP', 'ORDER', 'HAVING', 'UNION', 'INTERSECT', 'EXCEPT'].includes(
						(this.LA(1).image ?? '').replace(/^"|"$/g, '').toUpperCase(),
					),
				DEF: () => {
					this.OR([
						{
							GATE: () =>
								this.LA(1).tokenType === mssqlLexer.MsSqlCrossApply
								|| this.LA(1).tokenType === mssqlLexer.MsSqlOuterApply,
							ALT: () => this.SUBRULE(this.mssqlApplyClause),
						},
						{ ALT: () => this.SUBRULE(this.joinClause) },
					]);
				},
			});
		});

		this.OVERRIDE_RULE('insertStatement', () => {
			this.CONSUME(baseLexer.Insert);
			this.CONSUME(baseLexer.Into);
			this.SUBRULE(this.tableName);
			this.OPTION(() => {
				this.CONSUME(baseLexer.LParen);
				this.AT_LEAST_ONE_SEP({
					SEP: baseLexer.Comma,
					DEF: () => this.SUBRULE(this.identifier),
				});
				this.CONSUME(baseLexer.RParen);
			});
			this.OPTION1(() => this.SUBRULE(this.mssqlOutputClause));
			this.OR([
				{
					GATE: () => this.LA(1).tokenType === baseLexer.Default,
					ALT: () => {
						this.CONSUME(baseLexer.Default);
						this.CONSUME(baseLexer.Values);
					},
				},
				{ ALT: () => this.SUBRULE(this.valuesClause) },
				{ ALT: () => this.SUBRULE(this.selectStatement) },
				{ ALT: () => this.SUBRULE(this.insertWithClause) },
			]);
		});

		this.OVERRIDE_RULE('updateStatement', () => {
			this.CONSUME(baseLexer.Update);
			this.OPTION(() => this.SUBRULE(this.mssqlTopClause));
			this.SUBRULE(this.tableName);
			this.OPTION1(() => this.SUBRULE(this.aliasOptional));
			this.CONSUME(baseLexer.Set);
			this.AT_LEAST_ONE_SEP({
				SEP: baseLexer.Comma,
				DEF: () => {
					this.SUBRULE(this.updateSetItem);
				},
			});
			this.OPTION2(() => this.SUBRULE(this.mssqlOutputClause));
			this.OPTION3(() => this.SUBRULE(this.fromClause));
			this.OPTION4(() => this.SUBRULE(this.whereClause));
		});

this.OVERRIDE_RULE('deleteStatement', () => {
      this.CONSUME(baseLexer.Delete);
      this.OPTION(() => this.SUBRULE(this.mssqlTopClause));
      this.CONSUME(baseLexer.From);
      this.SUBRULE(this.tableName);
      this.OPTION1(() => this.SUBRULE(this.aliasOptional));
      this.OPTION2(() => this.SUBRULE(this.mssqlOutputClause));
      this.OPTION3(() => this.SUBRULE(this.whereClause));
    });

    this.OVERRIDE_RULE('createProcedureStatement', () => {
      this.CONSUME(baseLexer.Create);
      this.OPTION(() => {
        this.CONSUME(baseLexer.Or);
        this.CONSUME(baseLexer.Replace);
      });
      this.OR([
        { ALT: () => this.CONSUME(baseLexer.Procedure) },
        { ALT: () => this.CONSUME(mssqlLexer.MsSqlProc) },
      ]);
      this.SUBRULE(this.qualifiedName);
      this.OPTION1(() => {
        this.CONSUME(baseLexer.LParen);
        this.CONSUME(baseLexer.NumberLiteral);
        this.CONSUME(baseLexer.RParen);
      });
      this.OPTION2(() => this.SUBRULE(this.procedureArguments));
      this.OPTION3(() => {
        this.CONSUME(baseLexer.With);
      this.OR1([
        { ALT: () => this.CONSUME(mssqlLexer.MsSqlRecompile) },
          { ALT: () => this.CONSUME(mssqlLexer.MsSqlEncryption) },
          {
            ALT: () => {
              this.CONSUME(baseLexer.Execute);
              this.CONSUME(baseLexer.As);
              this.SUBRULE(this.identifier);
            },
          },
        ]);
      });
      this.OR2([
        { ALT: () => this.CONSUME1(baseLexer.As) },
        { ALT: () => this.CONSUME(baseLexer.Is) },
      ]);
      // Thin single-statement body (e.g. CREATE PROCEDURE p AS SELECT 1).
      // The body rule keeps the broad token soup out of this procedure header.
      this.SUBRULE(this.mssqlProcedureBody);
    });
  }
}

export class SqlParser extends MsSqlSqlParser {}

let parserInstance: SqlParser | undefined;

export function createSqlParserInstance(): SqlParser {
	return new SqlParser();
}

export function getSqlParserInstance(): SqlParser {
	parserInstance ??= createSqlParserInstance();
	return parserInstance;
}
