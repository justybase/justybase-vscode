// Declared SQL type -> pandas dtype, with a value-based fallback for columns
// whose type the host did not report. Mirrors what `df.dtypes` and the Dtype
// column of `df.info()` show.

import {
    extractBaseTypeName,
    isBooleanType,
    isDecimalType,
    isIntegerType,
    isTemporalType,
    parseNumericValue,
} from '../explore/columnClassification.js';
import type { DataFrameColumnInput, DataFrameDtype } from './types.js';

/** Types pandas stores as `object`: text, binary and anything unknown. */
const OBJECT_TYPE_NAMES = new Set([
    'char', 'character', 'character varying', 'clob', 'nchar', 'nclob', 'ntext',
    'nvarchar', 'string', 'text', 'varchar', 'varchar2', 'nvarchar2', 'uuid',
    'json', 'jsonb', 'xml', 'blob', 'binary', 'bytea', 'varbinary', 'image',
    'uniqueidentifier',
]);

/** Time-of-day and intervals do not have a pandas dtype of their own. */
const OBJECT_TEMPORAL_TYPE_NAMES = new Set(['time', 'time with time zone', 'time without time zone', 'interval']);

const SCALE_PATTERN = /\(\s*\d+\s*,\s*(\d+)\s*\)/;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?$/;

function declaredScale(type: string | undefined): number | undefined {
    const match = type?.match(SCALE_PATTERN);
    return match ? Number(match[1]) : undefined;
}

/**
 * pandas dtype for a declared SQL type. Returns undefined when the type is
 * missing or unrecognised so the caller can fall back to the values.
 */
export function dtypeFromDeclaredType(type: string | undefined): DataFrameDtype | undefined {
    if (!type) return undefined;
    const base = extractBaseTypeName(type);
    if (!base) return undefined;
    if (isBooleanType(type)) return 'bool';
    if (OBJECT_TEMPORAL_TYPE_NAMES.has(base)) return 'object';
    if (isTemporalType(type)) return 'datetime64[ns]';
    if (isIntegerType(type)) return 'int64';
    // NUMERIC(18,0) holds integers in Netezza and Db2; pandas would show int64.
    if (isDecimalType(type)) return declaredScale(type) === 0 ? 'int64' : 'float64';
    if (OBJECT_TYPE_NAMES.has(base)) return 'object';
    return undefined;
}

/** Value-based dtype used when the host did not declare a usable type. */
export function inferDtype(sample: readonly unknown[]): DataFrameDtype {
    let nonNull = 0;
    let numbers = 0;
    let integers = 0;
    let dates = 0;
    let booleans = 0;
    for (const value of sample) {
        if (value === null || value === undefined || value === '') continue;
        nonNull += 1;
        if (typeof value === 'boolean') {
            booleans += 1;
            continue;
        }
        if (value instanceof Date) {
            dates += 1;
            continue;
        }
        if (typeof value === 'number') {
            numbers += 1;
            if (Number.isInteger(value)) integers += 1;
            continue;
        }
        if (typeof value === 'bigint') {
            numbers += 1;
            integers += 1;
            continue;
        }
        if (typeof value === 'string') {
            const parsed = parseNumericValue(value);
            if (parsed !== null) {
                numbers += 1;
                if (Number.isInteger(parsed)) integers += 1;
            } else if (ISO_DATE_PATTERN.test(value.trim())) {
                dates += 1;
            }
        }
    }
    if (nonNull === 0) return 'object';
    if (booleans === nonNull) return 'bool';
    if (dates === nonNull) return 'datetime64[ns]';
    if (numbers === nonNull) return integers === numbers ? 'int64' : 'float64';
    return 'object';
}

export function resolveColumnDtype(column: DataFrameColumnInput, sample: readonly unknown[]): DataFrameDtype {
    return dtypeFromDeclaredType(column.type) ?? inferDtype(sample);
}

export function isNumericDtype(dtype: DataFrameDtype): boolean {
    return dtype === 'int64' || dtype === 'float64';
}

/** First non-null values of every column, enough for dtype inference. */
export function sampleColumns(rows: readonly (readonly unknown[])[], columns: number, limit = 200): unknown[][] {
    const samples: unknown[][] = Array.from({ length: columns }, () => []);
    const examined = Math.min(rows.length, limit);
    for (let index = 0; index < examined; index += 1) {
        const row = rows[index];
        if (!row) continue;
        for (let column = 0; column < columns; column += 1) {
            const value = row[column];
            if (value === null || value === undefined || value === '') continue;
            if (samples[column].length < limit) samples[column].push(value);
        }
    }
    return samples;
}
