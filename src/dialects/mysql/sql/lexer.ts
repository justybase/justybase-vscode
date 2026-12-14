import { createToken, Lexer } from "chevrotain";
import * as netezzaLexer from "../../netezza/sql/lexer";

/** MySQL quoted identifiers use backticks and escape an embedded backtick by doubling it. */
export const BacktickIdentifier = createToken({
  name: "BacktickIdentifier",
  pattern: /`(?:``|[^`])*`/,
});

/** MySQL integer-division operator (`10 DIV 4`). */
export const DivKeyword = createToken({
  name: "DivKeyword",
  pattern: /DIV\b/i,
  longer_alt: netezzaLexer.Identifier,
});

/** MySQL bitwise AND operator (`a & b`); the shared lexer has no `&` token. */
export const BitwiseAnd = createToken({
  name: "BitwiseAnd",
  pattern: /&/,
});

/** Distinct INDEX token so CREATE INDEX dispatch is not swallowed by the
 * shared create-table lookahead (same approach as OracleIndex). */
export const MysqlIndex = createToken({
  name: "MysqlIndex",
  pattern: /\bINDEX\b/i,
  longer_alt: netezzaLexer.Identifier,
  categories: [netezzaLexer.Identifier],
});

/** MySQL bitwise OR operator (`a | b`). */
export const BitwiseOr = createToken({
  name: "BitwiseOr",
  pattern: /\|/,
});

/** MySQL also accepts a hash-prefixed line comment. */
export const HashLineComment = createToken({
  name: "HashLineComment",
  pattern: /#[^\r\n]*/,
  group: Lexer.SKIPPED,
});

// Keep the shared token identities so the existing CST visitor and semantic
// rules can be reused. MySQL-only tokens must precede the shared Identifier.
export const allTokens = [
  HashLineComment,
  BacktickIdentifier,
  DivKeyword,
  MysqlIndex,
  BitwiseAnd,
  BitwiseOr,
  ...netezzaLexer.allTokens,
];

export const SqlLexer = new Lexer(allTokens);

export * from "../../netezza/sql/lexer";
