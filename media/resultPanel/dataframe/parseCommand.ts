// Parses one DataFrame command. The grammar is deliberately tiny
// (`df.<name>` or `df.<name>(args)`), but the failures teach the pandas
// property/method split instead of returning a generic syntax error.

import {
    DATAFRAME_MAX_PREVIEW_ROWS,
    closestDataFrameCommand,
    findDataFrameCommand,
    paletteForCommand,
} from './catalog.js';

export type DataFrameCommandId =
    | 'shape'
    | 'columns'
    | 'dtypes'
    | 'size'
    | 'empty'
    | 'index'
    | 'head'
    | 'tail'
    | 'info'
    | 'describe'
    | 'isnaSum'
    | 'nunique'
    | 'memoryUsage';

export interface DataFrameRunCommand {
    readonly kind: 'run';
    readonly id: DataFrameCommandId;
    readonly text: string;
    /** rows for head/tail */
    readonly count?: number;
    readonly includeAll?: boolean;
}

export type DataFrameParseErrorReason = 'unknown' | 'missing-call' | 'unexpected-call' | 'bad-arguments' | 'bad-syntax';

export interface DataFrameParseError {
    readonly kind: 'error';
    readonly text: string;
    readonly reason: DataFrameParseErrorReason;
    readonly message: string;
    readonly hint?: string;
    /** Attribute as typed, so the panel can accept a highlighted completion. */
    readonly name?: string;
    readonly suggestion?: string;
}

export type DataFrameParseResult = DataFrameRunCommand | DataFrameParseError;

const ISNA_SUM_PATTERN = /^df\s*\.\s*isna\s*\(\s*\)\s*\.\s*sum\s*\(\s*\)$/i;
const COMMAND_PATTERN = /^df\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:\(\s*([^()]*?)\s*\))?$/i;
const STATE_BY_NAME: Readonly<Record<string, DataFrameCommandId>> = {
    shape: 'shape',
    columns: 'columns',
    dtypes: 'dtypes',
    size: 'size',
    empty: 'empty',
    index: 'index',
    head: 'head',
    tail: 'tail',
    info: 'info',
    describe: 'describe',
    nunique: 'nunique',
    memory_usage: 'memoryUsage',
};

function run(id: DataFrameCommandId, text: string, extra: { count?: number; includeAll?: boolean } = {}): DataFrameRunCommand {
    return {
        kind: 'run',
        id,
        text,
        ...(extra.count === undefined ? {} : { count: extra.count }),
        ...(extra.includeAll === undefined ? {} : { includeAll: extra.includeAll }),
    };
}

function fail(
    text: string,
    reason: DataFrameParseErrorReason,
    message: string,
    extra: { hint?: string; name?: string; suggestion?: string } = {},
): DataFrameParseError {
    return {
        kind: 'error',
        text,
        reason,
        message,
        ...(extra.hint === undefined ? {} : { hint: extra.hint }),
        ...(extra.name === undefined ? {} : { name: extra.name }),
        ...(extra.suggestion === undefined ? {} : { suggestion: extra.suggestion }),
    };
}

function compactArguments(raw: string): string {
    return raw.replace(/\s+/g, '').replace(/['"]/g, '').toLowerCase();
}

function parseCount(name: string, rawArguments: string, text: string): DataFrameRunCommand | DataFrameParseError {
    const compact = compactArguments(rawArguments);
    let count = 5;
    if (compact !== '') {
        const match = /^(?:n=)?(\d+)$/.exec(compact);
        if (!match) {
            return fail(text, 'bad-arguments', `TypeError: ${name}() only accepts a whole number of rows.`,
                { hint: `For example df.${name}(10).` });
        }
        count = Number(match[1]);
        if (count > DATAFRAME_MAX_PREVIEW_ROWS) {
            return fail(text, 'bad-arguments', `ValueError: ${name}() shows at most ${DATAFRAME_MAX_PREVIEW_ROWS} rows here.`,
                { hint: 'Use the grid for larger previews.' });
        }
    }
    return run(name === 'head' ? 'head' : 'tail', text, { count });
}

function parseDescribe(rawArguments: string, text: string): DataFrameRunCommand | DataFrameParseError {
    const compact = compactArguments(rawArguments);
    if (compact === '') return run('describe', text, { includeAll: false });
    if (compact === 'include=all' || compact === 'all') return run('describe', text, { includeAll: true });
    return fail(text, 'bad-arguments', `TypeError: describe() got an unexpected argument "${rawArguments}".`,
        { hint: "Use df.describe() or df.describe(include='all')." });
}

export function parseDataFrameCommand(input: string): DataFrameParseResult {
    const text = input.trim().replace(/;+\s*$/, '');
    if (text === '') {
        return fail(text, 'bad-syntax', 'Enter a DataFrame command, for example df.shape.');
    }
    if (/^df\s*$/i.test(text)) {
        return fail(text, 'bad-syntax', 'Enter a command after df.',
            { hint: 'Type df. to list every command.' });
    }
    if (ISNA_SUM_PATTERN.test(text)) {
        return run('isnaSum', text);
    }

    const match = COMMAND_PATTERN.exec(text);
    if (!match) {
        return fail(text, 'bad-syntax', `Could not read "${text}".`,
            { hint: 'Use df.<name> for a property or df.<name>() for a method.' });
    }

    const rawName = match[1];
    const name = rawName.toLowerCase();
    const called = match[2] !== undefined;
    const rawArguments = match[2] ?? '';
    const spec = findDataFrameCommand(name);

    if (!spec) {
        const suggestion = closestDataFrameCommand(name);
        return fail(text, 'unknown', `AttributeError: 'DataFrame' object has no attribute '${rawName}'`,
            {
                name,
                ...(suggestion === undefined ? {} : { suggestion }),
                hint: 'Type df. to list every command.',
            });
    }

    if (spec.group === 'property') {
        if (called) {
            return fail(text, 'unexpected-call', `TypeError: '${spec.pandasType}' object is not callable`,
                { hint: `df.${spec.name} is a property — remove the parentheses.` });
        }
        return run(STATE_BY_NAME[spec.name], text);
    }

    if (!called) {
        const palette = paletteForCommand(spec.name);
        return fail(text, 'missing-call', `df.${spec.name} is a method — call it with parentheses.`,
            {
                name,
                ...(palette === undefined ? {} : { hint: `Try ${palette.command} — ${palette.summary.toLowerCase()}.` }),
            });
    }

    if (spec.name === 'head' || spec.name === 'tail') {
        return parseCount(spec.name, rawArguments, text);
    }
    if (spec.name === 'describe') {
        return parseDescribe(rawArguments, text);
    }
    if (rawArguments !== '') {
        return fail(text, 'bad-arguments', `TypeError: ${spec.name}() does not take arguments here.`,
            { hint: `Use ${spec.name === 'info' ? 'df.info()' : `df.${spec.name}()`}.` });
    }
    return run(STATE_BY_NAME[spec.name], text);
}

/** Accepts a highlighted completion when the user typed a strict prefix. */
export function isDataFrameCompletion(parsed: DataFrameParseError, completion: string): boolean {
    if (parsed.reason !== 'unknown' || parsed.name === undefined) return false;
    const attribute = completion.replace(/^df\./, '').toLowerCase();
    return attribute.startsWith(parsed.name) && attribute !== parsed.name;
}
