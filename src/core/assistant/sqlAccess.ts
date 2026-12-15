import { shortObjectName } from './objectNames';
import { SqlParser } from '../../sql/sqlParser';

/**
 * SQL access classification shared by the Copilot tools and the MCP server.
 *
 * Classification is intentionally conservative: anything the parser cannot
 * prove to be a plain read is treated as a write, and DDL/DCL statements are
 * destructive. The database permissions of the connection remain the real
 * boundary; this layer decides which tool tier may run the statement.
 */

const FORBIDDEN_STATEMENT_KEYWORDS =
  /\b(?:INSERT|UPDATE|DELETE|MERGE|CREATE|ALTER|DROP|TRUNCATE|CALL|EXEC(?:UTE)?|COPY|GRANT|REVOKE|INTO)\b/iu;
const LOCKING_CLAUSE = /\bFOR\s+(?:(?:NO\s+)?KEY\s+)?(?:UPDATE|SHARE)\b/iu;
const DESTRUCTIVE_STATEMENT = /^(?:DROP|TRUNCATE|GRANT|REVOKE|CALL|EXEC(?:UTE)?)\b/iu;
const WRITE_STATEMENT =
  /^(?:INSERT|UPDATE|DELETE|MERGE|CREATE|ALTER|COMMENT|COPY|CALL|EXEC(?:UTE)?|VACUUM|GROOM|GENSTATS|SET|RESET|BEGIN|COMMIT|ROLLBACK)\b/iu;

export type SqlAccessKind = 'read' | 'write' | 'destructive';

export interface SqlAccessClassification {
  readonly kind: SqlAccessKind;
  /** The single statement, trimmed, without a trailing semicolon. */
  readonly statement: string;
  readonly reason: string;
}

interface SqlScanOptions {
  /** Treat backslash as escaping the next character inside single-quoted strings. */
  readonly backslashEscapes: boolean;
  /** Recognize PostgreSQL dollar-quoted strings. */
  readonly dollarQuotes: boolean;
  /** Replace single-quoted string literals with `''`. */
  readonly maskStrings: boolean;
  /** In MySQL `--` starts a comment only when followed by whitespace or end of input. */
  readonly requireWhitespaceAfterDoubleDash: boolean;
}

const STANDARD_SQL_SCAN: SqlScanOptions = {
  backslashEscapes: false,
  dollarQuotes: true,
  maskStrings: true,
  requireWhitespaceAfterDoubleDash: false,
};

// A second, deliberately different interpretation covers MySQL-style string
// escapes and identifiers. A statement is only treated as read-only when both
// interpretations agree, so lexical differences between dialects cannot hide
// a mutation or locking clause from the policy.
const ALTERNATE_SQL_SCAN: SqlScanOptions = {
  backslashEscapes: true,
  dollarQuotes: true,
  maskStrings: true,
  requireWhitespaceAfterDoubleDash: true,
};

function isWhitespaceOrEnd(sql: string, index: number): boolean {
  return index >= sql.length || /\s/u.test(sql[index]!);
}

function queryDelimiterEnd(sql: string, start: number, delimiter: string, doubledEscape: boolean): number {
  let index = start;
  while (index < sql.length) {
    if (sql.startsWith(delimiter, index)) {
      if (doubledEscape && sql.startsWith(delimiter, index + delimiter.length)) {
        index += delimiter.length * 2;
        continue;
      }
      return index + delimiter.length;
    }
    index += 1;
  }
  return -1;
}

/**
 * Single-pass SQL scanner that removes comments and (optionally) masks string
 * literals while preserving token separation.
 *
 * Comments are replaced by a single space, never deleted: `FOR/**\/UPDATE`
 * must become `FOR UPDATE`, not `FORUPDATE`. Comments and strings are scanned
 * in source order so a quote or comment marker inside the other construct
 * cannot hide executable tokens. Quoted identifiers stay opaque.
 */
