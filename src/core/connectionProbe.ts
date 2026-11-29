import type { NzConnection } from '../types';

/**
 * Cheap statement used to prove that a cached tab socket still reaches the
 * server. Netezza exposes it without touching user tables or permissions.
 */
export const PERSISTENT_CONNECTION_PROBE_SQL = 'SELECT CURRENT_SID';

/** The driver rejects a second command on a socket that is still busy. */
export function isBusyConnectionError(error: unknown): boolean {
    if (!(error instanceof Error)) return false;
    return error.message.includes('Connection is already executing a command');
}

export interface ConnectionProbeOptions {
    /** Overrides the driver's command timeout for the probe only. */
    timeoutSeconds?: number;
}

/**
 * Runs the liveness statement and drains its single row. Callers decide what a
 * failure means; this helper never closes or mutates the connection.
 */
export async function probeConnectionLiveness(
    connection: NzConnection,
    options?: ConnectionProbeOptions,
): Promise<void> {
    const command = connection.createCommand(PERSISTENT_CONNECTION_PROBE_SQL);
    if (options?.timeoutSeconds !== undefined) {
        command.commandTimeout = options.timeoutSeconds;
    }
    const reader = await command.executeReader();
    try {
        await reader.read();
    } finally {
        await reader.close();
    }
}
