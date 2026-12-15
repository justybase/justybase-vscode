import { SqlParser } from '../sql/sqlParser';

const CREATE_TABLE_STATEMENT =
    /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:GLOBAL\s+)?(?:TEMP|TEMPORARY)\s+)?TABLE\b/iu;
const MAX_TABLE_DESIGNER_DDL_LENGTH = 250_000;

/**
 * The Table Designer webview only ever sends the generated CREATE TABLE
 * statement. Re-check that invariant in the host before showing the modal
 * confirmation or executing SQL, so a compromised webview cannot smuggle a
 * second statement or a different DDL kind through `executeDDL`.
 */
export function validateTableDesignerDdlSql(value: unknown): string {
    if (typeof value !== 'string') {
        throw new Error('Invalid table designer DDL.');
    }
    const trimmed = value.trim();
    if (!trimmed) {
        throw new Error('DDL is empty. Add a table name and at least one column.');
    }
    if (trimmed.length > MAX_TABLE_DESIGNER_DDL_LENGTH || trimmed.includes('\u0000')) {
        throw new Error('The table designer DDL is too large or contains invalid characters.');
    }
    const statements = SqlParser.splitStatements(trimmed)
        .map(statement => statement.trim())
        .filter(statement => statement.length > 0);
    if (statements.length !== 1 || !CREATE_TABLE_STATEMENT.test(statements[0]!)) {
        throw new Error('Table Designer can only execute a single CREATE TABLE statement.');
    }
    return trimmed;
}
