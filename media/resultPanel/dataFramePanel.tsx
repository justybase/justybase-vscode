// The DataFrame inspector: a small pandas-shaped REPL over the rows the grid
// already holds. It never runs Python and never asks the host for more data.

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import { MenuIcon } from '@justybase/ui-react';
import { filterDataFramePalette } from './dataframe/catalog.js';
import type { DataFramePaletteEntry } from './dataframe/catalog.js';
import { formatOutputText } from './dataframe/format.js';
import { isDataFrameCompletion, parseDataFrameCommand } from './dataframe/parseCommand.js';
import { runDataFrameCommand } from './dataframe/run.js';
import type { DataFrameOutput, DataFrameSource } from './dataframe/types.js';

interface DataFrameEntry {
    readonly id: number;
    readonly command: string;
    readonly ok: boolean;
    readonly output: DataFrameOutput;
    readonly hint?: string;
}

export interface DataFramePanelProps {
    readonly source: DataFrameSource;
    /** Last command run for this result set, so reopening continues where the user stopped. */
    readonly initialCommand?: string;
    readonly onCommand: (command: string) => void;
    readonly onCopy: (text: string) => void;
    readonly onClose: () => void;
}

const GROUPS: readonly { readonly group: 'method' | 'property'; readonly label: string }[] = [
    { group: 'property', label: 'Properties' },
    { group: 'method', label: 'Methods' },
];

/** Scope line: rows, columns, and how much of the result the page actually holds. */
export function describeDataFrameScope(source: DataFrameSource): string {
    const rows = source.rows.length.toLocaleString('en-US');
    const parts = [`${rows} ${source.rows.length === 1 ? 'row' : 'rows'} × ${source.columns.length} column${source.columns.length === 1 ? '' : 's'}`];
    if (source.rows.length !== source.loadedRows) {
        parts.push(`filtered from ${source.loadedRows.toLocaleString('en-US')} loaded`);
    }
    if (source.diskBacked) {
        parts.push(source.totalRows !== undefined && source.totalRows > source.loadedRows
            ? `SQLite result · page ${source.loadedRows.toLocaleString('en-US')} of ${source.totalRows.toLocaleString('en-US')}`
            : 'SQLite result');
    }
    return parts.join(' · ');
}

