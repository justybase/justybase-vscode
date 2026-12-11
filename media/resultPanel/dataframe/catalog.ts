// The `df.*` command surface. Keeping the palette here means the picker, the
// parser and the tests agree on one list, and that the property/method split
// pandas users expect (df.shape vs df.head()) stays explicit.

export type DataFrameCommandGroup = 'method' | 'property';

export interface DataFramePaletteEntry {
    /** Stable identity for tests and React keys. */
    readonly key: string;
    readonly group: DataFrameCommandGroup;
    /** Exact text the entry runs. */
    readonly command: string;
    /** How the syntax is shown in the picker, including optional arguments. */
    readonly label: string;
    readonly summary: string;
}

export const DATAFRAME_PALETTE: readonly DataFramePaletteEntry[] = [
    { key: 'shape', group: 'property', command: 'df.shape', label: 'df.shape', summary: 'Row and column counts' },
    { key: 'columns', group: 'property', command: 'df.columns', label: 'df.columns', summary: 'Column names and the index dtype' },
    { key: 'dtypes', group: 'property', command: 'df.dtypes', label: 'df.dtypes', summary: 'pandas dtype of every column' },
    { key: 'size', group: 'property', command: 'df.size', label: 'df.size', summary: 'Number of cells (rows × columns)' },
    { key: 'empty', group: 'property', command: 'df.empty', label: 'df.empty', summary: 'True when the result has no rows' },
    { key: 'index', group: 'property', command: 'df.index', label: 'df.index', summary: 'Row labels of the current view' },
    { key: 'head', group: 'method', command: 'df.head()', label: 'df.head(n=5)', summary: 'First n rows' },
    { key: 'tail', group: 'method', command: 'df.tail()', label: 'df.tail(n=5)', summary: 'Last n rows' },
    { key: 'info', group: 'method', command: 'df.info()', label: 'df.info()', summary: 'Index range, non-null counts, dtypes and memory' },
    { key: 'describe', group: 'method', command: 'df.describe()', label: 'df.describe()', summary: 'count/mean/std/min/25%/50%/75%/max for numeric columns' },
    { key: 'describe-all', group: 'method', command: "df.describe(include='all')", label: "df.describe(include='all')", summary: 'Adds unique/top/freq for text columns' },
    { key: 'isna', group: 'method', command: 'df.isna().sum()', label: 'df.isna().sum()', summary: 'Null count per column' },
    { key: 'nunique', group: 'method', command: 'df.nunique()', label: 'df.nunique()', summary: 'Distinct non-null values per column' },
    { key: 'memory', group: 'method', command: 'df.memory_usage()', label: 'df.memory_usage()', summary: 'Estimated memory per column' },
];

export interface DataFrameCommandSpec {
    /** Lower-case attribute name as typed after `df.`. */
    readonly name: string;
    readonly group: DataFrameCommandGroup;
    /** pandas object type shown when a property is called like a method. */
    readonly pandasType: string;
}

export const DATAFRAME_COMMANDS: readonly DataFrameCommandSpec[] = [
    { name: 'shape', group: 'property', pandasType: 'tuple' },
    { name: 'columns', group: 'property', pandasType: 'Index' },
    { name: 'dtypes', group: 'property', pandasType: 'Series' },
    { name: 'size', group: 'property', pandasType: 'int' },
    { name: 'empty', group: 'property', pandasType: 'bool' },
    { name: 'index', group: 'property', pandasType: 'RangeIndex' },
    { name: 'head', group: 'method', pandasType: 'method' },
    { name: 'tail', group: 'method', pandasType: 'method' },
    { name: 'info', group: 'method', pandasType: 'method' },
    { name: 'describe', group: 'method', pandasType: 'method' },
    { name: 'nunique', group: 'method', pandasType: 'method' },
    { name: 'memory_usage', group: 'method', pandasType: 'method' },
];

export function findDataFrameCommand(name: string): DataFrameCommandSpec | undefined {
    const lower = name.toLowerCase();
    return DATAFRAME_COMMANDS.find(command => command.name === lower);
}

export function paletteForCommand(name: string): DataFramePaletteEntry | undefined {
    const lower = name.toLowerCase();
    return DATAFRAME_PALETTE.find(entry => entry.command.replace(/^df\./, '').toLowerCase().startsWith(lower));
}

/** `df.head(n)` previews at most this many rows; more belongs in the grid. */
export const DATAFRAME_MAX_PREVIEW_ROWS = 200;

/** Strips the `df.` prefix, parentheses and quotes so picker search stays forgiving. */
export function normalizeDataFrameQuery(draft: string): string {
    return draft
        .replace(/^\s*df\s*\.?\s*/i, '')
        .replace(/[^a-z0-9]+/gi, '')
        .toLowerCase();
}

export function filterDataFramePalette(draft: string): readonly DataFramePaletteEntry[] {
    const query = normalizeDataFrameQuery(draft);
    if (query === '') return DATAFRAME_PALETTE;
    // Prefix first (autocomplete semantics), substring only from three
    // characters on: "de" must not match "index" just because it contains it.
    return DATAFRAME_PALETTE.filter(entry => {
        const command = normalizeDataFrameQuery(entry.command);
        const label = normalizeDataFrameQuery(entry.label);
        if (command.startsWith(query) || label.startsWith(query)) return true;
        return query.length >= 3 && (command.includes(query) || label.includes(query));
    });
}

/** Closest attribute name for a pandas-style `AttributeError` hint. */
export function closestDataFrameCommand(name: string): string | undefined {
    const lower = name.toLowerCase();
    const prefix = DATAFRAME_COMMANDS.find(command => command.name.startsWith(lower) && lower.length >= 2);
    if (prefix) return prefix.name;
    const palette = DATAFRAME_PALETTE.find(entry => normalizeDataFrameQuery(entry.command).startsWith(lower) && lower.length >= 2);
    return palette?.label;
}
