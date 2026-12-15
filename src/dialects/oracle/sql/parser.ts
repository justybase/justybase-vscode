import { tokenMatcher, type CstNode, type TokenType } from 'chevrotain';
import * as baseLexer from '../../netezza/sql/lexer';
import * as oracleLexer from './lexer';
import type { OrAlternative } from '../../../sqlParser/BaseSqlParser';
import { NetezzaSqlParser } from '../../netezza/sql/parser';

type AnyRule = () => CstNode;

const ORACLE_PROGRAM_TOKENS: TokenType[] = [
    oracleLexer.OracleConnect,
    oracleLexer.OracleBy,
    oracleLexer.OraclePrior,
    oracleLexer.OracleNocycle,
    oracleLexer.OraclePivot,
    oracleLexer.OracleUnpivot,
    oracleLexer.OracleReturning,
    oracleLexer.OraclePragma,
    oracleLexer.OracleBindVariable,
    oracleLexer.OracleAtSign,
    oracleLexer.OracleOrderSiblingsBy,
    baseLexer.Create,
    baseLexer.Or,
    baseLexer.Replace,
    baseLexer.Procedure,
    baseLexer.Declare,
    baseLexer.Begin,
    baseLexer.End,
    baseLexer.Exception,
    baseLexer.Case,
    baseLexer.When,
    baseLexer.Others,
    baseLexer.Then,
    baseLexer.Else,
    baseLexer.If,
    baseLexer.Elsif,
    baseLexer.Return,
    baseLexer.Returns,
    baseLexer.As,
    baseLexer.On,
    baseLexer.Row,
    baseLexer.Loop,
    baseLexer.While,
    baseLexer.Select,
    baseLexer.From,
    baseLexer.Where,
    baseLexer.Into,
    baseLexer.Values,
    baseLexer.Value,
    baseLexer.Update,
    baseLexer.Set,
    baseLexer.Insert,
    baseLexer.Delete,
    baseLexer.Call,
    baseLexer.Execute,
    baseLexer.Immediate,
    baseLexer.Commit,
    baseLexer.Rollback,
    baseLexer.Exit,
    baseLexer.Raise,
    baseLexer.Notice,
    baseLexer.Debug,
    baseLexer.Warning,
    baseLexer.Error,
    baseLexer.Perform,
    baseLexer.Reverse,
    baseLexer.Out,
    baseLexer.Inout,
    baseLexer.Sqlstate,
    baseLexer.Using,
    baseLexer.Is,
    baseLexer.Null,
    baseLexer.And,
    baseLexer.Not,
    baseLexer.In,
    baseLexer.For,
    baseLexer.Like,
    baseLexer.Identifier,
    baseLexer.QuotedIdentifier,
    baseLexer.NumberLiteral,
    baseLexer.StringLiteral,
    baseLexer.Equals,
    baseLexer.NotEquals,
    baseLexer.LessThan,
    baseLexer.GreaterThan,
    baseLexer.LessThanEquals,
    baseLexer.GreaterThanEquals,
    baseLexer.Assign,
    baseLexer.Plus,
    baseLexer.Minus,
    baseLexer.Multiply,
    baseLexer.Divide,
    baseLexer.Dot,
    baseLexer.Comma,
    baseLexer.Semicolon,
    baseLexer.LParen,
    baseLexer.RParen,
    // PL/SQL declaration/statement keywords that only exist as token-soup
    // content in anonymous blocks (TYPE declarations, CONSTANT, UPDATE OF
    // triggers, FETCH, MERGE in blocks, %TYPE/%ROWTYPE via Modulo).
    baseLexer.Type,
    baseLexer.Table,
    baseLexer.To,
    baseLexer.With,
    baseLexer.Lock,
    baseLexer.LabelStart,
    baseLexer.LabelEnd,
    baseLexer.Constant,
    baseLexer.Default,
    baseLexer.Of,
    baseLexer.Fetch,
    baseLexer.Merge,
    baseLexer.Modulo,
    baseLexer.Except,
    baseLexer.Intersect,
];

function tokenImage(token: { image?: string } | undefined): string {
    return (token?.image ?? '').replace(/^"|"$/g, '').toUpperCase();
}

/**
 * Oracle parser layered on the shared CST grammar.
 *
 * The common query rules remain shared so metadata-aware completion and scope
 * analysis keep their existing CST contracts. Oracle-only clauses are added as
 * explicit rules, while PL/SQL units are preserved as an offset-stable token
 * CST until their semantic visitor is applied.
 */
export class OracleSqlParser extends NetezzaSqlParser {
    oracleProgramToken!: AnyRule;
    oracleHierarchyClause!: AnyRule;
    oracleOrderSiblingsByClause!: AnyRule;
    oraclePivotClause!: AnyRule;
    oracleApplyClause!: AnyRule;
    oracleUnpivotClause!: AnyRule;
    oracleReturningClause!: AnyRule;
    oracleReturningTarget!: AnyRule;
    oraclePivotValue!: AnyRule;
    oracleUnpivotValue!: AnyRule;
    oracleHierarchyExpression!: AnyRule;
    oraclePivotExpression!: AnyRule;
    oracleNullStatement!: AnyRule;
    oracleVariableDeclarations!: AnyRule;
    oracleVariableDeclaration!: AnyRule;
    oracleDeclaration!: AnyRule;
    oracleTypeDeclaration!: AnyRule;
    oracleCursorDeclaration!: AnyRule;
    oracleSubtypeDeclaration!: AnyRule;
    oracleTypeReference!: AnyRule;
    oraclePragmaDeclaration!: AnyRule;
    oracleCursorStatement!: AnyRule;
    oracleLabelDefinition!: AnyRule;
    oracleExitStatement!: AnyRule;
    oracleContinueStatement!: AnyRule;
    oracleRaiseStatement!: AnyRule;
    oracleCaseStatement!: AnyRule;
    oracleCallStatement!: AnyRule;
    oracleSavepointStatement!: AnyRule;
    oracleRollbackToStatement!: AnyRule;
    oracleBulkCollectStatement!: AnyRule;
    oracleRecordField!: AnyRule;
    oracleProgramTokenSequence!: AnyRule;
    oracleBlockBody!: AnyRule;
    oracleBlockStatement!: AnyRule;
    oracleTokenStatement!: AnyRule;
    oracleIfStatement!: AnyRule;
    oracleElsifClause!: AnyRule;
    oracleConditionalBody!: AnyRule;
    oracleLoopStatement!: AnyRule;
    oracleWhileStatement!: AnyRule;
    oracleForStatement!: AnyRule;
    oracleForHeader!: AnyRule;
    oracleExceptionBlock!: AnyRule;
    oracleWhenClause!: AnyRule;
    oracleExceptionBody!: AnyRule;
    oracleAnonymousBlock!: AnyRule;
    oracleProcedureArgumentWithMode!: AnyRule;
    oracleProcedureArgumentWithoutMode!: AnyRule;
    oracleParameterDefault!: AnyRule;
    oraclePackageUnit!: AnyRule;
    oraclePackageMember!: AnyRule;
    oraclePackageRoutine!: AnyRule;
    oracleTriggerUnit!: AnyRule;
    oracleTriggerHeader!: AnyRule;
    oracleAddColumns!: AnyRule;
    oracleCreateIndexStatement!: AnyRule;
    oracleLockingClause!: AnyRule;
    oracleWindowClause!: AnyRule;
    oracleMergeWhenClause!: AnyRule;
    oracleModelClause!: AnyRule;
    oracleModelColumns!: AnyRule;
    oracleModelCellRef!: AnyRule;
    oracleModelPredicate!: AnyRule;
    oracleModelRule!: AnyRule;
    oracleModelExpression!: AnyRule;
    oracleModelOperand!: AnyRule;
    oracleModelFunctionCall!: AnyRule;
    oracleModelOrderBy!: AnyRule;
    oracleModelReturnClause!: AnyRule;
    oracleJsonObjectCall!: AnyRule;
    oracleListaggCall!: AnyRule;
    oracleJsonTableSource!: AnyRule;

    public constructor() {
        super(oracleLexer);
    }

    protected getAdditionalStatementAlternatives(): OrAlternative[] {
        return [
            {
                GATE: () => this.startsOracleRoutine(),
                ALT: () => this.SUBRULE(this.createProcedureStatement),
            },
            {
                GATE: () => this.startsOraclePackage(),
                ALT: () => this.SUBRULE(this.oraclePackageUnit),
            },
            {
                GATE: () => this.startsOracleTrigger(),
                ALT: () => this.SUBRULE(this.oracleTriggerUnit),
            },
            {
                GATE: () => this.startsOracleSynonym(),
                ALT: () => this.SUBRULE(this.createSynonymStatement),
            },
        ];
    }

    protected getAdditionalTableSourceAlternatives(): OrAlternative[] {
        return [
            {
                GATE: () => tokenImage(this.LA(1)) === 'JSON_TABLE' && this.LA(2).tokenType === baseLexer.LParen,
                ALT: () => this.SUBRULE(this.oracleJsonTableSource),
            },
        ];
    }

    protected getAdditionalDropObjectAlternatives(): OrAlternative[] {
        return [];
    }

    protected getAdditionalExplainOptionAlternatives(): OrAlternative[] {
        return [];
    }

    protected supportsEmptyQualifiedNameSegment(): boolean {
        return false;
    }

    protected getForeignKeyActions(event: 'DELETE' | 'UPDATE'): readonly string[] {
        return event === 'DELETE' ? ['CASCADE', 'SET NULL'] : [];
    }

    protected registerCreateTableDialectClauses(): void {
        // Oracle has no Netezza DISTRIBUTE/ORGANIZE clauses.
    }

    protected registerAlterTableDialectRule(): void {
        this.OVERRIDE_RULE("alterTableStatement", () => {
            this.CONSUME(baseLexer.Alter);
            this.CONSUME(baseLexer.Table);
            this.SUBRULE(this.qualifiedName);
            this.OPTION(() => this.OR([
                {
                    GATE: () => this.LA(1).tokenType === baseLexer.Add && this.LA(2).tokenType === baseLexer.LParen,
                    ALT: () => this.SUBRULE(this.oracleAddColumns),
                },
                { ALT: () => this.SUBRULE(this.alterTableAction) },
            ]));
        });
    }

    protected registerDialectProcedureRules(): void {
        this.RULE('oracleNullStatement', () => {
            this.CONSUME(baseLexer.Null);
        });
    }

    protected getAdditionalProcedureStatementAlternatives(): OrAlternative[] {
        return [{ ALT: () => this.SUBRULE(this.oracleNullStatement) }];
    }

