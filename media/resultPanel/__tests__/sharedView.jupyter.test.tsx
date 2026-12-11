const posted: Array<Record<string, unknown>> = [];

jest.mock('../protocol.js', () => {
    const actual = jest.requireActual('../protocol.js');
    return {
        ...actual,
        postHostMessage: jest.fn((message: Record<string, unknown>) => {
            posted.push(message);
        }),
    };
});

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

afterEach(() => {
    cleanup();
    disposeSharedResultPanel();
    document.body.innerHTML = '';
    document.head.querySelectorAll('#justybase-shared-result-panel-styles').forEach(node => node.remove());
    posted.length = 0;
});

describe('Result to Jupyter notebook', () => {
    it('posts exportJupyterNotebook for the active result set', () => {
        const controller = new SharedResultPanelController();
        controller.handleHostMessage(hydrateMessage([{
            resultSetId: 'nb-result',
            columns: [{ name: 'ID', type: 'INTEGER' }],
            data: [[1]],
            totalRowCount: 1,
            sql: 'SELECT ID FROM PEOPLE',
        }]));
        render(<SharedResultPanelApp controller={controller} />);

        fireEvent.click(screen.getByRole('button', { name: 'More result actions' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'To Jupyter notebook…' }));

        expect(posted).toContainEqual(
            expect.objectContaining({ command: 'exportJupyterNotebook', sourceUri: 'file:///query.sql' }),
        );
        const message = posted.find(item => item.command === 'exportJupyterNotebook');
        expect(message?.resultSetIndex).toBe(0);
        controller.dispose();
    });
});
