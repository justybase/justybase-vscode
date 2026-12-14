import { createToken, Lexer } from 'chevrotain';
import * as baseLexer from '../../netezza/sql/lexer';

/**
 * T-SQL lexical additions. Multi-word / special forms are listed first so they
 * win over Identifier. Shared tokens are reused for SELECT/DML CST shape.
 */
export const MsSqlTop = createToken({
	name: 'MsSqlTop',
	pattern: /TOP\b/i,
	longer_alt: baseLexer.Identifier,
});

export const MsSqlOutput = createToken({
	name: 'MsSqlOutput',
	pattern: /OUTPUT\b/i,
	longer_alt: baseLexer.Identifier,
});

export const MsSqlApply = createToken({
	name: 'MsSqlApply',
	pattern: /APPLY\b/i,
	longer_alt: baseLexer.Identifier,
});

export const MsSqlOuterApply = createToken({
	name: 'MsSqlOuterApply',
	pattern: /OUTER\s+APPLY\b/i,
});

export const MsSqlCrossApply = createToken({
	name: 'MsSqlCrossApply',
	pattern: /CROSS\s+APPLY\b/i,
});

export const MsSqlTry = createToken({
	name: 'MsSqlTry',
	pattern: /TRY\b/i,
	longer_alt: baseLexer.Identifier,
});

export const MsSqlCatch = createToken({
  name: 'MsSqlCatch',
  pattern: /CATCH\b/i,
  longer_alt: baseLexer.Identifier,
});

export const MsSqlProc = createToken({
  name: 'MsSqlProc',
  pattern: /PROC\b/i,
  longer_alt: baseLexer.Identifier,
});

export const MsSqlRecompile = createToken({
  name: 'MsSqlRecompile',
  pattern: /RECOMPILE\b/i,
  longer_alt: baseLexer.Identifier,
});

export const MsSqlEncryption = createToken({
  name: 'MsSqlEncryption',
  pattern: /ENCRYPTION\b/i,
  longer_alt: baseLexer.Identifier,
});

export const MsSqlPercent = createToken({
  name: 'MsSqlPercent',
  pattern: /PERCENT\b/i,
  longer_alt: baseLexer.Identifier,
});

export const MsSqlIndex = createToken({
	name: 'MsSqlIndex',
	pattern: /\bINDEX\b/i,
	longer_alt: baseLexer.Identifier,
	categories: [baseLexer.Identifier],
});

/** T-SQL hex literal: 0x6162 */
export const MsSqlHexLiteral = createToken({
	name: 'MsSqlHexLiteral',
	pattern: /0[xX][0-9A-Fa-f]+/,
	categories: [baseLexer.NumberLiteral],
});

/** Single colon (JSON_OBJECT key separator in T-SQL). */
export const MsSqlColon = createToken({
	name: 'MsSqlColon',
	pattern: /:(?![:=])/,
});

/** Bracketed T-SQL identifier: [name] or [na]]me] */
export const MsSqlBracketedIdentifier = createToken({
	name: 'MsSqlBracketedIdentifier',
	pattern: /\[(?:[^\]]|\]\])*\]/,
});

/** T-SQL local/global variable: @name or @@name */
export const MsSqlVariable = createToken({
	name: 'MsSqlVariable',
	pattern: /@@?[A-Za-z_][\w$]*/,
});

/** SQL Server local/global temporary table name: #name or ##name. */
export const MsSqlTempTableIdentifier = createToken({
	name: 'MsSqlTempTableIdentifier',
	pattern: /##?[A-Za-z0-9_][\w$]*/,
});

const mssqlOnlyTokens = [
  MsSqlCrossApply,
  MsSqlOuterApply,
  MsSqlTop,
  MsSqlOutput,
  MsSqlApply,
  MsSqlTry,
  MsSqlCatch,
  MsSqlProc,
  MsSqlRecompile,
  MsSqlEncryption,
  MsSqlPercent,
  MsSqlBracketedIdentifier,
  MsSqlVariable,
  MsSqlTempTableIdentifier,
  MsSqlIndex,
  MsSqlHexLiteral,
  MsSqlColon,
];

const mssqlAllTokens = [...mssqlOnlyTokens, ...baseLexer.allTokens];

export const SqlLexer = new Lexer(mssqlAllTokens);

export * from '../../netezza/sql/lexer';