function scanSql(sql: string, options: SqlScanOptions): string {
  let output = '';
  let index = 0;

  while (index < sql.length) {
    const character = sql[index]!;

    if (character === "'") {
      let cursor = index + 1;
      let closed = false;
      while (cursor < sql.length) {
        const current = sql[cursor]!;
        if (options.backslashEscapes && current === '\\' && cursor + 1 < sql.length) {
          cursor += 2;
          continue;
        }
        if (current === "'") {
          if (sql[cursor + 1] === "'") {
            cursor += 2;
            continue;
          }
          closed = true;
          cursor += 1;
          break;
        }
        cursor += 1;
      }
      if (!closed) {
        // An unterminated literal is invalid SQL; keep its raw text so any
        // keywords in it stay visible to the conservative checks.
        output += sql.slice(index);
        break;
      }
      output += options.maskStrings ? "''" : sql.slice(index, cursor);
      index = cursor;
      continue;
    }

    if (character === '"' || character === '`') {
      // Double-quoted, backtick-quoted, and bracketed identifiers are opaque:
      // comment markers inside them are not comments.
      const end = queryDelimiterEnd(sql, index + 1, character, true);
      if (end < 0) {
        output += sql.slice(index);
        break;
      }
      output += sql.slice(index, end);
      index = end;
      continue;
    }

    if (character === '[') {
      const end = queryDelimiterEnd(sql, index + 1, ']', true);
      if (end < 0) {
        output += sql.slice(index);
        break;
      }
      output += sql.slice(index, end);
      index = end;
      continue;
    }

    if (character === '$' && options.dollarQuotes) {
      const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/u.exec(sql.slice(index));
      if (tag) {
        const delimiter = tag[0];
        const closeIndex = sql.indexOf(delimiter, index + delimiter.length);
        if (closeIndex < 0) {
          output += sql.slice(index);
          break;
        }
        output += options.maskStrings ? "''" : sql.slice(index, closeIndex + delimiter.length);
        index = closeIndex + delimiter.length;
        continue;
      }
    }

    if (character === '-' && sql[index + 1] === '-') {
      if (options.requireWhitespaceAfterDoubleDash && !isWhitespaceOrEnd(sql, index + 2)) {
        output += character;
        index += 1;
        continue;
      }
      let cursor = index + 2;
      while (cursor < sql.length && sql[cursor] !== '\n' && sql[cursor] !== '\r') {
        cursor += 1;
      }
      output += ' ';
      index = cursor;
      continue;
    }

    if (character === '/' && sql[index + 1] === '*') {
      const closeIndex = sql.indexOf('*/', index + 2);
      if (closeIndex < 0) {
        // Unclosed block comment: keep the remainder visible rather than
        // silently dropping tokens that a more permissive parser might run.
        output += sql.slice(index);
        break;
      }
      output += ' ';
      index = closeIndex + 2;
      continue;
    }

    output += character;
    index += 1;
  }

  return output;
}

function normalizedViews(sql: string): readonly string[] {
  return [
    scanSql(sql, STANDARD_SQL_SCAN),
    scanSql(sql, ALTERNATE_SQL_SCAN),
  ];
}

/** Comments and strings are not executable statements. */
function hasExecutableSql(statement: string): boolean {
  return scanSql(statement, { ...STANDARD_SQL_SCAN, maskStrings: false }).trim().length > 0;
}

/** Splits and rejects scripts: every execution tool accepts exactly one statement. */
export function splitSingleStatement(sql: string): string {
  const statements = SqlParser.splitStatements(sql)
    .map(statement => statement.trim())
    .filter(statement => statement.length > 0 && hasExecutableSql(statement));

  if (statements.length !== 1) {
    throw new Error('Exactly one SQL statement is required.');
  }
  return statements[0]!.replace(/;\s*$/u, '').trim();
}

function isSafeExplainNormalized(normalized: string): boolean {
  if (/^EXPLAIN\b/iu.test(normalized)) {
    return false;
  }
  // `SELECT ... INTO` materializes a table and locking clauses acquire row
  // locks, so neither is planner-only. Reject them alongside DML/DDL.
  return /^(?:SELECT|WITH)\b/iu.test(normalized)
    && !FORBIDDEN_STATEMENT_KEYWORDS.test(normalized)
    && !LOCKING_CLAUSE.test(normalized);
}

/**
 * Validates AI-provided SQL for planner-only database access and constructs
 * the EXPLAIN statement itself. The caller must never accept an EXPLAIN prefix.
 */
export function buildSafeExplainSql(sql: string, verbose = false): string {
  const statement = splitSingleStatement(sql);
  const views = normalizedViews(statement);
  if (views.some(view => /^EXPLAIN\b/iu.test(view.trim()))) {
    throw new Error('Provide the SELECT or WITH statement without an EXPLAIN prefix.');
  }
  if (views.some(view => !isSafeExplainNormalized(view.trim()))) {
    throw new Error('AI EXPLAIN accepts only a single SELECT or WITH ... SELECT statement.');
  }

  return `EXPLAIN${verbose ? ' VERBOSE' : ''} ${statement}`;
}

interface NormalizedClassification {
  readonly kind: SqlAccessKind;
  readonly reason: string;
}

