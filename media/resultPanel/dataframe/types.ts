// Types for the DataFrame inspector. The `df.*` commands imitate the pandas
// surface over the rows the Result Panel already holds; nothing here executes
// Python, and nothing here reaches the database.

export type DataFrameDtype = 'bool' | 'datetime64[ns]' | 'float64' | 'int64' | 'object';

export interface DataFrameColumnInput {
    readonly name: string;
    readonly type?: string;
}

/** Rows and identity the inspector works with for the active result set. */
export interface DataFrameSource {
    readonly columns: readonly DataFrameColumnInput[];
    /** Rows in grid order, already filtered and sorted. */
    readonly rows: readonly (readonly unknown[])[];
    /** Ordinals of those rows inside the loaded page; they become the pandas index. */
    readonly rowIndices: readonly number[];
    /** Rows held by the webview before filtering. */
    readonly loadedRows: number;
    /** Logical rows the host reported for the whole result, when it knows them. */
    readonly totalRows?: number;
    readonly diskBacked: boolean;
}

export interface DataFrameTableRow {
    /** Row header: the pandas index label, or the statistic name for describe. */
    readonly label: string;
    readonly cells: readonly string[];
}

export interface DataFrameTextOutput {
    readonly kind: 'text';
    readonly lines: readonly string[];
    /** Sampling or scope caveat shown under the representation. */
    readonly note?: string;
}

export interface DataFrameTableOutput {
    readonly kind: 'table';
    /** First entry is the corner header (usually empty); the rest are column labels. */
    readonly columns: readonly string[];
    readonly rows: readonly DataFrameTableRow[];
    readonly align: 'left' | 'right';
    readonly note?: string;
}

export type DataFrameOutput = DataFrameTextOutput | DataFrameTableOutput;

export function textOutput(lines: readonly string[], note?: string): DataFrameTextOutput {
    return { kind: 'text', lines, ...(note === undefined ? {} : { note }) };
}

export function tableOutput(
    columns: readonly string[],
    rows: readonly DataFrameTableRow[],
    align: 'left' | 'right',
    note?: string,
): DataFrameTableOutput {
    return { kind: 'table', columns, rows, align, ...(note === undefined ? {} : { note }) };
}
