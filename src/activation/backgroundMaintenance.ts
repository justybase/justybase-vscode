import * as vscode from 'vscode';
import { removeAbandonedClipboardImportSources } from '../import/clipboardImportSource';
import { removeAbandonedDroppedImportSources } from '../import/droppedImportSource';
import { tryGetLogger } from '../utils/logger';

const BACKGROUND_MAINTENANCE_DELAY_MS = 1_500;

/**
 * Runs storage cleanup after activation has returned control to VS Code.
 * The extension host is interactive before old clipboard/drop snapshots and
 * orphaned disk-result files are scanned and removed.
 */
export function scheduleBackgroundMaintenance(
    context: vscode.ExtensionContext,
    storageDirectory: string | undefined,
    isShuttingDown: () => boolean,
): void {
    if (!storageDirectory) {
        return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
        timer = undefined;
        if (isShuttingDown()) {
            return;
        }
        void runBackgroundMaintenance(storageDirectory, isShuttingDown);
    }, BACKGROUND_MAINTENANCE_DELAY_MS);
    timer.unref?.();

    context.subscriptions.push({
        dispose: () => {
            if (timer) {
                clearTimeout(timer);
                timer = undefined;
            }
        },
    });
}

async function runBackgroundMaintenance(
    storageDirectory: string,
    isShuttingDown: () => boolean,
): Promise<void> {
    try {
        await removeAbandonedClipboardImportSources(storageDirectory, {
            // Deferred cleanup must not delete a snapshot another window staged
            // moments ago while the user is already importing.
            minAgeMs: 24 * 60 * 60 * 1000,
        });
    } catch (error: unknown) {
        tryGetLogger()?.warn(
            `Netezza extension: Could not remove abandoned clipboard import snapshots: ${errorMessage(error)}`,
        );
    }
    if (isShuttingDown()) {
        return;
    }

    try {
        await removeAbandonedDroppedImportSources(storageDirectory);
    } catch (error: unknown) {
        tryGetLogger()?.warn(
            `Netezza extension: Could not remove abandoned dropped import files: ${errorMessage(error)}`,
        );
    }
    if (isShuttingDown()) {
        return;
    }

    try {
        const { tempFileRegistry } = await import('../core/tempFileRegistry');
        tempFileRegistry.cleanupOrphanedFiles();
    } catch (error: unknown) {
        tryGetLogger()?.warn(
            `Netezza extension: Could not clean up orphaned disk-backed result files: ${errorMessage(error)}`,
        );
    }
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
