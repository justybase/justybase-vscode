/** @jest-environment jsdom */
import '@testing-library/jest-dom';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { DataFramePanel } from '../dataFramePanel.js';
import type { DataFrameSource } from '../dataframe/types.js';

const SOURCE: DataFrameSource = {
    columns: [{ name: 'ID', type: 'INTEGER' }, { name: 'NAME', type: 'VARCHAR' }],
    rows: [[1, 'Ann'], [2, 'Bob'], [3, null]],
    rowIndices: [0, 1, 2],
    loadedRows: 3,
    totalRows: 3,
    diskBacked: false,
};

interface Harness {
    readonly input: HTMLElement;
    readonly onCommand: jest.Mock;
    readonly onCopy: jest.Mock;
    readonly onClose: jest.Mock;
}

function setup(source: DataFrameSource = SOURCE, initialCommand?: string): Harness {
    const onCommand = jest.fn();
    const onCopy = jest.fn();
    const onClose = jest.fn();
    render(<DataFramePanel
        source={source}
        initialCommand={initialCommand}
        onCommand={onCommand}
        onCopy={onCopy}
        onClose={onClose}
    />);
    return { input: screen.getByRole('combobox', { name: 'DataFrame command' }), onCommand, onCopy, onClose };
}

function run(input: HTMLElement, command: string): void {
    fireEvent.change(input, { target: { value: command } });
    fireEvent.keyDown(input, { key: 'Enter' });
}

describe('DataFrame panel', () => {
    afterEach(cleanup);

    it('shows the scope and splits the palette into properties and methods', () => {
        setup();

        expect(screen.getByRole('dialog', { name: 'DataFrame' })).toBeInTheDocument();
        expect(screen.getByText('3 rows × 2 columns')).toBeInTheDocument();
        expect(screen.getByText('Properties')).toBeInTheDocument();
        expect(screen.getByText('Methods')).toBeInTheDocument();
        expect(screen.getByText('df.shape')).toBeInTheDocument();
        expect(screen.getByText('df.head(n=5)')).toBeInTheDocument();
        expect(screen.getByText('df.info()')).toBeInTheDocument();
    });

    it('filters the palette as the user types and keeps the focus on the input', () => {
        const { input } = setup();

        fireEvent.change(input, { target: { value: 'df.de' } });
        expect(screen.getByText('df.describe()')).toBeInTheDocument();
        expect(screen.queryByText('df.shape')).not.toBeInTheDocument();

        fireEvent.change(input, { target: { value: 'df.isnas' } });
        expect(screen.getByText('df.isna().sum()')).toBeInTheDocument();
    });

    it('runs a command on Enter and keeps the output in the log', () => {
        const { input, onCommand } = setup();

        run(input, 'df.shape');

        expect(screen.getByText('(3, 2)')).toBeInTheDocument();
        expect(screen.getByText('> df.shape')).toBeInTheDocument();
        expect(onCommand).toHaveBeenCalledWith('df.shape');
        // Running hides the palette so the representation is readable.
        expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    });

    it('accepts a highlighted completion for a typed prefix', () => {
        const { input, onCommand } = setup();

        run(input, 'df.sha');

        expect(input).toHaveValue('df.shape');
        expect(screen.getByText('(3, 2)')).toBeInTheDocument();
        expect(onCommand).toHaveBeenCalledWith('df.shape');
    });

    it('teaches the method/property split instead of failing silently', () => {
        const { input, onCommand } = setup();

        run(input, 'df.head');
        expect(screen.getByText('df.head is a method — call it with parentheses.')).toBeInTheDocument();
        expect(screen.getByText(/Try df\.head\(\)/)).toBeInTheDocument();

        run(input, 'df.shape()');
        expect(screen.getByText("TypeError: 'tuple' object is not callable")).toBeInTheDocument();
        expect(screen.getByText('df.shape is a property — remove the parentheses.')).toBeInTheDocument();

        run(input, 'df.nope');
        expect(screen.getByText("AttributeError: 'DataFrame' object has no attribute 'nope'")).toBeInTheDocument();
        expect(onCommand).not.toHaveBeenCalled();
    });

    it('completes with Tab without running', () => {
        const { input, onCommand } = setup();

        fireEvent.change(input, { target: { value: 'df.hea' } });
        fireEvent.keyDown(input, { key: 'Tab' });

        expect(input).toHaveValue('df.head()');
        expect(onCommand).not.toHaveBeenCalled();
    });

    it('runs a palette entry on click', () => {
        const { onCommand } = setup();

        fireEvent.mouseDown(screen.getByRole('option', { name: /df\.info/ }));

        expect(screen.getByText(/RangeIndex: 3 entries, 0 to 2/)).toBeInTheDocument();
        expect(onCommand).toHaveBeenCalledWith('df.info()');
    });

    it('renders a preview table with pandas NULL and keeps the row labels', () => {
        const { input } = setup();

        run(input, 'df.head()');

        const table = screen.getByRole('table');
        expect(within(table).getByRole('columnheader', { name: 'ID' })).toBeInTheDocument();
        expect(within(table).getByText('NaN')).toBeInTheDocument();
        expect(within(table).getByRole('rowheader', { name: '2' })).toBeInTheDocument();
    });

    it('copies the last representation as plain text', () => {
        const { input, onCopy } = setup();

        run(input, 'df.shape');
        fireEvent.click(screen.getByRole('button', { name: 'Copy' }));

        expect(onCopy).toHaveBeenCalledWith('(3, 2)');
    });

    it('closes the palette first, then the dialog, on Escape', () => {
        const { input, onClose } = setup();

        fireEvent.keyDown(input, { key: 'Escape' });
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

        fireEvent.keyDown(input, { key: 'Escape' });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('resumes with the last command and marks a filtered or paged scope', () => {
        const paged: DataFrameSource = {
            columns: SOURCE.columns,
            rows: [SOURCE.rows[0], SOURCE.rows[2]],
            rowIndices: [0, 2],
            loadedRows: 3,
            totalRows: 250_000,
            diskBacked: true,
        };
        setup(paged, 'df.shape');

        expect(screen.getByRole('combobox', { name: 'DataFrame command' })).toHaveValue('df.shape');
        expect(screen.getByText('2 rows × 2 columns · filtered from 3 loaded · SQLite result · page 3 of 250,000')).toBeInTheDocument();
    });
});
