import type {
  DatabaseQueryCallbacks,
  DatabaseQueryOptions,
  DatabaseQueryResult,
  MetadataColumn,
  MetadataDatabase,
  MetadataObject,
  MetadataSchema,
} from '@justybase/contracts';
import type { NetezzaSecurityLevel, NetezzaSslMode } from '@justybase/netezza-runtime';

export {
  extractDatabaseErrorDetails,
  hasSqlStateCode,
  isConnectionExceptionSqlState,
  isDatabaseSqlError,
  isEmptyBackendErrorResponse,
  MAX_ERROR_DETAIL_LENGTH,
} from './errorDetails';

export {
  assertDesignerOperationSupported,
  assertDesignerPlanCurrent,
  assertDesignerPlanHasChanges,
  EmptyDesignerPlanError,
  getDesignerCapability,
  hasDesignerOperation,
  isDesignerOperationSupported,
  StaleDesignerSnapshotError,
  UnsupportedDesignerOperationError,
} from './designer';

/** Compatibility aliases retained for API consumers during the runtime move. */
export type QueryCallbacks = DatabaseQueryCallbacks;
export type QueryOptions = DatabaseQueryOptions;
export type QueryResult = DatabaseQueryResult;

export interface NetezzaConnectionDetails {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  /** Closed handshake union introduced by driver 4.0.0. */
  securityLevel?: NetezzaSecurityLevel;
  /** Certificate policy; `verify-full` only checks the hostname when set. */
  sslMode?: NetezzaSslMode;
  sslCerFilePath?: string;
  rejectUnauthorized?: boolean;
  connectionTimeout?: number;
  clientType?: number;
}

export {
  NetezzaRuntime,
  NetezzaRuntimeTargetChangedError,
  executeNetezzaQuery,
  getNetezzaConnectionConstructor,
  createNetezzaConnection,
  createConnectedNetezzaConnection,
  isReadOnlySql,
  listColumns,
  listDatabases,
  listObjects,
  listSchemas,
} from '@justybase/netezza-runtime';
export type {
  NetezzaConnectionDetails as RuntimeNetezzaConnectionDetails,
  NetezzaRuntimeOptions,
  NetezzaRuntimeTarget,
  NetezzaDriverCommand,
  NetezzaDriverConfig,
  NetezzaDriverConnection,
  NetezzaDriverReader,
  NetezzaDriverOptions,
  NetezzaSecurityLevel,
  NetezzaSslMode,
} from '@justybase/netezza-runtime';

export type {
  DatabaseQueryCallbacks,
  DatabaseQueryOptions,
  DatabaseQueryResult,
  MetadataColumn,
  MetadataDatabase,
  MetadataObject,
  MetadataSchema,
};

export {
  ExecutionCancelledError,
  ExecutionBackendError,
  ExecutionDisposedError,
  ExecutionOrchestrator,
  ExecutionResourceScope,
  ExecutionTimeoutError,
  createExecutionId,
  createExecutionOrchestrator,
  isConnectionBrokenError,
} from './execution';
export { isSafeToRetrySql } from './retrySafety';
export type {
  ExecutionBackend,
  ExecutionBackendFailureMetadata,
  ExecutionBackendContext,
  ExecutionHandle,
  ExecutionLogger,
  ExecutionObserver,
  ExecutionOrchestratorOptions,
  ExecutionResource,
  ExecutionScheduler,
  ExecutionSnapshot,
} from './execution';
