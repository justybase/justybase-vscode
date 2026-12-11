// Dispatches one parsed DataFrame command to its representation. Shape,
// columns, size, empty and index never scan the rows; the statistics commands
// share one scan shape.

import { isNumericDtype } from './dtypes.js';
import { resolveDataFrameDtypes, scanDataFrame } from './compute.js';
import {
    formatColumns,
    formatDescribe,
    formatDtypes,
    formatEmpty,
    formatIndex,
    formatInfo,
    formatMemoryUsage,
    formatNullCounts,
    formatNunique,
    formatPreview,
    formatShape,
    formatSize,
} from './format.js';
import type { DataFrameRunCommand } from './parseCommand.js';
import type { DataFrameOutput, DataFrameSource } from './types.js';

export function runDataFrameCommand(source: DataFrameSource, command: DataFrameRunCommand): DataFrameOutput {
    switch (command.id) {
        case 'shape':
            return formatShape(source.rows.length, source.columns.length);
        case 'columns':
            return formatColumns(source.columns);
        case 'dtypes':
            return formatDtypes(source.columns, resolveDataFrameDtypes(source));
        case 'size':
            return formatSize(source.rows.length, source.columns.length);
        case 'empty':
            return formatEmpty(source.rows.length);
        case 'index':
            return formatIndex(source);
        case 'head':
        case 'tail':
            return formatPreview(source, command.id, command.count ?? 5);
        case 'info':
            return formatInfo(scanDataFrame(source), source);
        case 'describe': {
            // pandas shows the object summary when nothing is numeric, so the
            // distinct data has to be collected even without include='all'.
            const hasNumeric = resolveDataFrameDtypes(source).some(isNumericDtype);
            return formatDescribe(
                scanDataFrame(source, {
                    collectNumeric: true,
                    collectDistinct: command.includeAll === true || !hasNumeric,
                }),
                command.includeAll === true,
            );
        }
        case 'isnaSum':
            return formatNullCounts(scanDataFrame(source));
        case 'nunique':
            return formatNunique(scanDataFrame(source, { collectDistinct: true }));
        case 'memoryUsage':
            return formatMemoryUsage(scanDataFrame(source), source);
    }
}
