import type {
  NzConnection,
  NzCommand,
  NzConnectionConfig,
  NzDataReader,
} from '@justybase/netezza-driver';

export type NetezzaDriverConnection = NzConnection;
export type NetezzaDriverCommand = NzCommand;
export type NetezzaDriverReader = NzDataReader;
export type NetezzaDriverConfig = NzConnectionConfig;

/**
 * Security level accepted by the driver's handshake.
 *
 * Derived from the driver config so a driver-side widening or rename cannot
 * silently drift from the local profiles. Since driver 4.0.0 the value is a
 * closed union and an unknown level throws in the constructor instead of
 * degrading a secured session to plaintext.
 */
export type NetezzaSecurityLevel = NonNullable<NzConnectionConfig['securityLevel']>;

/**
 * TLS mode accepted by the driver's certificate policy resolver.
 *
 * Driver 4.0.0 separated the handshake security level from the certificate
 * policy. Sending only `securityLevel` leaves `verifyHostname` false, so a
 * profile that promises hostname validation has to send `sslMode` as well.
 */
export type NetezzaSslMode = NonNullable<NzConnectionConfig['sslMode']>;

export interface NetezzaDriverOptions {
  connectionTimeout?: number;
  clientType?: number;
}

/** The only production module boundary that imports the Netezza driver. */
export function getNetezzaConnectionConstructor(): typeof NzConnection {
  // Keep driver initialization deferred until a Netezza connection is needed.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const driver = require('@justybase/netezza-driver') as typeof import('@justybase/netezza-driver');
  return driver.NzConnection;
}

export function createNetezzaConnection(
  details: NetezzaDriverConfig,
  options: NetezzaDriverOptions = {},
): NetezzaDriverConnection {
  const Connection = getNetezzaConnectionConstructor();
  return new Connection({
    ...details,
    clientType: options.clientType ?? details.clientType ?? 11, // Driver ClientTypeId.SqlDotnet.
    ...(options.connectionTimeout === undefined ? {} : { connectionTimeout: options.connectionTimeout }),
  });
}

export async function createConnectedNetezzaConnection(
  details: NetezzaDriverConfig,
  options: NetezzaDriverOptions = {},
): Promise<NetezzaDriverConnection> {
  const connection = createNetezzaConnection(details, options);
  try {
    await connection.connect();
    return connection;
  } catch (error: unknown) {
    try {
      await connection.close();
    } catch {
      // Preserve the original connection failure.
    }
    throw error;
  }
}
