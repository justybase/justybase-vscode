// One pass over the rows the grid already holds, producing everything the
// df.* representations need: non-null counts, dtypes, distinct/top values,
// numeric summaries and quartiles. Pure: no DOM, no host calls.

import { quartilesSorted } from '../analytical/quantiles.js';
import { parseNumericValue } from '../explore/columnClassification.js';
import { isNumericDtype, resolveColumnDtype, sampleColumns } from './dtypes.js';
import type { DataFrameDtype, DataFrameSource } from './types.js';

/** Numbers held for quartiles before the scan is narrowed to a row sample. */
export const DATAFRAME_SCAN_VALUE_BUDGET = 1_000_000;
/** `nunique`/`describe(include='all')` read at most this many rows. */
export const DATAFRAME_DISTINCT_SCAN_ROWS = 20_000;
/** Distinct tracking stops counting above this many values per column. */
export const DATAFRAME_DISTINCT_VALUE_CAP = 10_000;

export interface DataFrameNumericSummary {
    readonly count: number;
    readonly sum: number;
    readonly mean: number;
    /** Sample standard deviation (ddof=1), as pandas reports it. */
    readonly std?: number;
    readonly min: number;
    readonly max: number;
    readonly q25: number;
    readonly q50: number;
    readonly q75: number;
}

export interface DataFrameTopValue {
    readonly value: string;
    readonly count: number;
}

export interface DataFrameColumnProfile {
    readonly index: number;
    readonly name: string;
    readonly dtype: DataFrameDtype;
    /** Non-null values. */
    readonly count: number;
    readonly nullCount: number;
    /** Present only when distinct tracking ran for this command. */
    readonly distinctCount?: number;
    /** Distinct tracking hit the per-column cap; counts are lower bounds. */
    readonly distinctTruncated: boolean;
    readonly top?: DataFrameTopValue;
    readonly numeric?: DataFrameNumericSummary;
    readonly memoryBytes: number;
}

export interface DataFrameProfile {
    /** Rows the scan covered. */
    readonly rows: number;
    /** Rows the result offered. */
    readonly rowsAvailable: number;
    /** The scan stopped before covering every row. */
    readonly sampled: boolean;
    /** Distinct counts cover fewer rows than the rest of the scan. */
    readonly distinctSampled: boolean;
    /** Rows distinct tracking read. */
    readonly distinctRows: number;
    /** Per-column cap distinct tracking honours. */
    readonly distinctCap: number;
    readonly columns: readonly DataFrameColumnProfile[];
}

export interface DataFrameScanOptions {
    /** Collect numeric summaries and quartiles (needs a value array per column). */
    readonly collectNumeric?: boolean;
    /** Collect distinct counts and top values. */
    readonly collectDistinct?: boolean;
    readonly distinctRowLimit?: number;
    readonly distinctValueCap?: number;
    readonly valueBudget?: number;
}

interface DistinctEntry {
    count: number;
    readonly display: string;
}

/** Empty strings count as null-like, matching Column statistics and Explore. */
function isNullLike(value: unknown): boolean {
    return value === null || value === undefined || value === '';
}

function distinctKey(value: unknown): string {
    if (typeof value === 'object' && value !== null) {
        try {
            return JSON.stringify(value);
        } catch {
            return String(value);
        }
    }
    return `${typeof value}:${String(value)}`;
}

function displayValue(value: unknown): string {
    if (value instanceof Date) return value.toISOString();
    if (typeof value === 'object' && value !== null) {
        try {
            return JSON.stringify(value);
        } catch {
            return String(value);
        }
    }
    return String(value);
}

function summarize(values: readonly number[]): DataFrameNumericSummary {
    const sorted = [...values].sort((left, right) => left - right);
    const sum = values.reduce((total, value) => total + value, 0);
    const mean = sum / values.length;
    const quartiles = quartilesSorted(sorted);
    const variance = values.length > 1
        ? values.reduce((total, value) => total + (value - mean) ** 2, 0) / (values.length - 1)
        : undefined;
    return {
        count: values.length,
        sum,
        mean,
        ...(variance === undefined ? {} : { std: Math.sqrt(variance) }),
        min: sorted[0],
        max: sorted[sorted.length - 1],
        q25: quartiles?.q1 ?? sorted[0],
        q50: quartiles?.median ?? sorted[0],
        q75: quartiles?.q3 ?? sorted[sorted.length - 1],
    };
}

function estimateBytes(dtype: DataFrameDtype, count: number, textLength: number): number {
    if (dtype === 'object') return count === 0 ? 0 : count * (8 + Math.round(textLength / count));
    if (dtype === 'bool') return count;
    return count * 8;
}

export function resolveDataFrameDtypes(source: DataFrameSource): readonly DataFrameDtype[] {
    const samples = sampleColumns(source.rows, source.columns.length);
    return source.columns.map((column, index) => resolveColumnDtype(column, samples[index] ?? []));
}