export function DataFramePanel({
    source,
    initialCommand,
    onCommand,
    onCopy,
    onClose,
}: DataFramePanelProps): ReactNode {
    const [draft, setDraft] = useState(initialCommand ?? 'df.');
    const [entries, setEntries] = useState<readonly DataFrameEntry[]>([]);
    const [activeSuggestion, setActiveSuggestion] = useState(0);
    const [listDismissed, setListDismissed] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);
    const logRef = useRef<HTMLDivElement>(null);
    const cacheRef = useRef(new Map<string, DataFrameOutput>());
    const nextEntryId = useRef(1);
    const listId = useId();

    const suggestions = useMemo(() => filterDataFramePalette(draft), [draft]);
    const listOpen = !listDismissed;
    const highlighted = suggestions.length === 0
        ? undefined
        : suggestions[Math.min(activeSuggestion, suggestions.length - 1)];

    useEffect(() => {
        const input = inputRef.current;
        input?.focus();
        input?.select();
    }, []);

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') onClose();
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
    }, [onClose]);

    useEffect(() => {
        const log = logRef.current;
        const last = log?.lastElementChild;
        if (!log || !last) return;
        // Show the newest command from its first line: a describe() table is
        // taller than the log, and jumping to the bottom hid the count/mean rows.
        const logRect = log.getBoundingClientRect();
        const lastRect = last.getBoundingClientRect();
        log.scrollTop += lastRect.top - logRect.top;
    }, [entries]);

    useEffect(() => {
        if (!listOpen) return;
        const node = document.getElementById(`${listId}-${activeSuggestion}`);
        if (node && typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'nearest' });
    }, [activeSuggestion, listId, listOpen, suggestions.length]);

    const push = (entry: Omit<DataFrameEntry, 'id'>): void => {
        const id = nextEntryId.current;
        nextEntryId.current += 1;
        setEntries(previous => [...previous, { ...entry, id }]);
    };

    const runCommand = (raw: string): void => {
        const text = raw.trim();
        if (text === '') return;
        setDraft(text);
        setListDismissed(true);
        const cacheKey = `${source.rows.length}:${source.rowIndices.length}:${text.toLowerCase()}`;
        const cached = cacheRef.current.get(cacheKey);
        if (cached) {
            push({ command: text, ok: true, output: cached });
            onCommand(text);
            return;
        }
        const parsed = parseDataFrameCommand(text);
        if (parsed.kind === 'error') {
            push({
                command: parsed.text === '' ? text : parsed.text,
                ok: false,
                output: { kind: 'text', lines: [parsed.message] },
                ...(parsed.hint === undefined ? {} : { hint: parsed.hint }),
            });
            return;
        }
        const output = runDataFrameCommand(source, parsed);
        cacheRef.current.set(cacheKey, output);
        push({ command: text, ok: true, output });
        onCommand(text);
    };

    const submit = (): void => {
        if (draft.trim() === '') return;
        const parsed = parseDataFrameCommand(draft);
        if (parsed.kind === 'error' && highlighted && isDataFrameCompletion(parsed, highlighted.command)) {
            runCommand(highlighted.command);
            return;
        }
        runCommand(draft);
    };

    const pick = (entry: DataFramePaletteEntry): void => {
        setActiveSuggestion(Math.max(0, suggestions.indexOf(entry)));
        runCommand(entry.command);
        inputRef.current?.focus();
    };

    const complete = (entry: DataFramePaletteEntry): void => {
        setDraft(entry.command);
        setListDismissed(true);
        inputRef.current?.focus();
    };

    const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            if (listOpen) setListDismissed(true);
            else onClose();
            return;
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!listOpen) {
                setListDismissed(false);
                return;
            }
            if (suggestions.length === 0) return;
            const step = event.key === 'ArrowDown' ? 1 : -1;
            const current = Math.min(activeSuggestion, suggestions.length - 1);
            setActiveSuggestion((current + step + suggestions.length) % suggestions.length);
            return;
        }
        if (event.key === 'Tab') {
            if (!listOpen || !highlighted) return;
            event.preventDefault();
            complete(highlighted);
            return;
        }
        if (event.key === 'Enter') {
            event.preventDefault();
            submit();
        }
    };

    const copyLast = (): void => {
        const last = [...entries].reverse().find(entry => entry.ok);
        if (last) onCopy(formatOutputText(last.output));
    };

    const clear = (): void => {
        setEntries([]);
        cacheRef.current.clear();
        inputRef.current?.focus();
    };

    return <div className="ui-df-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
        <section className="ui-df-dialog" role="dialog" aria-modal="true" aria-labelledby={`${listId}-title`}>
            <header className="ui-df-header">
                <div>
                    <h2 id={`${listId}-title`}>DataFrame</h2>
                    <span title={describeDataFrameScope(source)}>{describeDataFrameScope(source)}</span>
                </div>
                <button type="button" className="ui-df-close" aria-label="Close DataFrame" title="Close" onClick={onClose}>
                    <MenuIcon name="x" />
                </button>
            </header>
            <div className="ui-df-command">
                <span className="ui-df-prompt" aria-hidden="true">&gt;</span>
                <input
                    ref={inputRef}
                    className="ui-df-input"
                    value={draft}
                    placeholder="df."
                    spellCheck={false}
                    autoComplete="off"
                    role="combobox"
                    aria-expanded={listOpen}
                    aria-controls={`${listId}-list`}
                    aria-autocomplete="list"
                    aria-label="DataFrame command"
                    aria-activedescendant={listOpen && highlighted ? `${listId}-${suggestions.indexOf(highlighted)}` : undefined}
                    onChange={event => { setDraft(event.target.value); setActiveSuggestion(0); setListDismissed(false); }}
                    onFocus={() => setListDismissed(false)}
                    onKeyDown={handleKeyDown}
                />
            </div>
            {listOpen && suggestions.length > 0 && <div className="ui-df-list" id={`${listId}-list`} role="listbox" aria-label="DataFrame commands">
                {GROUPS.map(group => {
                    const groupEntries = suggestions.filter(entry => entry.group === group.group);
                    if (groupEntries.length === 0) return null;
                    return <div className="ui-df-group" role="group" aria-label={group.label} key={group.group}>
                        <span className="ui-df-group-label" role="presentation">{group.label}</span>
                        {groupEntries.map(entry => {
                            const index = suggestions.indexOf(entry);
                            return <div
                                key={entry.key}
                                id={`${listId}-${index}`}
                                role="option"
                                aria-selected={index === Math.min(activeSuggestion, suggestions.length - 1)}
                                className={`ui-df-option${index === Math.min(activeSuggestion, suggestions.length - 1) ? ' ui-df-option-active' : ''}`}
                                onMouseDown={event => { event.preventDefault(); pick(entry); }}
                                onMouseEnter={() => setActiveSuggestion(index)}
                            >
                                <code>{entry.label}</code>
                                <span>{entry.summary}</span>
                            </div>;
                        })}
                    </div>;
                })}
            </div>}
            <div className={`ui-df-log${listOpen ? ' ui-df-log-hidden' : ''}`} ref={logRef} role="log" aria-live="polite" aria-label="DataFrame results">
                {entries.length === 0
                    ? <p className="ui-df-empty">Pick a command from the list, or type one after the prompt.</p>
                    : entries.map(entry => {
                        const align = entry.output.kind === 'table' ? entry.output.align : 'left';
                        return <article className={`ui-df-entry${entry.ok ? '' : ' ui-df-entry-error'}`} key={entry.id}>
                            <header className="ui-df-entry-header">
                                <code>&gt; {entry.command}</code>
                                <button
                                    type="button"
                                    className="ui-df-rerun"
                                    aria-label={`Run ${entry.command} again`}
                                    title="Run again"
                                    onClick={() => runCommand(entry.command)}
                                >↻</button>
                            </header>
                            {entry.output.kind === 'text'
                                ? <pre className="ui-df-pre">{entry.output.lines.join('\n')}</pre>
                                : <div className="ui-df-table-wrap"><table className="ui-df-table">
                                    <thead>
                                        <tr>{entry.output.columns.map((column, index) => <th key={`${column}:${index}`} scope="col" className={align === 'right' && index > 0 ? 'ui-df-num' : undefined}>{column}</th>)}</tr>
                                    </thead>
                                    <tbody>
                                        {entry.output.rows.map(row => <tr key={row.label}>
                                            <th scope="row" className={align === 'right' ? 'ui-df-num' : undefined}>{row.label}</th>
                                            {row.cells.map((cell, index) => <td key={index} className={align === 'right' ? 'ui-df-num' : undefined}>{cell}</td>)}
                                        </tr>)}
                                    </tbody>
                                </table></div>}
                            {entry.hint !== undefined && <p className="ui-df-hint">{entry.hint}</p>}
                            {entry.output.note !== undefined && <p className="ui-df-note">{entry.output.note}</p>}
                        </article>;
                    })}
            </div>
            <footer className="ui-df-footer">
                <button type="button" onClick={copyLast} disabled={entries.length === 0}>
                    <MenuIcon name="copy" /> Copy
                </button>
                <button type="button" onClick={clear} disabled={entries.length === 0}>Clear</button>
                <button type="button" onClick={onClose}>Close</button>
            </footer>
        </section>
    </div>;
}
