import * as vscode from 'vscode';
import { scheduleBackgroundMaintenance } from '../../activation/backgroundMaintenance';
import { removeAbandonedClipboardImportSources } from '../../import/clipboardImportSource';
import { removeAbandonedDroppedImportSources } from '../../import/droppedImportSource';
import { tempFileRegistry } from '../../core/tempFileRegistry';

jest.mock('../../import/clipboardImportSource', () => ({
    removeAbandonedClipboardImportSources: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../import/droppedImportSource', () => ({
    removeAbandonedDroppedImportSources: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../core/tempFileRegistry', () => ({
    tempFileRegistry: { cleanupOrphanedFiles: jest.fn() },
}));
const mockLogger = { warn: jest.fn() };
jest.mock('../../utils/logger', () => ({
    tryGetLogger: jest.fn(() => mockLogger),
}));

function makeContext(): vscode.ExtensionContext {
    return { subscriptions: [] } as unknown as vscode.ExtensionContext;
}

describe('activation/backgroundMaintenance', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        jest.clearAllMocks();
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('runs storage cleanup after activation has returned', async () => {
        const context = makeContext();
        scheduleBackgroundMaintenance(context, '/storage', () => false);

        expect(removeAbandonedClipboardImportSources).not.toHaveBeenCalled();
        expect(removeAbandonedDroppedImportSources).not.toHaveBeenCalled();

        await jest.advanceTimersByTimeAsync(1_500);

        expect(removeAbandonedClipboardImportSources).toHaveBeenCalledWith('/storage', {
            minAgeMs: 24 * 60 * 60 * 1000,
        });
        expect(removeAbandonedDroppedImportSources).toHaveBeenCalledWith('/storage');
        expect(tempFileRegistry.cleanupOrphanedFiles).toHaveBeenCalledTimes(1);
    });

    it('skips cleanup while the extension is shutting down', async () => {
        const context = makeContext();
        scheduleBackgroundMaintenance(context, '/storage', () => true);

        await jest.advanceTimersByTimeAsync(1_500);

        expect(removeAbandonedClipboardImportSources).not.toHaveBeenCalled();
        expect(removeAbandonedDroppedImportSources).not.toHaveBeenCalled();
        expect(tempFileRegistry.cleanupOrphanedFiles).not.toHaveBeenCalled();
    });

    it('cancels the pending cleanup when the subscription is disposed', async () => {
        const context = makeContext();
        scheduleBackgroundMaintenance(context, '/storage', () => false);

        for (const subscription of context.subscriptions) {
            subscription.dispose();
        }
        await jest.advanceTimersByTimeAsync(1_500);

        expect(removeAbandonedClipboardImportSources).not.toHaveBeenCalled();
    });

    it('does nothing when the host has no storage directory', () => {
        const context = makeContext();

        scheduleBackgroundMaintenance(context, undefined, () => false);

        expect(context.subscriptions).toEqual([]);
    });

    it('stops between cleanup phases when shutdown begins', async () => {
        const context = makeContext();
        let shuttingDown = false;
        (removeAbandonedClipboardImportSources as jest.Mock).mockImplementationOnce(async () => {
            shuttingDown = true;
        });
        scheduleBackgroundMaintenance(context, '/storage', () => shuttingDown);

        await jest.advanceTimersByTimeAsync(1_500);

        expect(removeAbandonedClipboardImportSources).toHaveBeenCalledTimes(1);
        expect(removeAbandonedDroppedImportSources).not.toHaveBeenCalled();
        expect(tempFileRegistry.cleanupOrphanedFiles).not.toHaveBeenCalled();
    });

    it('stops before orphaned result cleanup when shutdown begins', async () => {
        const context = makeContext();
        let shuttingDown = false;
        (removeAbandonedDroppedImportSources as jest.Mock).mockImplementationOnce(async () => {
            shuttingDown = true;
        });
        scheduleBackgroundMaintenance(context, '/storage', () => shuttingDown);

        await jest.advanceTimersByTimeAsync(1_500);

        expect(removeAbandonedClipboardImportSources).toHaveBeenCalledTimes(1);
        expect(removeAbandonedDroppedImportSources).toHaveBeenCalledTimes(1);
        expect(tempFileRegistry.cleanupOrphanedFiles).not.toHaveBeenCalled();
    });

    it('logs cleanup failures without blocking later phases', async () => {
        const context = makeContext();
        (removeAbandonedClipboardImportSources as jest.Mock).mockRejectedValueOnce(new Error('clipboard busy'));
        (removeAbandonedDroppedImportSources as jest.Mock).mockRejectedValueOnce('drop busy');
        (tempFileRegistry.cleanupOrphanedFiles as jest.Mock).mockImplementationOnce(() => {
            throw new Error('registry busy');
        });
        scheduleBackgroundMaintenance(context, '/storage', () => false);

        await jest.advanceTimersByTimeAsync(1_500);

        expect(mockLogger.warn).toHaveBeenCalledWith(
            'Netezza extension: Could not remove abandoned clipboard import snapshots: clipboard busy',
        );
        expect(mockLogger.warn).toHaveBeenCalledWith(
            'Netezza extension: Could not remove abandoned dropped import files: drop busy',
        );
        expect(mockLogger.warn).toHaveBeenCalledWith(
            'Netezza extension: Could not clean up orphaned disk-backed result files: registry busy',
        );
    });
});
