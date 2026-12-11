import { encode } from '@msgpack/msgpack';
import '@testing-library/jest-dom';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SharedResultPanelApp, SharedResultPanelController, disposeSharedResultPanel } from '../sharedView.js';

function hydrateMessage(resultSets: unknown[]): unknown {
    return {
        command: 'hydrate',
        data: {
            activeSourceJson: JSON.stringify('file:///query.sql'),
            activeResultSetIndex: 0,
            executingSourcesJson: JSON.stringify([]),
            resultSetsMsgPack: encode(resultSets),
            resultSyncVersion: 3,
        },
    };
}

function peopleResult(): unknown[] {
    return [{
        resultSetId: 'df-result',
        columns: [{ name: 'ID', type: 'INTEGER' }, { name: 'NAME', type: 'VARCHAR' }],
        data: [[1, 'Ann'], [2, 'Bob'], [3, null]],
        totalRowCount: 3,
    }];
}

afterEach(() => {
    cleanup();
    disposeSharedResultPanel();
    document.body.innerHTML = '';
    document.head.querySelectorAll('#justybase-shared-result-panel-styles').forEach(node => node.remove());
});

describe('DataFrame inspector in the shared Result Panel', () => {
    it('exposes the same filtered and sorted rows the grid shows', () => {
        const controller = new SharedResultPanelController();
        controller.handleHostMessage(hydrateMessage(peopleResult()));

        controller.updateView('df-result', { sorting: [{ column: 'ID', descending: true }] });
        const source = controller.getDataFrameSource(controller.activeResult());

        expect(source?.rows.map(row => row[0])).toEqual([3, 2, 1]);
        expect(source?.rowIndices).toEqual([2, 1, 0]);
        expect(source?.loadedRows).toBe(3);
        expect(source?.columns).toEqual([{ name: 'ID', type: 'INTEGER' }, { name: 'NAME', type: 'VARCHAR' }]);

        controller.updateView('df-result', { sorting: [], globalFilter: 'Bob' });
        const filtered = controller.getDataFrameSource(controller.activeResult());
        expect(filtered?.rows.map(row => row[0])).toEqual([2]);
        expect(filtered?.rowIndices).toEqual([1]);

        expect(controller.getDataFrameSource(undefined)).toBeUndefined();
        controller.dispose();
    });

    it('opens from the toolbar, describes the result and remembers the last command', () => {
        const controller = new SharedResultPanelController();
        controller.handleHostMessage(hydrateMessage(peopleResult()));
        render(<SharedResultPanelApp controller={controller} />);

        fireEvent.click(screen.getByRole('button', { name: 'DataFrame commands' }));
        expect(screen.getByRole('dialog', { name: 'DataFrame' })).toBeInTheDocument();
        expect(screen.getByText('3 rows × 2 columns')).toBeInTheDocument();

        const input = screen.getByRole('combobox', { name: 'DataFrame command' });
        fireEvent.change(input, { target: { value: 'df.info()' } });
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(screen.getByText(/RangeIndex: 3 entries, 0 to 2/)).toBeInTheDocument();
        expect(screen.getByText(/2 non-null\s+object/)).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Close' }));
        expect(screen.queryByRole('dialog', { name: 'DataFrame' })).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'DataFrame commands' }));
        expect(screen.getByRole('combobox', { name: 'DataFrame command' })).toHaveValue('df.info()');
        controller.dispose();
    });

    it('offers no DataFrame action without a tabular result', () => {
        const controller = new SharedResultPanelController();
        controller.handleHostMessage(hydrateMessage([]));
        render(<SharedResultPanelApp controller={controller} />);

        expect(screen.queryByRole('button', { name: 'DataFrame commands' })).not.toBeInTheDocument();
        controller.dispose();
    });
});