    protected registerDialectExtensions(): void {
        this.RULE('oracleAddColumns', () => {
            this.CONSUME(baseLexer.Add);
            this.CONSUME(baseLexer.LParen);
            this.AT_LEAST_ONE_SEP({ SEP: baseLexer.Comma, DEF: () => this.SUBRULE(this.columnDefinition) });
            this.CONSUME(baseLexer.RParen);
        });
        this.RULE('oracleProgramToken', () => {
            this.OR(this.getTokenAlternatives(ORACLE_PROGRAM_TOKENS));
        });

        // Standalone PL/SQL anonymous blocks (BEGIN...END / DECLARE...BEGIN...END)
        // are parsed as a thin, acyclic token-soup unit. Making this rule (which the
        // shared `statement` OR reaches via `beginStatement`) structurally deep or
        // cyclic forces Chevrotain's self-analysis to blow up (40s+). CREATE
        // PROCEDURE/FUNCTION/PACKAGE/TRIGGER bodies still use the structured
        // `oracleAnonymousBlock` below (reached after an explicit header, so it stays cheap).
        this.OVERRIDE_RULE('beginStatement', () => {
            let nestedBeginDepth = 0;

            // Ungated on purpose: the label tokens enter the static lookahead
            // of the shared statement OR, which is how <<label>> BEGIN blocks
            // reach this override at all.
            this.OPTION({
                DEF: () => {
                    this.CONSUME(baseLexer.LabelStart);
                    this.SUBRULE(this.identifier);
                    this.CONSUME(baseLexer.LabelEnd);
                },
            });
            this.OPTION1({
                GATE: () => this.LA(1).tokenType === baseLexer.Declare,
                DEF: () => {
                    this.CONSUME(baseLexer.Declare);
                    this.MANY({
                        GATE: () => this.LA(1).tokenType !== baseLexer.Begin,
                        DEF: () => this.SUBRULE(this.oracleProgramToken),
                    });
                },
            });
            this.CONSUME(baseLexer.Begin);
            this.MANY1({
                GATE: () => nestedBeginDepth > 0
                    || (this.LA(1).tokenType !== baseLexer.Exception
                        && !this.isOracleOuterBlockEnd()),
                DEF: () => {
                    if (this.LA(1).tokenType === baseLexer.Begin) {
                        nestedBeginDepth += 1;
                    } else if (
                        this.LA(1).tokenType === baseLexer.End
                        && nestedBeginDepth > 0
                    ) {
                        nestedBeginDepth -= 1;
                    }
                    this.SUBRULE1(this.oracleProgramToken);
                },
            });
            this.OPTION2({
                GATE: () => this.LA(1).tokenType === baseLexer.Exception,
                DEF: () => {
                    this.CONSUME(baseLexer.Exception);
                    this.MANY2({
                        GATE: () => this.LA(1).tokenType !== baseLexer.End,
                        DEF: () => this.SUBRULE2(this.oracleProgramToken),
                    });
                },
            });
            this.CONSUME(baseLexer.End);
            this.OPTION4({
                GATE: () => this.isOracleEndLabel(this.LA(1)),
                DEF: () => {
                    this.SUBRULE1(this.identifier);
                },
            });
        });

        this.RULE('oracleProgramTokenSequence', () => {
            this.AT_LEAST_ONE(() => this.SUBRULE(this.oracleProgramToken));
        });

        this.RULE('oracleBlockBody', () => {
            this.MANY({
                GATE: () => !this.isOracleOuterBlockEnd(),
                DEF: () => this.SUBRULE(this.oracleBlockStatement),
            });
        });

        this.RULE('oracleBlockStatement', () => {
            this.OR([
                {
                    GATE: () => tokenImage(this.LA(1)) === 'IF',
                    ALT: () => this.SUBRULE(this.oracleIfStatement),
                },
                {
                    GATE: () => tokenImage(this.LA(1)) === 'LOOP',
                    ALT: () => this.SUBRULE1(this.oracleLoopStatement),
                },
                {
                    GATE: () => tokenImage(this.LA(1)) === 'WHILE',
                    ALT: () => this.SUBRULE2(this.oracleWhileStatement),
                },
                {
                    GATE: () => tokenImage(this.LA(1)) === 'FOR',
                    ALT: () => this.SUBRULE3(this.oracleForStatement),
                },
                {
                    GATE: () => this.LA(1).tokenType === baseLexer.Return,
                    ALT: () => this.SUBRULE(this.returnStatement),
                },
                {
                    GATE: () => this.LA(1).tokenType === baseLexer.Null,
                    ALT: () => this.SUBRULE(this.oracleNullStatement),
                },
                {
                    GATE: () => this.LA(1).tokenType === baseLexer.Commit,
                    ALT: () => this.SUBRULE(this.commitStatement),
                },
                {
                    GATE: () => this.LA(1).tokenType === baseLexer.Rollback
                        && tokenImage(this.LA(2)) === 'TO',
                    ALT: () => this.SUBRULE(this.oracleRollbackToStatement),
                },
                {
                    GATE: () => this.LA(1).tokenType === baseLexer.Rollback,
                    ALT: () => this.SUBRULE(this.rollbackStatement),
                },
                {
                    GATE: () => this.LA(1).tokenType === baseLexer.Begin,
                    ALT: () => this.SUBRULE(this.oracleAnonymousBlock),
                },
                {
                    GATE: () => this.LA(1).tokenType === baseLexer.Select
                        && this.isOracleBulkCollectStart(),
                    ALT: () => this.SUBRULE(this.oracleBulkCollectStatement),
                },
                {
                    GATE: () => this.LA(1).tokenType === baseLexer.Select,
                    ALT: () => this.SUBRULE(this.selectStatement),
                },
                {
                    GATE: () => this.LA(1).tokenType === baseLexer.Insert,
                    ALT: () => this.SUBRULE(this.insertStatement),
                },
                {
                    GATE: () => this.LA(1).tokenType === baseLexer.Update,
                    ALT: () => this.SUBRULE(this.updateStatement),
                },
                {
                    GATE: () => this.LA(1).tokenType === baseLexer.Delete,
                    ALT: () => this.SUBRULE(this.deleteStatement),
                },
                {
                    GATE: () => this.LA(1).tokenType === baseLexer.Call,
                    ALT: () => this.SUBRULE(this.callStatement),
                },
                {
                    GATE: () => this.LA(1).tokenType === baseLexer.Execute
                        && this.LA(2).tokenType === baseLexer.Immediate,
                    ALT: () => this.SUBRULE(this.executeImmediateStatement),
                },
                {
                    GATE: () => this.isOracleAssignmentStart(),
                    ALT: () => this.SUBRULE(this.assignmentStatement),
                },
                {
                    GATE: () => this.LA(1).tokenType === baseLexer.Case,
                    ALT: () => this.SUBRULE(this.oracleCaseStatement),
                },

                {
                    GATE: () => this.LA(1).tokenType === baseLexer.Exit,
                    ALT: () => this.SUBRULE(this.oracleExitStatement),
                },
                {
                    GATE: () => tokenImage(this.LA(1)) === 'CONTINUE',
                    ALT: () => this.SUBRULE(this.oracleContinueStatement),
                },
                {
                    GATE: () => this.LA(1).tokenType === baseLexer.Raise,
                    ALT: () => this.SUBRULE(this.oracleRaiseStatement),
                },
                {
                    GATE: () => tokenImage(this.LA(1)) === 'SAVEPOINT',
                    ALT: () => this.SUBRULE(this.oracleSavepointStatement),
                },
                {
                    GATE: () => this.LA(1).tokenType === baseLexer.Lock,
                    ALT: () => this.SUBRULE(this.lockStatement),
                },
                {
                    // Identifier-led implicit calls; statement keywords that
                    // lex as identifiers keep their own alternatives above.
                    GATE: () => this.isIdentifierLike(this.LA(1))
                        && !['GOTO', 'OPEN', 'CLOSE', 'FORALL', 'CONTINUE', 'SAVEPOINT']
                            .includes(tokenImage(this.LA(1))),
                    ALT: () => this.SUBRULE(this.oracleCallStatement),
                },
                {
                    GATE: () => ['OPEN', 'FETCH', 'CLOSE', 'GOTO', 'FORALL'].includes(tokenImage(this.LA(1))),
                    ALT: () => this.SUBRULE(this.oracleCursorStatement),
                },
                {
                    GATE: () => this.LA(1).tokenType === baseLexer.Merge,
                    ALT: () => this.SUBRULE(this.mergeStatement),
                },

                {
                    GATE: () => this.LA(1).tokenType === baseLexer.LabelStart,
                    ALT: () => this.SUBRULE(this.oracleLabelDefinition),
                },
            ]);
            this.OPTION(() => this.CONSUME(baseLexer.Semicolon));
        });

        this.RULE('oracleTokenStatement', () => {
            this.SUBRULE(this.oracleProgramToken);
        });

        // OPEN/FETCH/CLOSE for explicit cursors and GOTO <label>. The tail
        // (FOR query, INTO targets) stays a bounded program-token sequence
        // terminated by the semicolon the enclosing block statement consumes.
        this.RULE('oracleCursorStatement', () => {
            this.OR([
                {
                    GATE: () => tokenImage(this.LA(1)) === 'OPEN',
                    ALT: () => {
                        this.CONSUME(baseLexer.Identifier);
                        this.SUBRULE(this.identifier);
                        this.OPTION3({
                            GATE: () => this.LA(1).tokenType === baseLexer.LParen,
                            DEF: () => {
                                this.CONSUME(baseLexer.LParen);
                                this.OPTION2(() => this.SUBRULE(this.functionArguments));
                                this.CONSUME(baseLexer.RParen);
                            },
                        });
                        this.OPTION({
                            GATE: () => this.LA(1).tokenType === baseLexer.For,
                            DEF: () => {
                                this.CONSUME(baseLexer.For);
                                this.SUBRULE(this.selectStatement);
                            },
                        });
                    },
                },
                {
                    GATE: () => this.LA(1).tokenType === baseLexer.Fetch,
                    ALT: () => {
                        this.CONSUME(baseLexer.Fetch);
                        this.SUBRULE1(this.identifier);
                        this.CONSUME(baseLexer.Into);
                        this.AT_LEAST_ONE_SEP({
                            SEP: baseLexer.Comma,
                            DEF: () => this.SUBRULE(this.qualifiedName),
                        });
                    },
                },
                {
                    GATE: () => tokenImage(this.LA(1)) === 'CLOSE',
                    ALT: () => {
                        this.CONSUME1(baseLexer.Identifier);
                        this.SUBRULE2(this.identifier);
                    },
                },
                {
                    GATE: () => tokenImage(this.LA(1)) === 'GOTO',
                    ALT: () => {
                        this.CONSUME2(baseLexer.Identifier);
                        this.SUBRULE3(this.identifier);
                    },
                },
                {
                    GATE: () => tokenImage(this.LA(1)) === 'FORALL',
                    ALT: () => {
                        this.CONSUME3(baseLexer.Identifier);
                        this.SUBRULE4(this.identifier);
                        this.CONSUME(baseLexer.In);
                        this.MANY2({
                            GATE: () => ![baseLexer.Insert, baseLexer.Update, baseLexer.Delete, baseLexer.Merge]
                                .includes(this.LA(1).tokenType),
                            DEF: () => this.SUBRULE2(this.oracleProgramToken),
                        });
                        this.OPTION1({
                            GATE: () => tokenImage(this.LA(1)) === 'SAVE',
                            DEF: () => {
                                this.CONSUME4(baseLexer.Identifier);
                                this.CONSUME5(baseLexer.Identifier);
                            },
                        });
                        this.OR1([
                            {
                                GATE: () => this.LA(1).tokenType === baseLexer.Insert,
                                ALT: () => this.SUBRULE(this.insertStatement),
                            },
                            {
                                GATE: () => this.LA(1).tokenType === baseLexer.Update,
                                ALT: () => this.SUBRULE(this.updateStatement),
                            },
                            {
                                GATE: () => this.LA(1).tokenType === baseLexer.Delete,
                                ALT: () => this.SUBRULE(this.deleteStatement),
                            },
                            {
                                GATE: () => this.LA(1).tokenType === baseLexer.Merge,
                                ALT: () => this.SUBRULE(this.mergeStatement),
                            },
                        ]);
                    },
                },
            ]);
        });

        this.RULE('oracleLabelDefinition', () => {
            this.CONSUME(baseLexer.LabelStart);
            this.SUBRULE(this.identifier);
            this.CONSUME(baseLexer.LabelEnd);
        });

        this.RULE('oracleExitStatement', () => {
            this.CONSUME(baseLexer.Exit);
            this.OPTION({
                GATE: () => this.isIdentifierLike(this.LA(1)),
                DEF: () => this.SUBRULE(this.identifier),
            });
            this.OPTION1({
                GATE: () => this.LA(1).tokenType === baseLexer.When,
                DEF: () => {
                    this.CONSUME(baseLexer.When);
                    this.SUBRULE(this.expression);
                },
            });
        });

        this.RULE('oracleContinueStatement', () => {
            this.CONSUME(baseLexer.Identifier);
            this.OPTION({
                GATE: () => this.isIdentifierLike(this.LA(1)),
                DEF: () => this.SUBRULE(this.identifier),
            });
            this.OPTION1({
                GATE: () => this.LA(1).tokenType === baseLexer.When,
                DEF: () => {
                    this.CONSUME(baseLexer.When);
                    this.SUBRULE(this.expression);
                },
            });
        });

        this.RULE('oracleRaiseStatement', () => {
            this.CONSUME(baseLexer.Raise);
            this.OPTION({
                GATE: () => this.isIdentifierLike(this.LA(1)),
                DEF: () => this.SUBRULE(this.qualifiedName),
            });
        });

        // SELECT ... BULK COLLECT INTO is PL/SQL-only syntax the shared
        // select grammar does not model; keep the tail a bounded token
        // sequence terminated by the enclosing statement semicolon.
        this.RULE('oracleBulkCollectStatement', () => {
            this.CONSUME(baseLexer.Select);
            this.MANY({
                GATE: () => this.LA(1).tokenType !== baseLexer.Semicolon,
                DEF: () => this.SUBRULE(this.oracleProgramToken),
            });
        });

        this.RULE('oracleSavepointStatement', () => {
            this.CONSUME(baseLexer.Identifier);
            this.SUBRULE(this.identifier);
        });

        this.RULE('oracleRollbackToStatement', () => {
            this.CONSUME(baseLexer.Rollback);
            this.CONSUME(baseLexer.To);
            this.OPTION({
                GATE: () => tokenImage(this.LA(1)) === 'SAVEPOINT',
                DEF: () => this.CONSUME(baseLexer.Identifier),
            });
            this.SUBRULE(this.identifier);
        });

        this.RULE('oracleCallStatement', () => {
            this.SUBRULE(this.qualifiedName);
            this.OR([
                {
                    GATE: () => this.LA(1).tokenType === baseLexer.LParen,
                    ALT: () => {
                        this.CONSUME(baseLexer.LParen);
                        this.OPTION(() => this.SUBRULE(this.functionArguments));
                        this.CONSUME(baseLexer.RParen);
                    },
                },
                // Parameterless call: the semicolon is mandatory here so a
                // bare name cannot decompose into successive statements.
                { ALT: () => this.CONSUME(baseLexer.Semicolon) },
            ]);
        });

        this.RULE('oracleCaseStatement', () => {
            this.CONSUME(baseLexer.Case);
            this.OPTION({
                GATE: () => this.LA(1).tokenType !== baseLexer.When,
                DEF: () => this.SUBRULE(this.expression),
            });
            // Bodies reuse oracleConditionalBody (stops at WHEN/ELSE/END):
            // bespoke MANY loops here made Chevrotain self-analysis explode.
            this.AT_LEAST_ONE({
                GATE: () => this.LA(1).tokenType === baseLexer.When,
                DEF: () => {
                    this.CONSUME(baseLexer.When);
                    this.SUBRULE1(this.expression);
                    this.CONSUME(baseLexer.Then);
                    this.SUBRULE(this.oracleConditionalBody);
                },
            });
            this.OPTION1({
                GATE: () => this.LA(1).tokenType === baseLexer.Else,
                DEF: () => {
                    this.CONSUME(baseLexer.Else);
                    this.SUBRULE2(this.oracleConditionalBody);
                },
            });
            this.CONSUME(baseLexer.End);
            this.CONSUME1(baseLexer.Case);
        });

        this.RULE('oracleConditionalBody', () => {
            this.MANY({
                GATE: () => {
                    const image = tokenImage(this.LA(1));
                    return image !== 'ELSIF'
                        && image !== 'WHEN'
                        && image !== 'ELSE'
                        && this.LA(1).tokenType !== baseLexer.End;
                },
                DEF: () => this.SUBRULE(this.oracleBlockStatement),
            });
        });

        this.RULE('oracleIfStatement', () => {
            this.CONSUME(baseLexer.If);
            this.SUBRULE(this.expression);
            this.CONSUME(baseLexer.Then);
            this.SUBRULE(this.oracleConditionalBody);
            this.MANY({
                GATE: () => tokenImage(this.LA(1)) === 'ELSIF',
                DEF: () => this.SUBRULE(this.oracleElsifClause),
            });
            this.OPTION({
                GATE: () => tokenImage(this.LA(1)) === 'ELSE',
                DEF: () => {
                    this.CONSUME(baseLexer.Else);
                    this.SUBRULE1(this.oracleConditionalBody);
                },
            });
            this.CONSUME(baseLexer.End);
            this.CONSUME1(baseLexer.If);
        });

        this.RULE('oracleElsifClause', () => {
            this.CONSUME(baseLexer.Elsif);
            this.SUBRULE(this.expression);
            this.CONSUME(baseLexer.Then);
            this.SUBRULE(this.oracleConditionalBody);
        });

        this.RULE('oracleLoopStatement', () => {
            this.CONSUME(baseLexer.Loop);
            this.SUBRULE(this.oracleConditionalBody);
            this.CONSUME(baseLexer.End);
            this.CONSUME1(baseLexer.Loop);
        });

        this.RULE('oracleWhileStatement', () => {
            this.CONSUME(baseLexer.While);
            this.SUBRULE(this.expression);
            this.CONSUME(baseLexer.Loop);
            this.SUBRULE(this.oracleConditionalBody);
            this.CONSUME(baseLexer.End);
            this.CONSUME1(baseLexer.Loop);
        });

        this.RULE('oracleForStatement', () => {
            this.CONSUME(baseLexer.For);
            this.SUBRULE(this.identifier);
            this.CONSUME(baseLexer.In);
            this.SUBRULE(this.oracleForHeader);
            this.CONSUME(baseLexer.Loop);
            this.SUBRULE(this.oracleConditionalBody);
            this.CONSUME(baseLexer.End);
            this.CONSUME1(baseLexer.Loop);
        });

        this.RULE('oracleForHeader', () => {
            this.AT_LEAST_ONE({
                GATE: () => tokenImage(this.LA(1)) !== 'LOOP',
                DEF: () => this.SUBRULE(this.oracleProgramToken),
            });
        });

        this.RULE('oracleExceptionBlock', () => {
            this.CONSUME(baseLexer.Exception);
            this.AT_LEAST_ONE(() => this.SUBRULE(this.oracleWhenClause));
        });

        this.RULE('oracleWhenClause', () => {
            this.CONSUME(baseLexer.When);
            this.OR([
                { ALT: () => this.CONSUME(baseLexer.Others) },
                { ALT: () => this.SUBRULE(this.identifier) },
            ]);
            this.CONSUME(baseLexer.Then);
            this.SUBRULE(this.oracleExceptionBody);
        });

        this.RULE('oracleExceptionBody', () => {
            this.MANY({
                GATE: () => tokenImage(this.LA(1)) !== 'WHEN'
                    && this.LA(1).tokenType !== baseLexer.End,
                DEF: () => this.SUBRULE(this.oracleBlockStatement),
            });
        });

        this.RULE('oracleAnonymousBlock', () => {
            this.OPTION2({
                GATE: () => this.LA(1).tokenType === baseLexer.LabelStart,
                DEF: () => this.SUBRULE(this.oracleLabelDefinition),
            });
            this.OPTION({
                GATE: () => this.LA(1).tokenType === baseLexer.Declare,
                DEF: () => {
                    this.CONSUME(baseLexer.Declare);
                },
            });
            this.OPTION1({
                GATE: () => this.isOracleVariableDeclarationStart(),
                DEF: () => this.SUBRULE(this.oracleVariableDeclarations),
            });
            // Nested subprogram declarations follow the variable declarations
            // (PL/SQL forbids variable declarations after them).
            this.MANY({
                GATE: () => this.isOracleRoutineKeyword(this.LA(1)),
                DEF: () => {
                    this.SUBRULE(this.oraclePackageRoutine);
                    this.CONSUME(baseLexer.Semicolon);
                },
            });
            this.CONSUME(baseLexer.Begin);
            this.SUBRULE(this.oracleBlockBody);
            this.OPTION3({
                GATE: () => this.LA(1).tokenType === baseLexer.Exception,
                DEF: () => this.SUBRULE(this.oracleExceptionBlock),
            });
            this.CONSUME(baseLexer.End);
            this.OPTION4({
                GATE: () => this.isOracleEndLabel(this.LA(1)),
                DEF: () => {
                    this.SUBRULE(this.identifier);
                },
            });
        });

        this.RULE('oraclePackageUnit', () => {
            this.CONSUME(baseLexer.Create);
            this.OPTION(() => {
                this.CONSUME(baseLexer.Or);
                this.CONSUME(baseLexer.Replace);
            });
            this.CONSUME(baseLexer.Identifier);
            this.OPTION1({
                GATE: () => tokenImage(this.LA(1)) === 'BODY',
                DEF: () => this.CONSUME1(baseLexer.Identifier),
            });
            this.SUBRULE(this.qualifiedName);
            this.OR([
                { ALT: () => this.CONSUME(baseLexer.As) },
                { ALT: () => this.CONSUME(baseLexer.Is) },
            ]);
            this.MANY({
                GATE: () => !this.isOracleOuterBlockEnd() && Boolean(tokenImage(this.LA(1))),
                DEF: () => this.SUBRULE1(this.oraclePackageMember),
            });
            this.CONSUME(baseLexer.End);
            this.OPTION2({
                GATE: () => this.isOracleEndLabel(this.LA(1)),
                DEF: () => this.SUBRULE1(this.identifier),
            });
        });

        this.RULE('oraclePackageMember', () => {
            this.OR([
                {
                    GATE: () => this.isOracleRoutineKeyword(this.LA(1)),
                    ALT: () => this.SUBRULE(this.oraclePackageRoutine),
                },
                {
                    // TYPE/CURSOR/SUBTYPE/PRAGMA declarations and CONSTANT
                    // variables in a package specification.
                    GATE: () => ['TYPE', 'CURSOR', 'SUBTYPE', 'PRAGMA'].includes(tokenImage(this.LA(1)))
                        || this.LA(2).tokenType === baseLexer.Constant,
                    ALT: () => {
                        this.SUBRULE(this.oracleDeclaration);
                        this.OPTION(() => this.CONSUME(baseLexer.Semicolon));
                    },
                },
                { ALT: () => this.SUBRULE1(this.oracleProgramToken) },
            ]);
        });

        this.RULE('oraclePackageRoutine', () => {
            this.OR([
                {
                    GATE: () => tokenImage(this.LA(1)) === 'FUNCTION',
                    ALT: () => this.CONSUME(baseLexer.Identifier),
                },
                {
                    GATE: () => this.LA(1).tokenType === baseLexer.Procedure,
                    ALT: () => this.CONSUME1(baseLexer.Procedure),
                },
            ]);
            this.SUBRULE(this.qualifiedName);
            this.OPTION({
                GATE: () => this.LA(1).tokenType === baseLexer.LParen,
                DEF: () => {
                    this.CONSUME(baseLexer.LParen);
                    this.OPTION1({
                        GATE: () => this.LA(1).tokenType !== baseLexer.RParen,
                        DEF: () => this.SUBRULE(this.procedureArguments),
                    });
                    this.CONSUME(baseLexer.RParen);
                },
            });
            this.OPTION2({
                GATE: () => this.LA(1).tokenType === baseLexer.Return,
                DEF: () => this.SUBRULE1(this.procedureSignatureSpec),
            });
            this.OPTION3({
                GATE: () => this.isOracleUnitBodyIntro(this.LA(1)),
                DEF: () => {
                    this.OR1([
                        { ALT: () => this.CONSUME(baseLexer.As) },
                        { ALT: () => this.CONSUME1(baseLexer.Is) },
                    ]);
                    this.SUBRULE2(this.oracleAnonymousBlock);
                },
            });
        });

        this.RULE('oracleTriggerHeader', () => {
            this.MANY({
                GATE: () => Boolean(tokenImage(this.LA(1)))
                    && this.LA(1).tokenType !== baseLexer.Begin
                    && this.LA(1).tokenType !== baseLexer.Declare,
                DEF: () => this.SUBRULE(this.oracleProgramToken),
            });
        });

        this.RULE('oracleTriggerUnit', () => {
            this.CONSUME(baseLexer.Create);
            this.OPTION5(() => {
                this.CONSUME(baseLexer.Or);
                this.CONSUME(baseLexer.Replace);
            });
            this.CONSUME1(baseLexer.Identifier);
            this.SUBRULE(this.qualifiedName);
            this.SUBRULE(this.oracleTriggerHeader);
            this.SUBRULE(this.oracleAnonymousBlock);
        });

        this.RULE('oracleDeclaration', () => {
            this.OR([
                {
                    GATE: () => this.LA(1).tokenType === baseLexer.Type,
                    ALT: () => this.SUBRULE(this.oracleTypeDeclaration),
                },
                {
                    GATE: () => tokenImage(this.LA(1)) === 'CURSOR',
                    ALT: () => this.SUBRULE(this.oracleCursorDeclaration),
                },
                {
                    GATE: () => tokenImage(this.LA(1)) === 'SUBTYPE',
                    ALT: () => this.SUBRULE(this.oracleSubtypeDeclaration),
                },
                {
                    GATE: () => this.LA(1).tokenType === oracleLexer.OraclePragma,
                    ALT: () => this.SUBRULE(this.oraclePragmaDeclaration),
                },
                { ALT: () => this.SUBRULE(this.oracleVariableDeclaration) },
            ]);
        });

        this.RULE('oracleTypeDeclaration', () => {
            this.CONSUME(baseLexer.Type);
            this.SUBRULE(this.identifier);
            this.CONSUME(baseLexer.Is);
            this.OR1([
                {
                    GATE: () => tokenImage(this.LA(1)) === 'RECORD',
                    ALT: () => {
                        this.CONSUME(baseLexer.Identifier);
                        this.CONSUME(baseLexer.LParen);
                        this.AT_LEAST_ONE_SEP({
                            SEP: baseLexer.Comma,
                            DEF: () => this.SUBRULE(this.oracleRecordField),
                        });
                        this.CONSUME(baseLexer.RParen);
                    },
                },
                {
                    GATE: () => tokenImage(this.LA(1)) === 'TABLE',
                    ALT: () => {
                        this.CONSUME(baseLexer.Table);
                        this.CONSUME(baseLexer.Of);
                        // Element type is a bounded token sequence: the
                        // shared typeName rule is greedy over words and
                        // would swallow INDEX of INDEX BY, and multi-word
                        // types (TIMESTAMP WITH TIME ZONE, DOUBLE PRECISION)
                        // do not fit a single-identifier element rule.
                        this.MANY({
                            GATE: () => this.LA(1).tokenType !== baseLexer.Semicolon
                                && !(tokenImage(this.LA(1)) === 'INDEX' && tokenImage(this.LA(2)) === 'BY'),
                            DEF: () => this.SUBRULE(this.oracleProgramToken),
                        });
                        this.OPTION(() => {
                            this.CONSUME2(baseLexer.Identifier); // INDEX (OracleIndex token, Identifier category)
                            this.CONSUME(oracleLexer.OracleBy);
                            this.SUBRULE2(this.oracleTypeReference);
                        });
                    },
                },
                {
                    GATE: () => tokenImage(this.LA(1)) === 'VARRAY',
                    ALT: () => {
                        this.CONSUME3(baseLexer.Identifier);
                        this.CONSUME1(baseLexer.LParen);
                        this.SUBRULE(this.expression);
                        this.CONSUME1(baseLexer.RParen);
                        this.CONSUME1(baseLexer.Of);
                        this.SUBRULE3(this.oracleTypeReference);
                    },
                },
                {
                    GATE: () => tokenImage(this.LA(1)) === 'REF',
                    ALT: () => {
                        this.CONSUME4(baseLexer.Identifier);
                        this.CONSUME5(baseLexer.Identifier);
                        this.OPTION1({
                            GATE: () => this.LA(1).tokenType === baseLexer.Return,
                            DEF: () => this.SUBRULE4(this.procedureSignatureSpec),
                        });
                    },
                },
                { ALT: () => this.SUBRULE5(this.oracleTypeReference) },
            ]);
        });

        this.RULE('oracleRecordField', () => {
            this.SUBRULE(this.identifier);
            this.SUBRULE(this.oracleTypeReference);
            this.OPTION(() => {
                this.CONSUME(baseLexer.Not);
                this.CONSUME(baseLexer.Null);
            });
            this.OPTION1(() => {
                this.OR([
                    { ALT: () => this.CONSUME(baseLexer.Assign) },
                    { ALT: () => this.CONSUME(baseLexer.Default) },
                ]);
                this.SUBRULE(this.expression);
            });
        });

        this.RULE('oracleCursorDeclaration', () => {
            this.CONSUME(baseLexer.Identifier);
            this.SUBRULE(this.identifier);
            // Optional query parameters: CURSOR c(p_id NUMBER, p_name VARCHAR2 DEFAULT 'x') IS ...
            this.OPTION2({
                GATE: () => this.LA(1).tokenType === baseLexer.LParen,
                DEF: () => {
                    this.CONSUME(baseLexer.LParen);
                    this.AT_LEAST_ONE_SEP({
                        SEP: baseLexer.Comma,
                        DEF: () => {
                            this.SUBRULE1(this.identifier);
                            this.SUBRULE(this.oracleTypeReference);
                            this.OPTION3(() => {
                                this.CONSUME(baseLexer.Not);
                                this.CONSUME(baseLexer.Null);
                            });
                            this.OPTION4(() => {
                                this.OR([
                                    { ALT: () => this.CONSUME(baseLexer.Assign) },
                                    { ALT: () => this.CONSUME(baseLexer.Default) },
                                ]);
                                this.SUBRULE(this.expression);
                            });
                        },
                    });
                    this.CONSUME(baseLexer.RParen);
                },
            });
            this.OPTION({
                GATE: () => this.LA(1).tokenType === baseLexer.Return,
                DEF: () => this.SUBRULE(this.procedureSignatureSpec),
            });
            // Package-spec cursor declarations end after the RETURN type;
            // block declarations carry the query after IS.
            this.OPTION1({
                GATE: () => this.LA(1).tokenType === baseLexer.Is,
                DEF: () => {
                    this.CONSUME(baseLexer.Is);
                    this.SUBRULE(this.selectStatement);
                },
            });
        });

        this.RULE('oracleSubtypeDeclaration', () => {
            this.CONSUME(baseLexer.Identifier);
            this.SUBRULE(this.identifier);
            this.CONSUME(baseLexer.Is);
            this.SUBRULE(this.oracleTypeReference);
            this.OPTION(() => {
                this.CONSUME(baseLexer.Not);
                this.CONSUME(baseLexer.Null);
            });
        });

        this.RULE('oracleTypeReference', () => {
            this.SUBRULE(this.typeName);
            this.OPTION({
                GATE: () => this.LA(1).tokenType === baseLexer.Modulo,
                DEF: () => {
                    this.CONSUME(baseLexer.Modulo);
                    this.OR([
                        { ALT: () => this.CONSUME(baseLexer.Type) },
                        { ALT: () => this.CONSUME(baseLexer.Identifier) },
                    ]);
                },
            });
        });

        this.RULE('oraclePragmaDeclaration', () => {
            this.CONSUME(oracleLexer.OraclePragma);
            this.SUBRULE(this.identifier);
            this.OPTION({
                GATE: () => this.LA(1).tokenType === baseLexer.LParen,
                DEF: () => {
                    this.CONSUME(baseLexer.LParen);
                    this.MANY({
                        GATE: () => this.LA(1).tokenType !== baseLexer.RParen,
                        DEF: () => this.SUBRULE(this.oracleProgramToken),
                    });
                    this.CONSUME(baseLexer.RParen);
                },
            });
        });

        this.RULE('oracleVariableDeclaration', () => {
            this.OPTION(() => this.CONSUME(baseLexer.Constant));
            this.SUBRULE(this.identifier);
            // PL/SQL places CONSTANT after the name: `c CONSTANT NUMBER := 5`.
            this.OPTION1(() => this.CONSUME1(baseLexer.Constant));
            // Exception declarations (`e EXCEPTION;`) carry no type name.
            this.OR([
                {
                    GATE: () => this.LA(1).tokenType === baseLexer.Exception,
                    ALT: () => this.CONSUME(baseLexer.Exception),
                },
                { ALT: () => this.SUBRULE(this.oracleTypeReference) },
            ]);
            this.OPTION2(() => {
                this.CONSUME(baseLexer.Not);
                this.CONSUME(baseLexer.Null);
            });
            this.OPTION3(() => {
                this.OR1([
                    { ALT: () => this.CONSUME(baseLexer.Assign) },
                    { ALT: () => this.CONSUME(baseLexer.Default) },
                ]);
                this.SUBRULE(this.expression);
            });
        });

        this.RULE('oracleVariableDeclarations', () => {
            this.SUBRULE(this.oracleDeclaration);
            this.MANY(() => {
                this.CONSUME(baseLexer.Semicolon);
                this.OPTION({
                    GATE: () => this.isOracleVariableDeclarationStart(),
                    DEF: () => this.SUBRULE1(this.oracleDeclaration),
                });
            });
            this.MANY1(() => this.CONSUME1(baseLexer.Semicolon));
        });

        this.OVERRIDE_RULE('procedureArgumentMode', () => {
            this.OR([
                {
                    GATE: () => this.LA(1).tokenType === baseLexer.In
                        && tokenImage(this.LA(2)) === 'OUT',
                    ALT: () => {
                        this.CONSUME(baseLexer.In);
                        this.CONSUME(baseLexer.Out);
                    },
                },
                { ALT: () => this.CONSUME1(baseLexer.Inout) },
                { ALT: () => this.CONSUME1(baseLexer.Out) },
                { ALT: () => this.CONSUME1(baseLexer.In) },
            ]);
        });

        this.RULE('oracleParameterDefault', () => {
            this.OR([
                { ALT: () => this.CONSUME(baseLexer.Assign) },
                { ALT: () => this.CONSUME(baseLexer.Default) },
            ]);
            this.SUBRULE(this.expression);
        });

        this.RULE('oracleProcedureArgumentWithMode', () => {
            this.SUBRULE(this.identifier);
            this.SUBRULE(this.procedureArgumentMode);
            this.SUBRULE(this.typeName);
            this.OPTION(() => this.SUBRULE(this.oracleParameterDefault));
        });

        this.RULE('oracleProcedureArgumentWithoutMode', () => {
            this.SUBRULE(this.identifier);
            this.SUBRULE(this.typeName);
            this.OPTION(() => this.SUBRULE(this.oracleParameterDefault));
        });

        this.OVERRIDE_RULE('procedureArgument', () => {
            this.OR([
                {
                    GATE: () => this.isIdentifierLike(this.LA(1))
                        && this.isOracleArgumentMode(this.LA(2)),
                    ALT: () => this.SUBRULE(this.oracleProcedureArgumentWithMode),
                },
                {
                    GATE: () => this.isIdentifierLike(this.LA(1)),
                    ALT: () => this.SUBRULE1(this.oracleProcedureArgumentWithoutMode),
                },
            ]);
        });

        this.OVERRIDE_RULE('procedureArguments', () => {
            this.AT_LEAST_ONE_SEP({
                SEP: baseLexer.Comma,
                DEF: () => this.SUBRULE(this.procedureArgument),
            });
        });

        this.OVERRIDE_RULE('procedureSignatureSpec', () => {
            this.CONSUME(baseLexer.Return);
            this.SUBRULE(this.procedureReturnType);
        });

        this.OVERRIDE_RULE('procedureBlock', () => {
            this.OPTION({
                GATE: () => this.LA(1).tokenType === baseLexer.Declare,
                DEF: () => this.SUBRULE(this.procedureDeclareSection),
            });
            this.OPTION1({
                GATE: () => this.isOracleVariableDeclarationStart(),
                DEF: () => this.SUBRULE(this.oracleVariableDeclarations),
            });
            this.CONSUME(baseLexer.Begin);
            this.SUBRULE(this.procedureStatements);
            this.OPTION2(() => this.SUBRULE(this.exceptionBlock));
            this.CONSUME(baseLexer.End);
            this.OPTION3({
                GATE: () => this.isIdentifierLike(this.LA(1)),
                DEF: () => this.SUBRULE(this.identifier),
            });
        });

        this.OVERRIDE_RULE('createProcedureStatement', () => {
            this.CONSUME(baseLexer.Create);
            this.OPTION(() => {
                this.CONSUME(baseLexer.Or);
                this.CONSUME(baseLexer.Replace);
            });
            this.OR([
                {
                    GATE: () => this.LA(1).tokenType === baseLexer.Procedure,
                    ALT: () => this.CONSUME(baseLexer.Procedure),
                },
                {
                    GATE: () => tokenImage(this.LA(1)) === 'FUNCTION',
                    ALT: () => this.CONSUME1(baseLexer.Identifier),
                },
            ]);
            this.SUBRULE(this.qualifiedName);
            this.OPTION1({
                GATE: () => this.LA(1).tokenType === baseLexer.LParen,
                DEF: () => {
                    this.CONSUME(baseLexer.LParen);
                    this.OPTION2({
                        GATE: () => this.LA(1).tokenType !== baseLexer.RParen,
                        DEF: () => this.SUBRULE(this.procedureArguments),
                    });
                    this.CONSUME(baseLexer.RParen);
                },
            });
            this.OPTION3({
                GATE: () => this.LA(1).tokenType === baseLexer.Return,
                DEF: () => this.SUBRULE(this.procedureSignatureSpec),
            });
            this.OR2([
                { ALT: () => this.CONSUME(baseLexer.As) },
                { ALT: () => this.CONSUME(baseLexer.Is) },
            ]);
            this.SUBRULE2(this.oracleAnonymousBlock);
        });

        this.OVERRIDE_RULE('createSynonymStatement', () => {
            this.CONSUME(baseLexer.Create);
            this.OPTION(() => {
                this.CONSUME(baseLexer.Or);
                this.CONSUME(baseLexer.Replace);
            });
            this.CONSUME(baseLexer.Synonym);
            this.SUBRULE(this.qualifiedName);
            this.CONSUME(baseLexer.For);
            this.SUBRULE1(this.qualifiedName);
            this.OPTION1(() => this.SUBRULE(this.commandTail));
        });

        // CREATE [UNIQUE] INDEX [schema.]index ON table (columns/expressions) [tail]
        this.RULE('oracleCreateIndexStatement', () => {
            this.CONSUME(baseLexer.Create);
            this.OPTION({
                GATE: () => tokenImage(this.LA(1)) === 'UNIQUE',
                DEF: () => this.CONSUME(baseLexer.Unique), // UNIQUE
            });
            this.CONSUME(oracleLexer.OracleIndex);
            this.CONSUME2(baseLexer.Identifier);
            this.OPTION2(() => { this.CONSUME(baseLexer.Dot); this.CONSUME3(baseLexer.Identifier); });
            this.CONSUME(baseLexer.On);
            this.SUBRULE1(this.qualifiedName);
            this.CONSUME(baseLexer.LParen);
            this.AT_LEAST_ONE_SEP({
                SEP: baseLexer.Comma,
                DEF: () => this.SUBRULE(this.expression),
            });
            this.CONSUME(baseLexer.RParen);
            this.OPTION1(() => this.SUBRULE(this.commandTail));
        });

        // Statement dispatch with CREATE INDEX ahead of the shared
        // create-table lookahead (UNIQUE lexes as a plain identifier and
        // would otherwise be swallowed by tableTypeClause).
        this.OVERRIDE_RULE('statement', () => {
            this.OR([
                {
                    GATE: () => this.startsOracleIndex(),
                    ALT: () => this.SUBRULE(this.oracleCreateIndexStatement),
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

        // Structured MERGE: WHEN clauses are required (the shared tail form
        // accepted incomplete MERGE statements).
        this.OVERRIDE_RULE('mergeStatement', () => {
            this.CONSUME(baseLexer.Merge);
            this.OPTION(() => this.CONSUME(baseLexer.Into));
            this.SUBRULE(this.qualifiedName);
            this.OPTION1(() => this.SUBRULE(this.aliasOptional));
            this.CONSUME(baseLexer.Using);
            this.OR([
                {
                    ALT: () => {
                        this.CONSUME(baseLexer.LParen);
                        this.OR1([
                            { ALT: () => this.SUBRULE(this.withStatement) },
                            { ALT: () => this.SUBRULE(this.selectStatement) },
                        ]);
                        this.CONSUME(baseLexer.RParen);
                    },
                },
                { ALT: () => this.SUBRULE1(this.qualifiedName) },
            ]);
            this.OPTION2(() => this.SUBRULE1(this.aliasOptional));
            this.CONSUME(baseLexer.On);
            this.SUBRULE(this.expression);
            this.AT_LEAST_ONE(() => this.SUBRULE(this.oracleMergeWhenClause));
        });

        this.RULE('oracleMergeWhenClause', () => {
            this.CONSUME(baseLexer.When);
            this.OR([
                {
                    GATE: () => tokenImage(this.LA(1)) === 'MATCHED',
                    ALT: () => {
                        this.CONSUME(baseLexer.Identifier); // MATCHED
                        this.CONSUME(baseLexer.Then);
                        this.OR1([
                            {
                                ALT: () => {
                                    this.CONSUME(baseLexer.Update);
                                    this.CONSUME(baseLexer.Set);
                                    this.AT_LEAST_ONE_SEP({
                                        SEP: baseLexer.Comma,
                                        DEF: () => this.SUBRULE(this.updateSetItem),
                                    });
                                    this.OPTION(() => {
                                        this.CONSUME(baseLexer.Delete);
                                        this.SUBRULE(this.whereClause);
                                    });
                                },
                            },
                            {
                                ALT: () => {
                                    this.CONSUME1(baseLexer.Delete);
                                    this.OPTION2(() => this.SUBRULE1(this.whereClause));
                                },
                            },
                        ]);
                    },
                },
                {
                    ALT: () => {
                        this.CONSUME(baseLexer.Not);
                        this.CONSUME1(baseLexer.Identifier); // MATCHED
                        this.OPTION3({
                            GATE: () => tokenImage(this.LA(1)) === 'BY',
                            DEF: () => {
                                this.CONSUME(oracleLexer.OracleBy); // BY
                                this.CONSUME2(baseLexer.Identifier); // SOURCE | TARGET
                            },
                        });
                        this.CONSUME1(baseLexer.Then);
                        this.OR2([
                            {
                                ALT: () => {
                                    this.CONSUME(baseLexer.Insert);
                                    this.OPTION4(() => {
                                        this.CONSUME(baseLexer.LParen);
                                        this.AT_LEAST_ONE_SEP1({
                                            SEP: baseLexer.Comma,
                                            DEF: () => this.SUBRULE(this.columnReference),
                                        });
                                        this.CONSUME(baseLexer.RParen);
                                    });
                                    this.SUBRULE(this.valuesClause);
                                },
                            },
                            { ALT: () => this.SUBRULE(this.selectStatement) },
                            {
                                ALT: () => {
                                    this.CONSUME2(baseLexer.Delete);
                                    this.OPTION5(() => this.SUBRULE2(this.whereClause));
                                },
                            },
                        ]);
                    },
                },
            ]);
        });

        // Structured sequence options in canonical Oracle order.
        this.OVERRIDE_RULE('createSequenceStatement', () => {
            this.CONSUME(baseLexer.Create);
            this.CONSUME(baseLexer.Sequence);
            this.SUBRULE(this.qualifiedName);
            this.OPTION({
                GATE: () => tokenImage(this.LA(1)) === 'START',
                DEF: () => {
                    this.CONSUME(baseLexer.Start);
                    this.CONSUME(baseLexer.With);
                    this.SUBRULE(this.expression);
                },
            });
            this.OPTION1({
                GATE: () => tokenImage(this.LA(1)) === 'INCREMENT',
                DEF: () => {
                    this.CONSUME(baseLexer.Identifier); // INCREMENT
                    this.CONSUME(oracleLexer.OracleBy); // BY
                    this.SUBRULE1(this.expression);
                },
            });
            this.OPTION2({
                GATE: () => tokenImage(this.LA(1)) === 'MAXVALUE',
                DEF: () => {
                    this.CONSUME2(baseLexer.Identifier); // MAXVALUE
                    this.SUBRULE2(this.expression);
                },
            });
            this.OPTION3({
                GATE: () => tokenImage(this.LA(1)) === 'MINVALUE',
                DEF: () => {
                    this.CONSUME3(baseLexer.Identifier); // MINVALUE
                    this.SUBRULE3(this.expression);
                },
            });
            this.OPTION4({
                GATE: () => tokenImage(this.LA(1)) === 'CYCLE' || tokenImage(this.LA(1)) === 'NOCYCLE',
                DEF: () => this.CONSUME4(baseLexer.Identifier),
            });
            this.OPTION5({
                GATE: () => tokenImage(this.LA(1)) === 'CACHE',
                DEF: () => {
                    this.CONSUME5(baseLexer.Identifier); // CACHE
                    this.SUBRULE4(this.expression);
                },
            });
            this.OPTION6({
                GATE: () => tokenImage(this.LA(1)) === 'ORDER' || tokenImage(this.LA(1)) === 'NOORDER',
                DEF: () => this.CONSUME6(baseLexer.Identifier),
            });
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

        // AT TIME ZONE postfix on the cast-expression level.
        this.OVERRIDE_RULE('castExpression', () => {
            this.SUBRULE(this.primaryExpression);
            this.MANY({
                GATE: () => this.LA(1).tokenType === baseLexer.DoubleColon
                    || (tokenImage(this.LA(1)) === 'AT' && tokenImage(this.LA(2)) === 'TIME' && tokenImage(this.LA(3)) === 'ZONE'),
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

        this.OVERRIDE_RULE('typeName', () => {
            this.SUBRULE(this.typeNameWord);
            this.MANY({
                // Stop before JSON_TABLE column PATH '...' so the type does
                // not swallow the path keyword (same hazard as INDEX BY).
                GATE: () => !(tokenImage(this.LA(1)) === 'PATH' && tokenMatcher(this.LA(2), baseLexer.StringLiteral))
                    && (this.LA(1).tokenType === baseLexer.Identifier
                        || this.LA(1).tokenType === baseLexer.QuotedIdentifier
                        || this.LA(1).tokenType === baseLexer.To
                        || this.LA(1).tokenType === baseLexer.With),
                DEF: () => {
                    this.OR([
                        { ALT: () => this.SUBRULE2(this.typeNameWord) },
                        { ALT: () => this.CONSUME(baseLexer.With) },
                    ]);
                },
            });
            this.OPTION(() => {
                this.CONSUME(baseLexer.LParen);
                this.AT_LEAST_ONE_SEP({
                    SEP: baseLexer.Comma,
                    DEF: () => this.SUBRULE(this.typeArgument),
                });
                this.CONSUME(baseLexer.RParen);
            });
        });

        this.OVERRIDE_RULE('assignmentStatement', () => {
            this.OR([
                {
                    GATE: () => this.LA(1).tokenType === oracleLexer.OracleBindVariable,
                    ALT: () => this.CONSUME(oracleLexer.OracleBindVariable),
                },
                { ALT: () => this.SUBRULE(this.columnReference) },
            ]);
            this.OR1([
                {
                    ALT: () => {
                        this.CONSUME(baseLexer.Assign);
                        this.SUBRULE(this.expression);
                    },
                },
                {
                    ALT: () => {
                        this.CONSUME(baseLexer.Equals);
                        this.SUBRULE1(this.expression);
                    },
                },
                {
                    ALT: () => {
                        this.CONSUME(baseLexer.LParen);
                        this.OPTION(() => {
                            this.AT_LEAST_ONE_SEP({
                                SEP: baseLexer.Comma,
                                DEF: () => this.SUBRULE2(this.expression),
                            });
                        });
                        this.CONSUME(baseLexer.RParen);
                        this.OPTION1(() => {
                            this.CONSUME1(baseLexer.Assign);
                            this.SUBRULE3(this.expression);
                        });
                    },
                },
            ]);
        });

        this.OVERRIDE_RULE('primaryExpression', () => {
            this.OR([
                {
                    GATE: () => {
                        const la1 = this.LA(1);
                        const la2 = this.LA(2);
                        return la1.tokenType === baseLexer.NumberLiteral
                            || la1.tokenType === baseLexer.BracedVariable
                            || la1.tokenType === baseLexer.BracesOnlyVariable
                            || la1.tokenType === baseLexer.DollarNumber
                            || la1.tokenType === baseLexer.DollarIdentifier
                            || tokenMatcher(la1, baseLexer.StringLiteral)
                            || la1.tokenType === baseLexer.Null
                            || ((la1.tokenType === baseLexer.Identifier || la1.tokenType === baseLexer.QuotedIdentifier)
                                && tokenMatcher(la2, baseLexer.StringLiteral));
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
                    GATE: () => tokenImage(this.LA(1)) === 'JSON_OBJECT' && this.LA(2).tokenType === baseLexer.LParen,
                    ALT: () => this.SUBRULE(this.oracleJsonObjectCall),
                },
                {
                    GATE: () => tokenImage(this.LA(1)) === 'LISTAGG' && this.LA(2).tokenType === baseLexer.LParen,
                    ALT: () => this.SUBRULE(this.oracleListaggCall),
                },
                { GATE: () => this.oracleFunctionAhead(), ALT: () => this.SUBRULE(this.functionCall) },
                { ALT: () => this.SUBRULE(this.castFunctionExpression) },
                { ALT: () => this.SUBRULE(this.extractExpression) },
                { ALT: () => this.SUBRULE(this.caseExpression) },
                { ALT: () => this.SUBRULE(this.existsExpression) },
                { ALT: () => this.SUBRULE(this.subquery) },
                { ALT: () => this.SUBRULE(this.expressionList) },
                ...this.getAdditionalPrimaryExpressionAlternatives(),
                {
                    // CONNECT_BY_ROOT / CONNECT_BY_UNIQUE column prefix in hierarchical queries.
                    GATE: () => {
                        const image = tokenImage(this.LA(1));
                        return image === 'CONNECT_BY_ROOT' || image === 'CONNECT_BY_UNIQUE';
                    },
                    ALT: () => {
                        this.CONSUME(baseLexer.Identifier);
                        this.SUBRULE1(this.columnReference);
                    },
                },
                { ALT: () => this.SUBRULE(this.columnReference) },
                { ALT: () => this.CONSUME(baseLexer.Parameter) },
            ]);
        });

        this.OVERRIDE_RULE('functionCall', () => {
            this.OR1([
                { ALT: () => this.CONSUME(baseLexer.Identifier) },
                { ALT: () => this.CONSUME(baseLexer.QuotedIdentifier) },
                { ALT: () => this.CONSUME(baseLexer.Next) },
                { ALT: () => this.CONSUME(baseLexer.Replace) },
                { ALT: () => this.CONSUME(baseLexer.Random) },
                { ALT: () => this.CONSUME(baseLexer.Value) },
                { ALT: () => this.CONSUME(baseLexer.IsNull) },
            ]);
            this.MANY(() => { this.CONSUME(baseLexer.Dot); this.SUBRULE(this.identifier); });
            this.CONSUME(baseLexer.LParen);
            this.OPTION(() => {
                this.OR3([
                    { ALT: () => this.CONSUME(baseLexer.Distinct) },
                    { ALT: () => this.CONSUME(baseLexer.All) },
                ]);
            });
            this.OPTION1(() => this.SUBRULE(this.functionArguments));
            this.CONSUME(baseLexer.RParen);
            this.OPTION2(() => this.SUBRULE(this.filterClause));
            this.OPTION3(() => this.SUBRULE(this.withinGroupClause));
            this.OPTION4(() => this.SUBRULE(this.overClause));
        });

        // JSON_OBJECT([KEY] key VALUE value [, ...]) — VALUE keyword form
        // does not fit the generic function-argument grammar.
        this.RULE('oracleJsonObjectCall', () => {
            this.CONSUME(baseLexer.Identifier); // JSON_OBJECT
            this.CONSUME(baseLexer.LParen);
            this.AT_LEAST_ONE_SEP({
                SEP: baseLexer.Comma,
                DEF: () => {
                    this.OPTION({
                        GATE: () => tokenImage(this.LA(1)) === 'KEY',
                        DEF: () => this.CONSUME1(baseLexer.Key), // KEY
                    });
                    this.SUBRULE(this.expression);
                    this.CONSUME(baseLexer.Value);
                    this.SUBRULE1(this.expression);
                },
            });
            this.CONSUME(baseLexer.RParen);
        });

        // LISTAGG(measure, delimiter [ON OVERFLOW TRUNCATE|ERROR ...]) WITHIN GROUP ...
        this.RULE('oracleListaggCall', () => {
            this.CONSUME(baseLexer.Identifier); // LISTAGG
            this.CONSUME(baseLexer.LParen);
            this.OPTION6(() => {
                this.OR1([
                    { ALT: () => this.CONSUME(baseLexer.Distinct) },
                    { ALT: () => this.CONSUME(baseLexer.All) },
                ]);
            });
            this.SUBRULE(this.expression);
            this.CONSUME(baseLexer.Comma);
            this.SUBRULE1(this.expression);
            this.OPTION({
                GATE: () => tokenImage(this.LA(1)) === 'ON',
                DEF: () => {
                    this.CONSUME(baseLexer.On);
                    this.CONSUME1(baseLexer.Identifier); // OVERFLOW
                    this.OR([
                        {
                            GATE: () => tokenImage(this.LA(1)) === 'TRUNCATE',
                            ALT: () => {
                                this.CONSUME2(baseLexer.Truncate); // TRUNCATE
                                this.OPTION1(() => this.SUBRULE(this.literal));
                                this.OPTION2(() => {
                                    this.OR2([
                                        { ALT: () => this.CONSUME(baseLexer.With) },
                                        { ALT: () => this.CONSUME3(baseLexer.Identifier) }, // WITHOUT
                                    ]);
                                    this.OPTION3(() => this.CONSUME4(baseLexer.Identifier)); // COUNT
                                });
                            },
                        },
                        {
                            GATE: () => tokenImage(this.LA(1)) === 'ERROR',
                            ALT: () => this.CONSUME5(baseLexer.Identifier), // ERROR
                        },
                    ]);
                },
            });
            this.CONSUME(baseLexer.RParen);
            this.OPTION4(() => this.SUBRULE(this.withinGroupClause));
            this.OPTION5(() => this.SUBRULE(this.overClause));
        });

        // JSON_TABLE(json, path COLUMNS (name type [PATH '...'] [, ...])) table source.
        this.RULE('oracleJsonTableSource', () => {
            this.CONSUME(baseLexer.Identifier); // JSON_TABLE
            this.CONSUME(baseLexer.LParen);
            this.SUBRULE(this.expression);
            this.CONSUME(baseLexer.Comma);
            this.SUBRULE1(this.expression);
            this.CONSUME1(baseLexer.Identifier); // COLUMNS
            this.CONSUME1(baseLexer.LParen);
            this.AT_LEAST_ONE_SEP({
                SEP: baseLexer.Comma,
                DEF: () => {
                    this.SUBRULE(this.identifier);
                    this.SUBRULE(this.typeName);
                    this.OPTION({
                        GATE: () => tokenImage(this.LA(1)) === 'PATH',
                        DEF: () => {
                            this.CONSUME2(baseLexer.Identifier); // PATH
                            this.SUBRULE2(this.literal);
                        },
                    });
                    this.OPTION1({
                        GATE: () => tokenImage(this.LA(1)) === 'DEFAULT' || tokenImage(this.LA(1)) === 'ERROR',
                        DEF: () => {
                            this.CONSUME3(baseLexer.Identifier);
                            this.OPTION2(() => this.SUBRULE3(this.literal));
                        },
                    });
                },
            });
            this.CONSUME(baseLexer.RParen);
            this.CONSUME1(baseLexer.RParen);
        });

        // MODEL clause (bounded skeleton): PARTITION/DIMENSION/MEASURES lists
        // are expression lists; RULES cells are program-token sequences up to
        // a top-level comma or the closing paren. Cell-reference operators
        // (+=, -=, ...) and ordering inside rules stay token-soup by design.
        this.RULE('oracleModelReturnClause', () => {
            this.CONSUME(baseLexer.Return);
            this.OR([
                {
                    ALT: () => {
                        this.CONSUME(baseLexer.All);
                        this.OPTION(() => this.CONSUME(baseLexer.Rows));
                    },
                },
                {
                    ALT: () => {
                        this.CONSUME(baseLexer.Identifier); // UPDATED
                        this.OPTION1(() => this.CONSUME1(baseLexer.Rows));
                    },
                },
            ]);
        });

        // DIMENSION BY (...) MEASURES (...) — shared by main and reference models.
        this.RULE('oracleModelColumns', () => {
            this.CONSUME(baseLexer.Identifier); // DIMENSION
            this.CONSUME(oracleLexer.OracleBy);
            this.CONSUME(baseLexer.LParen);
            this.AT_LEAST_ONE_SEP({
                SEP: baseLexer.Comma,
                DEF: () => {
                    // unaryExpression (not additive) keeps lookahead paths
                    // through the entry list shallow; dimension/measure
                    // entries are names, calls or literals in practice.
                    this.SUBRULE(this.unaryExpression);
                    this.OPTION({
                        GATE: () => this.LA(1).tokenType === baseLexer.As
                            || !['MEASURES', 'RULES', 'RETURN', 'UNIQUE', 'IGNORE', 'REFERENCE'].includes(tokenImage(this.LA(1))),
                        DEF: () => this.SUBRULE(this.aliasOptional),
                    });
                },
            });
            this.CONSUME(baseLexer.RParen);
            this.CONSUME1(baseLexer.Identifier); // MEASURES (no BY in Oracle syntax)
            this.CONSUME1(baseLexer.LParen);
            this.AT_LEAST_ONE_SEP1({
                SEP: baseLexer.Comma,
                DEF: () => {
                    this.SUBRULE1(this.unaryExpression);
                    this.OPTION1({
                        GATE: () => this.LA(1).tokenType === baseLexer.As
                            || !['RULES', 'RETURN', 'UNIQUE', 'IGNORE'].includes(tokenImage(this.LA(1))),
                        DEF: () => this.SUBRULE1(this.aliasOptional),
                    });
                },
            });
            this.CONSUME1(baseLexer.RParen);
        });

        // Cell predicate: dim = expr | dim IN (...) | dim BETWEEN a AND b | dim IS ANY,
        // combined with AND.
        this.RULE('oracleModelPredicate', () => {
            this.AT_LEAST_ONE_SEP({
                SEP: baseLexer.And,
                DEF: () => {
                    this.OR([
                        {
                            GATE: () =>
                                (this.LA(1).tokenType === baseLexer.Identifier
                                    || this.LA(1).tokenType === baseLexer.QuotedIdentifier)
                                && (this.LA(2).tokenType === baseLexer.Equals
                                    || this.LA(2).tokenType === baseLexer.In
                                    || this.LA(2).tokenType === baseLexer.Between
                                    || this.LA(2).tokenType === baseLexer.Is),
                            ALT: () => {
                                this.SUBRULE(this.identifier);
                                this.OR1([
                                    {
                                        ALT: () => {
                                            this.CONSUME(baseLexer.Is);
                                            this.CONSUME(baseLexer.Any);
                                        },
                                    },
                                    {
                                        ALT: () => {
                                            this.CONSUME(baseLexer.Equals);
                                            this.SUBRULE(this.additiveExpression);
                                        },
                                    },
                                    {
                                        ALT: () => {
                                            this.CONSUME(baseLexer.In);
                                            this.CONSUME(baseLexer.LParen);
                                            this.AT_LEAST_ONE_SEP1({
                                                SEP: baseLexer.Comma,
                                                DEF: () => this.SUBRULE1(this.additiveExpression),
                                            });
                                            this.CONSUME(baseLexer.RParen);
                                        },
                                    },
                                    {
                                        ALT: () => {
                                            this.CONSUME(baseLexer.Between);
                                            this.SUBRULE2(this.additiveExpression);
                                            this.CONSUME(baseLexer.And);
                                            this.SUBRULE3(this.additiveExpression);
                                        },
                                    },
                                ]);
                            },
                        },
                        // Positional cell predicate, e.g. val[1].
                        { ALT: () => this.SUBRULE4(this.additiveExpression) },
                    ]);
                },
            });
        });

        // measure-or-dimension reference with optional [predicate] addressing.
        this.RULE('oracleModelCellRef', () => {
            this.SUBRULE(this.identifier);
            this.OPTION(() => {
                this.CONSUME(baseLexer.Dot);
                this.SUBRULE1(this.identifier);
            });
            this.OPTION1(() => {
                this.CONSUME(baseLexer.LBracket);
                this.SUBRULE(this.oracleModelPredicate);
                this.CONSUME(baseLexer.RBracket);
            });
        });

        // measure[pred] [ORDER BY ...] = expr — Oracle MODEL assignment is
        // plain '=' only (live-verified: '+=' fails with ORA-00927).
        this.RULE('oracleModelRule', () => {
            this.SUBRULE(this.oracleModelCellRef);
            this.OPTION(() => this.SUBRULE(this.oracleModelOrderBy));
            // Symbolic form (ORDER BY dim = expr) has no separate
            // assignment '='; plain form is measure[pred] = expr.
            this.OPTION1(() => {
                this.CONSUME(baseLexer.Equals);
                this.SUBRULE(this.oracleModelExpression);
            });
        });

        // Symbolic referencing: measure[pred IS ANY] ORDER BY dim = expr
        // (live-verified on 23ai). This replaces a generic orderByClause,
        // whose items cannot carry cell references on the RHS.
        this.RULE('oracleModelOrderBy', () => {
            this.CONSUME(baseLexer.OrderBy);
            this.SUBRULE(this.identifier);
            this.CONSUME(baseLexer.Equals);
            this.SUBRULE(this.oracleModelExpression);
        });

        // Function call whose arguments are MODEL expressions, so cell
        // references may appear inside calls: ABS(val[id = 2]),
        // ROUND(val[id = 2] + 0.6), PRESENTV(val[id = 2], 99, 0), CV(id).
        // Reached only through the gated OPTIONs in oracleModelExpression
        // (gate scans the call's top-level arguments for a '['), never from
        // primaryExpression — see the cycle note there.
        this.RULE('oracleModelFunctionCall', () => {
            this.OR([
                { ALT: () => this.CONSUME(baseLexer.Identifier) },
                { ALT: () => this.CONSUME(baseLexer.QuotedIdentifier) },
            ]);
            this.OPTION(() => {
                this.CONSUME(baseLexer.Dot);
                this.SUBRULE(this.identifier);
            });
            this.CONSUME(baseLexer.LParen);
            this.AT_LEAST_ONE_SEP({
                SEP: baseLexer.Comma,
                DEF: () => this.SUBRULE(this.oracleModelExpression),
            });
            this.CONSUME(baseLexer.RParen);
        });

        // RHS of a MODEL rule: an additive chain whose primaries may be
        // cell references. Deliberately separate from primaryExpression —
        // referencing oracleModelCellRef from primaryExpression creates a
        // lookahead cycle (primary -> cellRef -> predicate -> expression
        // -> primary) that makes Chevrotain self-analysis hang.
        // One MODEL RHS operand: optional unary sign, then a cell
        // reference, a function call with cell arguments, or a plain
        // unaryExpression primary. Factored into its own rule so
        // Chevrotain analyzes these gated decisions once instead of at
        // every operand position -- measured ~150 ms of construction
        // budget for the inlined version. Gated OPTIONs (not an OR) keep
        // lookahead path expansion out of the predicate/cell grammar;
        // exclusivity is kept by the operator-exclusion gate on the
        // fallback: after a cell/function operand is consumed the next
        // token is an operator (or ')'/','), never an operand start, so
        // the fallback cannot re-fire there. The fallback is
        // unaryExpression (a single primary), not additiveExpression:
        // additive would greedily consume the rest of the chain
        // including later cell-bearing calls (CV(id) + ABS(val[...]))
        // and fail at the '['. oracleModelExpression owns the operators.
        this.RULE('oracleModelOperand', () => {
            const cellRefAhead = () =>
                (this.LA(1).tokenType === baseLexer.Identifier || this.LA(1).tokenType === baseLexer.QuotedIdentifier)
                && (this.LA(2).tokenType === baseLexer.LBracket
                    || (this.LA(2).tokenType === baseLexer.Dot && this.LA(4).tokenType === baseLexer.LBracket));
            // True when a function call's top-level arguments contain a cell
            // reference, e.g. ABS(val[id = 2]) or ROUND(val[id = 2] + 0.6).
            // Bounded scan (60 tokens) over LA(n); commas at depth 0 move to
            // the next argument, the matching ')' ends the search.
            const modelFunctionAhead = () => {
                if (this.LA(1).tokenType !== baseLexer.Identifier && this.LA(1).tokenType !== baseLexer.QuotedIdentifier) {
                    return false;
                }
                // CV(dim) carries no cell bracket; route it through the
                // MODEL function rule so the visitor can check its argument.
                if (tokenImage(this.LA(1)) === 'CV' && this.LA(2).tokenType === baseLexer.LParen) {
                    return true;
                }
                let argsStart: number;
                if (this.LA(2).tokenType === baseLexer.LParen) {
                    argsStart = 3;
                } else if (this.LA(2).tokenType === baseLexer.Dot && this.LA(4).tokenType === baseLexer.LParen) {
                    argsStart = 5;
                } else {
                    return false;
                }
                let depth = 0;
                for (let offset = argsStart; offset <= argsStart + 60; offset += 1) {
                    const token = this.LA(offset);
                    if (!token?.tokenType || token.tokenType.name === 'EOF') {
                        return false;
                    }
                    if (token.tokenType === baseLexer.LParen) {
                        depth += 1;
                    } else if (token.tokenType === baseLexer.RParen) {
                        if (depth <= 1) {
                            return false;
                        }
                        depth -= 1;
                    } else if (token.tokenType === baseLexer.LBracket && depth <= 1) {
                        return true;
                    } else if (token.tokenType === baseLexer.Semicolon) {
                        return false;
                    }
                }
                return false;
            };
            const operatorAhead = () =>
                this.LA(1).tokenType === baseLexer.Plus
                || this.LA(1).tokenType === baseLexer.Minus
                || this.LA(1).tokenType === baseLexer.Multiply
                || this.LA(1).tokenType === baseLexer.Divide;
            this.OPTION({
                GATE: () => this.LA(1).tokenType === baseLexer.Plus || this.LA(1).tokenType === baseLexer.Minus,
                DEF: () => this.OR([
                    { ALT: () => this.CONSUME(baseLexer.Plus) },
                    { ALT: () => this.CONSUME(baseLexer.Minus) },
                ]),
            });
            this.OPTION1({
                GATE: cellRefAhead,
                DEF: () => this.SUBRULE(this.oracleModelCellRef),
            });
            this.OPTION2({
                GATE: () => !cellRefAhead() && modelFunctionAhead(),
                DEF: () => this.SUBRULE1(this.oracleModelFunctionCall),
            });
            this.OPTION3({
                GATE: () => !cellRefAhead() && !modelFunctionAhead() && !operatorAhead(),
                DEF: () => this.SUBRULE2(this.unaryExpression),
            });
        });

        this.RULE('oracleModelExpression', () => {
            this.SUBRULE(this.oracleModelOperand);
            this.MANY(() => {
                this.OR1([
                    { ALT: () => this.CONSUME(baseLexer.Plus) },
                    { ALT: () => this.CONSUME(baseLexer.Minus) },
                    { ALT: () => this.CONSUME(baseLexer.Multiply) },
                    { ALT: () => this.CONSUME(baseLexer.Divide) },
                ]);
                this.SUBRULE1(this.oracleModelOperand);
            });
        });

        this.RULE('oracleModelClause', () => {
            this.CONSUME(baseLexer.Identifier); // MODEL
            this.OPTION({
                GATE: () => this.LA(1).tokenType === baseLexer.PartitionBy,
                DEF: () => {
                    this.CONSUME(baseLexer.PartitionBy);
                    this.CONSUME(baseLexer.LParen);
                    this.AT_LEAST_ONE_SEP({
                        SEP: baseLexer.Comma,
                        DEF: () => this.SUBRULE(this.unaryExpression),
                    });
                    this.CONSUME(baseLexer.RParen);
                },
            });
            // RETURN ALL|UPDATED [ROWS] may also precede DIMENSION BY.
            this.MANY({
                GATE: () => tokenImage(this.LA(1)) === 'RETURN',
                DEF: () => this.SUBRULE(this.oracleModelReturnClause),
            });
            // REFERENCE models precede the main model columns.
            this.MANY1({
                GATE: () => tokenImage(this.LA(1)) === 'REFERENCE',
                DEF: () => {
                    this.CONSUME1(baseLexer.Identifier); // REFERENCE
                    this.SUBRULE(this.identifier);
                    this.CONSUME(baseLexer.On);
                    this.SUBRULE(this.subquery);
                    this.SUBRULE(this.oracleModelColumns);
                },
            });
            this.SUBRULE1(this.oracleModelColumns);
            // Trailing MODEL options in canonical order (IGNORE NAV, RETURN,
            // UNIQUE, RULES): sequential gated OPTIONs instead of a
            // predicated OR (lookahead over Identifier-first alternatives is
            // ambiguous for the MANY form).
            this.OPTION1({
                GATE: () => tokenImage(this.LA(1)) === 'IGNORE',
                DEF: () => {
                    this.CONSUME2(baseLexer.Identifier); // IGNORE
                    this.OPTION2(() => this.CONSUME3(baseLexer.Identifier)); // NAV
                },
            });
            this.OPTION3({
                GATE: () => tokenImage(this.LA(1)) === 'RETURN',
                DEF: () => this.SUBRULE1(this.oracleModelReturnClause),
            });
            this.OPTION4({
                GATE: () => tokenImage(this.LA(1)) === 'UNIQUE',
                DEF: () => {
                    this.CONSUME4(baseLexer.Identifier); // UNIQUE
                    this.MANY2({
                        GATE: () => ['DIMENSION', 'BOTH'].includes(tokenImage(this.LA(1))),
                        DEF: () => this.CONSUME5(baseLexer.Identifier),
                    });
                },
            });
            this.OPTION5({
                GATE: () => tokenImage(this.LA(1)) === 'RULES',
                DEF: () => {
                    this.CONSUME6(baseLexer.Identifier); // RULES
                    this.MANY3({
                        GATE: () => ['UPDATE', 'UPSERT', 'ALL', 'AUTOMATIC', 'SEQUENTIAL', 'ORDER', 'IGNORE', 'NAV'].includes(tokenImage(this.LA(1))),
                        DEF: () => this.OR([
                            { ALT: () => this.CONSUME(baseLexer.Update) },
                            { ALT: () => this.CONSUME(baseLexer.All) },
                            { ALT: () => this.CONSUME7(baseLexer.Identifier) },
                        ]),
                    });
                    this.OPTION6({
                        GATE: () => tokenImage(this.LA(1)) === 'ITERATE',
                        DEF: () => {
                            this.CONSUME8(baseLexer.Identifier); // ITERATE
                            this.SUBRULE1(this.unaryExpression);
                            this.CONSUME9(baseLexer.Identifier); // UNTIL
                            this.CONSUME1(baseLexer.LParen);
                            this.SUBRULE2(this.oracleModelExpression);
                            this.OPTION7(() => {
                                this.OR2([
                                    { ALT: () => this.CONSUME6(baseLexer.Equals) },
                                    { ALT: () => this.CONSUME7(baseLexer.NotEquals) },
                                    { ALT: () => this.CONSUME8(baseLexer.LessThan) },
                                    { ALT: () => this.CONSUME9(baseLexer.GreaterThan) },
                                    { ALT: () => this.CONSUME(baseLexer.LessThanEquals) },
                                    { ALT: () => this.CONSUME1(baseLexer.GreaterThanEquals) },
                                ]);
                                this.SUBRULE3(this.oracleModelExpression);
                            });
                            this.CONSUME1(baseLexer.RParen);
                        },
                    });
                    this.CONSUME2(baseLexer.LParen);
                    this.AT_LEAST_ONE_SEP1({
                        SEP: baseLexer.Comma,
                        DEF: () => this.SUBRULE(this.oracleModelRule),
                    });
                    this.CONSUME2(baseLexer.RParen);
                },
            });
        });

        // WINDOW w AS (spec) [, ...] named analytic window definitions.
        this.RULE('oracleWindowClause', () => {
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

        // FOR UPDATE [OF column [, ...]] [NOWAIT | SKIP LOCKED]
        this.RULE('oracleLockingClause', () => {
            this.CONSUME(baseLexer.For);
            this.CONSUME(baseLexer.Update);
            this.OPTION(() => {
                this.CONSUME(baseLexer.Of);
                this.AT_LEAST_ONE_SEP({
                    SEP: baseLexer.Comma,
                    DEF: () => this.SUBRULE(this.columnReference),
                });
            });
            this.OPTION1(() => {
                this.OR1([
                    {
                        GATE: () => tokenImage(this.LA(1)) === 'NOWAIT',
                        ALT: () => this.CONSUME(baseLexer.Identifier), // NOWAIT
                    },
                    {
                        GATE: () => tokenImage(this.LA(1)) === 'SKIP',
                        ALT: () => {
                            this.CONSUME1(baseLexer.Identifier); // SKIP
                            this.CONSUME2(baseLexer.Identifier); // LOCKED
                        },
                    },
                ]);
            });
        });

        this.RULE('oracleHierarchyClause', () => {
            this.OR([
                {
                    ALT: () => {
                        this.CONSUME(baseLexer.Start);
                        this.CONSUME(baseLexer.With);
                        this.SUBRULE(this.expression);
                        this.CONSUME(oracleLexer.OracleConnect);
                        this.CONSUME(oracleLexer.OracleBy);
                        this.OPTION(() => this.CONSUME(oracleLexer.OracleNocycle));
                        this.SUBRULE1(this.oracleHierarchyExpression);
                    },
                },
                {
                    ALT: () => {
                        this.CONSUME1(oracleLexer.OracleConnect);
                        this.CONSUME1(oracleLexer.OracleBy);
                        this.OPTION1(() => this.CONSUME1(oracleLexer.OracleNocycle));
                        this.SUBRULE2(this.oracleHierarchyExpression);
                        this.OPTION2(() => {
                            this.CONSUME1(baseLexer.Start);
                            this.CONSUME1(baseLexer.With);
                            this.SUBRULE3(this.expression);
                        });
                    },
                },
            ]);
        });

        this.RULE('oracleOrderSiblingsByClause', () => {
            this.CONSUME(oracleLexer.OracleOrderSiblingsBy);
            this.AT_LEAST_ONE_SEP({
                SEP: baseLexer.Comma,
                DEF: () => this.SUBRULE(this.orderByItem),
            });
        });

        this.RULE('oracleHierarchyExpression', () => {
            this.OPTION(() => this.CONSUME(oracleLexer.OraclePrior));
            this.SUBRULE(this.expression);
        });

        this.RULE('oraclePivotExpression', () => {
            this.SUBRULE(this.additiveExpression);
        });

        this.RULE('oraclePivotClause', () => {
            this.CONSUME(oracleLexer.OraclePivot);
            this.CONSUME(baseLexer.LParen);
            this.SUBRULE(this.oraclePivotExpression);
            this.CONSUME(baseLexer.For);
            this.SUBRULE1(this.oraclePivotExpression);
            this.CONSUME(baseLexer.In);
            this.CONSUME1(baseLexer.LParen);
            this.AT_LEAST_ONE_SEP({
                SEP: baseLexer.Comma,
                DEF: () => this.SUBRULE2(this.oraclePivotValue),
            });
            this.CONSUME1(baseLexer.RParen);
            this.CONSUME2(baseLexer.RParen);
        });

        this.RULE('oracleUnpivotClause', () => {
            this.CONSUME(oracleLexer.OracleUnpivot);
            this.CONSUME(baseLexer.LParen);
            this.SUBRULE(this.oraclePivotExpression);
            this.CONSUME(baseLexer.For);
            this.SUBRULE1(this.oraclePivotExpression);
            this.CONSUME(baseLexer.In);
            this.CONSUME1(baseLexer.LParen);
            this.AT_LEAST_ONE_SEP({
                SEP: baseLexer.Comma,
                DEF: () => this.SUBRULE2(this.oracleUnpivotValue),
            });
            this.CONSUME1(baseLexer.RParen);
            this.CONSUME2(baseLexer.RParen);
        });

        this.RULE('oraclePivotValue', () => {
            this.SUBRULE(this.expression);
            this.OPTION(() => {
                this.CONSUME(baseLexer.As);
                this.SUBRULE(this.identifier);
            });
        });

        this.RULE('oracleUnpivotValue', () => {
            this.SUBRULE(this.expression);
            this.OPTION(() => {
                this.CONSUME(baseLexer.As);
                this.SUBRULE(this.identifier);
            });
        });

        this.RULE('oracleReturningTarget', () => {
            this.OR([
                { ALT: () => this.CONSUME(oracleLexer.OracleBindVariable) },
                { ALT: () => this.SUBRULE(this.identifier) },
            ]);
        });

        this.RULE('oracleReturningClause', () => {
            this.CONSUME(oracleLexer.OracleReturning);
            this.AT_LEAST_ONE_SEP({
                SEP: baseLexer.Comma,
                DEF: () => this.SUBRULE(this.expression),
            });
            this.CONSUME(baseLexer.Into);
            this.AT_LEAST_ONE_SEP1({
                SEP: baseLexer.Comma,
                DEF: () => this.SUBRULE(this.oracleReturningTarget),
            });
        });

        this.OVERRIDE_RULE('selectStatement', () => {
            this.SUBRULE(this.selectClause);
            this.OPTION(() => this.SUBRULE(this.fromClause));
            this.OPTION1(() => this.SUBRULE(this.whereClause));
            this.OPTION2(() => this.SUBRULE(this.oracleHierarchyClause));
            this.OPTION3(() => this.SUBRULE(this.oracleOrderSiblingsByClause));
            this.OPTION4(() => this.SUBRULE(this.groupByClause));
            this.OPTION5(() => this.SUBRULE(this.havingClause));
            this.MANY2({
                GATE: () => tokenImage(this.LA(1)) === 'WINDOW',
                DEF: () => this.SUBRULE(this.oracleWindowClause),
            });
            this.MANY3({
                GATE: () => tokenImage(this.LA(1)) === 'MODEL',
                DEF: () => this.SUBRULE(this.oracleModelClause),
            });
            this.OPTION6(() => this.SUBRULE(this.orderByClause));
            this.OPTION7(() => this.SUBRULE(this.fetchFirstClause));
            this.OPTION8(() => this.SUBRULE(this.offsetFetchClause));
            this.OPTION9(() => this.SUBRULE(this.oracleLockingClause));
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

        this.OVERRIDE_RULE('cteDefinition', () => {
            this.SUBRULE(this.identifier);
            this.OPTION(() => this.SUBRULE(this.cteColumnList));
            this.CONSUME(baseLexer.As);
            this.OPTION1(() => this.CONSUME(baseLexer.All));
            this.CONSUME(baseLexer.LParen);
            this.OR([
                { ALT: () => this.SUBRULE(this.withStatement) },
                { ALT: () => this.SUBRULE(this.selectStatement) },
            ]);
            this.CONSUME(baseLexer.RParen);
        });

        this.OVERRIDE_RULE('tableSource', () => {
            // LATERAL prefix on a derived table: ..., LATERAL (SELECT ...) l
            this.OPTION3({
                GATE: () => tokenImage(this.LA(1)) === 'LATERAL' && this.LA(2).tokenType === baseLexer.LParen,
                DEF: () => this.CONSUME(baseLexer.Identifier), // LATERAL
            });
            this.OR([
                { ALT: () => this.SUBRULE(this.subquery) },
                ...this.getAdditionalTableSourceAlternatives(),
                { ALT: () => this.SUBRULE(this.tableName) },
            ]);
            this.OPTION(() => {
                this.OR1([
                    { ALT: () => this.SUBRULE(this.oraclePivotClause) },
                    { ALT: () => this.SUBRULE(this.oracleUnpivotClause) },
                ]);
            });
            this.OPTION1({
                GATE: () => this.LA(1).tokenType === oracleLexer.OracleAtSign,
                DEF: () => {
                    this.CONSUME(oracleLexer.OracleAtSign);
                    this.SUBRULE(this.qualifiedName);
                },
            });
            this.OPTION2({
                GATE: () => !this.startsJoinOrClause(),
                DEF: () => this.SUBRULE(this.aliasOptional),
            });
        });

        // CROSS APPLY / OUTER APPLY <tableSource> (Oracle 12c+).
        this.RULE('oracleApplyClause', () => {
            this.OR([
                {
                    ALT: () => {
                        this.CONSUME(baseLexer.Cross);
                        this.CONSUME(baseLexer.Identifier); // APPLY
                    },
                },
                {
                    ALT: () => {
                        this.CONSUME(baseLexer.Outer);
                        this.CONSUME1(baseLexer.Identifier); // APPLY
                    },
                },
            ]);
            this.SUBRULE(this.tableSource);
        });

        this.OVERRIDE_RULE('tableReference', () => {
            this.SUBRULE(this.tableSource);
            this.MANY(() => {
                this.OR([
                    {
                        GATE: () => {
                            const first = this.LA(1).tokenType;
                            return (first === baseLexer.Cross || first === baseLexer.Outer)
                                && tokenImage(this.LA(2)) === 'APPLY';
                        },
                        ALT: () => this.SUBRULE(this.oracleApplyClause),
                    },
                    { ALT: () => this.SUBRULE(this.joinClause) },
                ]);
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
                    DEF: () => this.CONSUME(baseLexer.Identifier),
                });
                this.CONSUME(baseLexer.RParen);
            });
            this.OR([
                { ALT: () => this.SUBRULE(this.valuesClause) },
                { ALT: () => this.SUBRULE(this.selectStatement) },
                { ALT: () => this.SUBRULE(this.insertWithClause) },
            ]);
            this.OPTION1(() => this.SUBRULE(this.oracleReturningClause));
        });

        this.OVERRIDE_RULE('updateStatement', () => {
            this.CONSUME(baseLexer.Update);
            this.SUBRULE(this.tableName);
            this.OPTION(() => this.SUBRULE(this.aliasOptional));
            this.CONSUME(baseLexer.Set);
            this.AT_LEAST_ONE_SEP({
                SEP: baseLexer.Comma,
                DEF: () => this.SUBRULE(this.updateSetItem),
            });
            this.OPTION1(() => this.SUBRULE(this.whereClause));
            this.OPTION2(() => this.SUBRULE(this.oracleReturningClause));
        });

        this.OVERRIDE_RULE('deleteStatement', () => {
            this.CONSUME(baseLexer.Delete);
            this.CONSUME(baseLexer.From);
            this.SUBRULE(this.tableName);
            this.OPTION(() => this.SUBRULE(this.aliasOptional));
            this.OPTION1(() => this.SUBRULE(this.whereClause));
            this.OPTION2(() => this.SUBRULE(this.oracleReturningClause));
        });
    }

    private startsOracleRoutine(): boolean {
        if (this.LA(1).tokenType !== baseLexer.Create) {
            return false;
        }

        const second = tokenImage(this.LA(2));
        const kind = second === 'OR' && tokenImage(this.LA(3)) === 'REPLACE'
            ? tokenImage(this.LA(4))
            : second;
        return kind === 'PROCEDURE' || kind === 'FUNCTION';
    }

    private oracleFunctionAhead(): boolean {
        let offset = 1;
        while (this.LA(offset + 1).tokenType === baseLexer.Dot) offset += 2;
        return this.LA(offset + 1).tokenType === baseLexer.LParen;
    }

    private startsOraclePackage(): boolean {
        if (this.LA(1).tokenType !== baseLexer.Create) {
            return false;
        }

        const second = tokenImage(this.LA(2));
        const kind = second === 'OR' && tokenImage(this.LA(3)) === 'REPLACE'
            ? tokenImage(this.LA(4))
            : second;
        return kind === 'PACKAGE';
    }

    private startsOracleTrigger(): boolean {
        if (this.LA(1).tokenType !== baseLexer.Create) {
            return false;
        }

        const second = tokenImage(this.LA(2));
        const kind = second === 'OR' && tokenImage(this.LA(3)) === 'REPLACE'
            ? tokenImage(this.LA(4))
            : second;
        return kind === 'TRIGGER';
    }

    private startsOracleIndex(): boolean {
        if (this.LA(1).tokenType !== baseLexer.Create) {
            return false;
        }
        const second = tokenImage(this.LA(2));
        if (second === 'INDEX') {
            return true;
        }
        return second === 'UNIQUE' && tokenImage(this.LA(3)) === 'INDEX';
    }

    private startsOracleSynonym(): boolean {
        if (this.LA(1).tokenType !== baseLexer.Create) {
            return false;
        }

        const second = tokenImage(this.LA(2));
        const kind = second === 'OR' && tokenImage(this.LA(3)) === 'REPLACE'
            ? tokenImage(this.LA(4))
            : second;
        return kind === 'SYNONYM';
    }

    private isIdentifierLike(token: { tokenType: TokenType; image?: string }): boolean {
        return token.tokenType === baseLexer.Identifier
            || token.tokenType === baseLexer.QuotedIdentifier;
    }

    private isOracleArgumentMode(token: { tokenType: TokenType; image?: string }): boolean {
        return token.tokenType === baseLexer.In
            || token.tokenType === baseLexer.Inout
            || token.tokenType === baseLexer.Out;
    }

    private isOracleVariableDeclarationStart(): boolean {
        const word = tokenImage(this.LA(1));
        if (word === 'TYPE' || word === 'CURSOR' || word === 'SUBTYPE' || word === 'PRAGMA') {
            return true;
        }
        if (word === 'FUNCTION' || word === 'PROCEDURE') {
            // Nested subprograms are consumed by oracleAnonymousBlock, not here.
            return false;
        }
        if (!this.isIdentifierLike(this.LA(1))) {
            return false;
        }

        return word !== 'BEGIN' && word !== 'EXCEPTION' && word !== 'END';
    }

    private isOracleRoutineKeyword(token: { tokenType: TokenType; image?: string }): boolean {
        return tokenImage(token) === 'FUNCTION' || token.tokenType === baseLexer.Procedure;
    }

    private isOracleUnitBodyIntro(token: { tokenType: TokenType; image?: string }): boolean {
        return token.tokenType === baseLexer.As || token.tokenType === baseLexer.Is;
    }

    private isOracleBulkCollectStart(): boolean {
        // `SELECT <projection> BULK COLLECT INTO ...`: BULK is not at a
        // fixed offset, so scan the projection span for the BULK COLLECT pair.
        for (let lookahead = 2; lookahead <= 12; lookahead++) {
            const image = tokenImage(this.LA(lookahead));
            if (image === 'BULK' && tokenImage(this.LA(lookahead + 1)) === 'COLLECT') {
                return true;
            }
            if (!image || image === 'FROM' || image === 'INTO' || this.LA(lookahead).tokenType === baseLexer.Semicolon) {
                return false;
            }
        }
        return false;
    }

    private isOracleAssignmentStart(): boolean {
        if (!this.isOracleEndLabel(this.LA(1))) {
            return false;
        }
        // Dotted and indexed targets are assignments too:
        // `v.field := 1`, `v(1) := 5`, `pkg.v.a(2) := 3`.
        let lookahead = 2;
        let depth = 0;
        for (let steps = 0; steps < 512; steps++) {
            const token = this.LA(lookahead);
            if (!token.image || token.tokenType.name === 'EOF') {
                break;
            }
            if (depth > 0) {
                if (token.tokenType === baseLexer.LParen) {
                    depth += 1;
                } else if (token.tokenType === baseLexer.RParen) {
                    depth -= 1;
                }
                lookahead += 1;
                continue;
            }
            if (token.tokenType === baseLexer.Dot && this.isIdentifierLike(this.LA(lookahead + 1))) {
                lookahead += 2;
                continue;
            }
            if (token.tokenType === baseLexer.LParen) {
                depth = 1;
                lookahead += 1;
                continue;
            }
            break;
        }
        const tokenType = this.LA(lookahead).tokenType;
        return tokenType === baseLexer.Assign || tokenType === baseLexer.Equals;
    }

    private isOracleOuterBlockEnd(): boolean {
        if (!tokenImage(this.LA(1))) {
            return true;
        }

        if (this.LA(1).tokenType === baseLexer.Exception) {
            return true;
        }

        if (this.LA(1).tokenType !== baseLexer.End) {
            return false;
        }

        if (['IF', 'LOOP', 'WHILE', 'FOR', 'CASE'].includes(tokenImage(this.LA(2)))) {
            return false;
        }

        return true;
    }

    private isOracleEndLabel(token: { tokenType: TokenType; image?: string }): boolean {
        const image = tokenImage(token);
        return Boolean(image)
            && token.tokenType !== baseLexer.Semicolon
            && !['IF', 'LOOP', 'WHILE', 'FOR', 'CASE'].includes(image);
    }

    private startsJoinOrClause(): boolean {
        const image = tokenImage(this.LA(1));
        return image === 'JOIN'
            || image === 'INNER'
            || image === 'LEFT'
            || image === 'RIGHT'
            || image === 'FULL'
            || image === 'CROSS'
            || image === 'OUTER'
            || image === 'WHERE'
            || image === 'GROUP'
            || image === 'HAVING'
            || image === 'ORDER'
            || image === 'CONNECT'
            || image === 'START'
            || image === 'PIVOT'
            || image === 'UNPIVOT'
            || image === 'WINDOW'
            || image === 'MODEL';
    }
}

export class SqlParser extends OracleSqlParser {}

let parserInstance: SqlParser | undefined;

export function createSqlParserInstance(): SqlParser {
    return new SqlParser();
}

export function getSqlParserInstance(): SqlParser {
    parserInstance ??= createSqlParserInstance();
    return parserInstance;
}