function classifyNormalized(normalized: string): NormalizedClassification {
  if (DESTRUCTIVE_STATEMENT.test(normalized)
    || (/\bALTER\b/iu.test(normalized) && /\bDROP\b/iu.test(normalized))) {
    return {
      kind: 'destructive',
      reason: 'The statement drops, truncates, or invokes a database object or privilege.',
    };
  }

  if (/^(?:SELECT|WITH|EXPLAIN)\b/iu.test(normalized)) {
    if (/\bINTO\b/iu.test(normalized)) {
      return {
        kind: 'write',
        reason: 'SELECT ... INTO materializes a table.',
      };
    }
    if (LOCKING_CLAUSE.test(normalized)) {
      return {
        kind: 'write',
        reason: 'The statement acquires row locks (FOR UPDATE/SHARE).',
      };
    }
    if (FORBIDDEN_STATEMENT_KEYWORDS.test(normalized)) {
      return {
        kind: 'write',
        reason: 'The statement contains data-changing SQL inside a query expression.',
      };
    }
    return { kind: 'read', reason: 'Planner-only or read-only query.' };
  }

  if (WRITE_STATEMENT.test(normalized)) {
    return { kind: 'write', reason: 'The statement changes database state.' };
  }

  // Unknown statements fail closed: they need the write tier.
  return {
    kind: 'write',
    reason: 'The statement kind could not be proven read-only, so it requires the write tier.',
  };
}

const KIND_RANK: Record<SqlAccessKind, number> = { read: 0, write: 1, destructive: 2 };

export function classifySqlStatement(sql: string): SqlAccessClassification {
  // NZPLSQL bodies contain semicolons, so the generic statement splitter must
  // not run before the procedure block has been handed to the server.
  if (/^\s*CREATE\s+(?:OR\s+REPLACE\s+)?PROCEDURE\b[\s\S]*\bEND_PROC\s*;?\s*$/iu.test(sql)) {
    return {
      kind: 'write',
      statement: sql.trim().replace(/;\s*$/u, ''),
      reason: 'NZPLSQL procedure block.',
    };
  }

  const statement = splitSingleStatement(sql);
  const views = normalizedViews(statement).map(view => view.trim());

  let result: NormalizedClassification = { kind: 'read', reason: 'Planner-only or read-only query.' };
  for (const view of views) {
    const candidate = classifyNormalized(view);
    if (KIND_RANK[candidate.kind] > KIND_RANK[result.kind]) {
      result = candidate;
    }
  }

  return {
    kind: result.kind,
    statement,
    reason: result.reason,
  };
}

export function isDestructiveStatement(sql: string): boolean {
  return classifySqlStatement(sql).kind === 'destructive';
}

const IDENTIFIER = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)`;
const QUALIFIED_IDENTIFIER = String.raw`${IDENTIFIER}(?:\.${IDENTIFIER}|\.\.${IDENTIFIER})*`;
const OBJECT_TYPE =
  String.raw`(?:EXTERNAL\s+TABLE|MATERIALIZED\s+VIEW|TABLE|VIEW|PROCEDURE|SEQUENCE|FUNCTION|AGGREGATE|SCHEMA|DATABASE|SYNONYM|NICKNAME|ALIAS)`;

const DESTRUCTIVE_TARGETS: readonly RegExp[] = [
  new RegExp(
    String.raw`^DROP\s+${OBJECT_TYPE}\s+(?:IF\s+EXISTS\s+)?(${QUALIFIED_IDENTIFIER})`,
    'iu',
  ),
  new RegExp(String.raw`^TRUNCATE\s+(?:TABLE\s+)?(${QUALIFIED_IDENTIFIER})`, 'iu'),
  new RegExp(String.raw`^(?:CALL|EXEC(?:UTE)?)\s+(?!IMMEDIATE\b)(${QUALIFIED_IDENTIFIER})`, 'iu'),
  new RegExp(
    String.raw`^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(${QUALIFIED_IDENTIFIER})`,
    'iu',
  ),
  new RegExp(
    String.raw`^(?:GRANT|REVOKE)\b[\s\S]*?\bON\s+(?:(?:TABLE|VIEW|PROCEDURE|DATABASE|SCHEMA|SEQUENCE|FUNCTION)\s+)?(${QUALIFIED_IDENTIFIER})`,
    'iu',
  ),
];

/**
 * Returns the short object name a destructive confirmation must repeat.
 * The confirmation is a speed bump, not a security boundary.
 */
export function destructiveTarget(statement: string): string | undefined {
  for (const view of normalizedViews(statement)) {
    const normalized = view.trim();
    for (const pattern of DESTRUCTIVE_TARGETS) {
      const match = pattern.exec(normalized);
      if (match?.[1]) {
        return shortObjectName(match[1]);
      }
    }
  }
  return undefined;
}