export function scanDataFrame(source: DataFrameSource, options: DataFrameScanOptions = {}): DataFrameProfile {
    const columnCount = source.columns.length;
    const rowsAvailable = source.rows.length;
    const dtypes = resolveDataFrameDtypes(source);
    const numericColumns = dtypes.filter(isNumericDtype).length;
    const collectNumeric = options.collectNumeric === true && numericColumns > 0;
    const budget = options.valueBudget ?? DATAFRAME_SCAN_VALUE_BUDGET;
    const numericRowLimit = collectNumeric ? Math.max(1, Math.floor(budget / numericColumns)) : rowsAvailable;
    const rows = Math.min(rowsAvailable, numericRowLimit);
    const collectDistinct = options.collectDistinct === true;
    const distinctRows = collectDistinct ? Math.min(rows, options.distinctRowLimit ?? DATAFRAME_DISTINCT_SCAN_ROWS) : 0;
    const distinctCap = options.distinctValueCap ?? DATAFRAME_DISTINCT_VALUE_CAP;

    const counts = new Array<number>(columnCount).fill(0);
    const nullCounts = new Array<number>(columnCount).fill(0);
    const textLengths = new Array<number>(columnCount).fill(0);
    const numericValues = dtypes.map(dtype => (isNumericDtype(dtype) ? [] as number[] : null));
    const distinctMaps = dtypes.map(() => (collectDistinct ? new Map<string, DistinctEntry>() : null));
    const truncated = dtypes.map(() => false);

    for (let rowIndex = 0; rowIndex < rows; rowIndex += 1) {
        const row = source.rows[rowIndex];
        if (!row) continue;
        for (let column = 0; column < columnCount; column += 1) {
            const value = row[column];
            if (isNullLike(value)) {
                nullCounts[column] += 1;
                continue;
            }
            counts[column] += 1;
            if (typeof value === 'string') textLengths[column] += value.length;
            const numbers = numericValues[column];
            if (numbers) {
                const parsed = parseNumericValue(value);
                if (parsed !== null) numbers.push(parsed);
            }
            if (rowIndex < distinctRows) {
                const map = distinctMaps[column];
                if (map) {
                    const key = distinctKey(value);
                    const seen = map.get(key);
                    if (seen !== undefined) seen.count += 1;
                    else if (map.size < distinctCap) map.set(key, { count: 1, display: displayValue(value) });
                    else truncated[column] = true;
                }
            }
        }
    }

    const columns = source.columns.map((column, index): DataFrameColumnProfile => {
        const dtype = dtypes[index];
        const map = distinctMaps[index];
        const numbers = numericValues[index];
        const top = map === null ? undefined : topValue(map);
        return {
            index,
            name: column.name,
            dtype,
            count: counts[index],
            nullCount: nullCounts[index],
            distinctTruncated: truncated[index],
            memoryBytes: estimateBytes(dtype, counts[index], textLengths[index]),
            ...(map === null ? {} : { distinctCount: map.size }),
            ...(top === undefined ? {} : { top }),
            ...(numbers && numbers.length > 0 ? { numeric: summarize(numbers) } : {}),
        };
    });

    return {
        rows,
        rowsAvailable,
        sampled: rows < rowsAvailable,
        distinctSampled: distinctRows < rows,
        distinctRows,
        distinctCap,
        columns,
    };
}

function topValue(map: ReadonlyMap<string, DistinctEntry>): DataFrameTopValue | undefined {
    let best: DataFrameTopValue | undefined;
    for (const entry of map.values()) {
        if (best === undefined || entry.count > best.count) best = { value: entry.display, count: entry.count };
    }
    return best;
}

/** Row-sample caveat for representations whose numbers cover part of the frame. */
export function dataFrameScopeNote(profile: DataFrameProfile): string | undefined {
    if (!profile.sampled) return undefined;
    return `Computed over the first ${profile.rows.toLocaleString('en-US')} of ${profile.rowsAvailable.toLocaleString('en-US')} rows.`;
}

/** Distinct caveat, separate because nunique() may sample more than describe(). */
export function dataFrameDistinctNote(profile: DataFrameProfile): string | undefined {
    const notes: string[] = [];
    const scope = dataFrameScopeNote(profile);
    if (scope) notes.push(scope);
    if (profile.distinctSampled) {
        notes.push(`Distinct values cover the first ${profile.distinctRows.toLocaleString('en-US')} rows.`);
    }
    const capped = profile.columns.filter(column => column.distinctTruncated);
    if (capped.length > 0) {
        notes.push(`Distinct counts marked with ≥ stop at ${profile.distinctCap.toLocaleString('en-US')} values.`);
    }
    return notes.length === 0 ? undefined : notes.join(' ');
}
