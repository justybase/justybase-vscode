import type { DatabaseConnectionFormSchema, DatabaseConnectionOptions, DatabaseConnectionFieldSchema, DatabaseConnectionFieldType, DatabaseConnectionFieldOption, DatabaseConnectionOptionValue } from './connectionForm';
import type { DatabaseMetadataProvider, DatabaseColumnQueryOptions, DatabaseForeignKeyColumnReference, DatabaseColumnsWithKeysQuerySet, DatabaseColumnLookupParams, DatabaseMirroredSystemCatalog, DatabaseSourceSearchQueryOptions, DatabaseTableDetailKind, DatabaseTableReportKind, DatabaseReportKind, MetadataColumn, MetadataDatabase, MetadataObject, MetadataSchema, SchemaNodeKind, SchemaTreeNode } from './metadataProvider';
import type { DatabaseDialectTraits, DatabaseIdentifierTraits, DatabaseQualificationTraits, DatabaseCompletionTraits, DatabaseObjectSupportTraits, DatabaseDialectTraitsOverrides, DatabaseThreePartNamePrefix } from './dialectTraits';
import type { DatabaseConnection, DatabaseConnectionConfig, DatabaseConnectionConstructor, DatabaseConnectionStaticConstructor, DatabaseCommand, DatabaseDataReader } from './connection';
import type { DatabaseAdvancedFeatures, DatabaseDdlProvider, DatabaseDdlColumnInfo, DatabaseDdlKeyInfo, DatabaseTableDdlMetadata, DatabaseDdlResult, DatabaseTableDefinitionMetadata, DatabaseTableExpressionField, DatabaseProcedureInfo, DatabaseExternalTableInfo, DatabaseSynonymInfo, DatabaseExternalTableDdlMetadata, DatabaseDdlGenerationMode, DatabaseBatchDDLOptions, DatabaseBatchDDLResult, DatabaseImportDataType, DatabaseColumnTypeChooser, DatabaseImportTypeMapper, DatabaseTuningAdvisor, DatabaseTuningAdvisorInput, DatabaseMaintenanceProvider, DatabaseMaintenanceTarget, DatabaseMaintenanceServices, DatabaseRecreateTableResult, DatabasePartitionInfo, DatabaseCreatePartitionOptions, DatabaseAttachPartitionOptions, DatabaseIndexInfo, DatabaseCreateIndexOptions, DatabaseSessionMonitorServices, DatabaseSessionMonitorProvider, DatabaseCopilotReferenceProvider, DatabaseReferenceTopic, DatabaseExplainOptions, DatabaseExplainProvider, DatabaseQueryProfileProvider, DatabaseStageLocation, DatabaseInlineFileFormatOptions, DatabaseCopyIntoTableOptions, DatabaseCopyIntoStageOptions, DatabaseStageWorkflowProvider, DatabaseImportWizardInput, DatabaseImportExecutionPlan, DatabaseImportWizardProvider } from './advancedFeatures';
import { UnsupportedDesignerOperationError } from './designerCapabilities';
import type { DatabaseDesignerCapabilities, DatabaseDesignerCapability, DatabaseDesignerCapabilityKey, DatabaseDesignerColumn, DatabaseDesignerConstraint, DatabaseDesignerDefinition, DatabaseDesignerDiagnostic, DatabaseDesignerIndex, DatabaseDesignerNativeDefinition, DatabaseDesignerPartition, DatabaseDesignerProvider, DatabaseDesignerRelationalIndex, DatabaseDesignerRequirement, DatabaseDesignerRuntimeContext, DatabaseDesignerTarget, DatabaseDesignerTrigger, DatabaseDesignerTriggerCapability, DatabaseDesignerViewCapability, DatabaseDesignerRoutineCapability, DatabaseObjectSnapshot, DatabaseSchemaChangePlan, DatabaseSchemaChangeStatement, DatabaseViewDesignerDefinition, DatabaseTableDesignerDefinition, DesignerCapabilityReasonCode, DesignerNativeFeature, DesignerOperation, DesignerSupportLevel, DesignerRoutineBodyStyle, DesignerTriggerBodyStyle, DesignerTriggerEvent, DesignerTriggerLevel, DesignerTriggerTiming, DesignerViewReplaceStyle } from './designerCapabilities';

import type { DatabaseKind } from './kind';
export type { DatabaseKind } from './kind';

export const DEFAULT_DATABASE_KIND: DatabaseKind = 'netezza';

const DATABASE_KIND_ALIASES: Readonly<Record<string, DatabaseKind>> = {
  netezza: 'netezza',
  netezzasql: 'netezza',
  nps: 'netezza',
  oracle: 'oracle',
  postgres: 'postgresql',
  postgresql: 'postgresql',
  vertica: 'vertica',
  verticadb: 'vertica',
  snowflake: 'snowflake',
  sqlite: 'sqlite',
  sqlite3: 'sqlite',
  duckdb: 'duckdb',
  'duck db': 'duckdb',
  'duck-db': 'duckdb',
  duck_db: 'duckdb',
  file: 'file',
  files: 'file',
  'file sql': 'file',
  // File extensions are accepted here only as aliases at the File SQL
  // adapter boundary; they are not additional database dialects.
  xlsx: 'file',
  xlsb: 'file',
  csv: 'file',
  parquet: 'file',
  avro: 'file',
  db2: 'db2',
  db2luw: 'db2',
  ibmdb2: 'db2',
  mssql: 'mssql',
  sqlserver: 'mssql',
  'sql server': 'mssql',
  mysql: 'mysql',
  clickhouse: 'clickhouse',
  'click-house': 'clickhouse',
  access: 'access',
  mdb: 'access',
  accdb: 'access',
  msaccess: 'access',
  'ms access': 'access',
};

export function tryNormalizeDatabaseKind(
  value?: string,
): DatabaseKind | undefined {
  if (!value) {
    return undefined;
  }

  return DATABASE_KIND_ALIASES[value.trim().toLowerCase()];
}

export function normalizeDatabaseKind(value?: string): DatabaseKind {
  if (value === undefined || value.trim().length === 0) {
    return DEFAULT_DATABASE_KIND;
  }

  const normalizedKind = tryNormalizeDatabaseKind(value);
  if (!normalizedKind) {
    throw new Error(`Unsupported database kind '${value}'.`);
  }
  return normalizedKind;
}

export const SUPPORTED_DATABASE_KINDS = [
  'netezza',
  'oracle',
  'postgresql',
  'vertica',
  'snowflake',
  'sqlite',
  'duckdb',
  'db2',
  'mssql',
  'mysql',
  'clickhouse',
  'access',
] as const;

export const DATABASE_KIND_DISPLAY_NAMES: Readonly<Partial<Record<DatabaseKind, string>>> = {
  netezza: 'Netezza',
  oracle: 'Oracle',
  postgresql: 'PostgreSQL',
  vertica: 'Vertica',
  snowflake: 'Snowflake',
  sqlite: 'SQLite',
  duckdb: 'DuckDB',
  file: 'File SQL (DuckDB)',
  db2: 'Db2',
  mssql: 'MS SQL Server',
  mysql: 'MySQL',
  clickhouse: 'ClickHouse',
  access: 'Microsoft Access',
};

/** Canonical database choices shared by connection and authoring surfaces. */
export interface DatabaseKindOption {
  readonly value: DatabaseKind;
  readonly label: string;
}

export const DATABASE_KIND_OPTIONS: readonly DatabaseKindOption[] = SUPPORTED_DATABASE_KINDS.map(kind => ({
  value: kind,
  label: DATABASE_KIND_DISPLAY_NAMES[kind] ?? kind,
}));

export { DatabaseConnection, DatabaseCommand, DatabaseDataReader };
export type { DatabaseConnectionConfig, DatabaseConnectionConstructor, DatabaseConnectionStaticConstructor };
export type { DatabaseConnectionFormSchema, DatabaseConnectionOptions, DatabaseConnectionFieldSchema, DatabaseConnectionFieldType, DatabaseConnectionFieldOption, DatabaseConnectionOptionValue };
export type { DatabaseMetadataProvider, DatabaseColumnQueryOptions, DatabaseForeignKeyColumnReference, DatabaseColumnsWithKeysQuerySet, DatabaseColumnLookupParams, DatabaseMirroredSystemCatalog, DatabaseSourceSearchQueryOptions, DatabaseTableDetailKind, DatabaseTableReportKind, DatabaseReportKind, MetadataColumn, MetadataDatabase, MetadataObject, MetadataSchema, SchemaNodeKind, SchemaTreeNode };
export type { DatabaseDialectTraits, DatabaseIdentifierTraits, DatabaseQualificationTraits, DatabaseCompletionTraits, DatabaseObjectSupportTraits, DatabaseDialectTraitsOverrides, DatabaseThreePartNamePrefix };
export type { DatabaseAdvancedFeatures, DatabaseDdlProvider, DatabaseDdlColumnInfo, DatabaseDdlKeyInfo, DatabaseTableDdlMetadata, DatabaseDdlResult, DatabaseTableDefinitionMetadata, DatabaseTableExpressionField, DatabaseProcedureInfo, DatabaseExternalTableInfo, DatabaseSynonymInfo, DatabaseExternalTableDdlMetadata, DatabaseDdlGenerationMode, DatabaseBatchDDLOptions, DatabaseBatchDDLResult, DatabaseImportDataType, DatabaseColumnTypeChooser, DatabaseImportTypeMapper, DatabaseTuningAdvisor, DatabaseTuningAdvisorInput, DatabaseMaintenanceProvider, DatabaseMaintenanceTarget, DatabaseMaintenanceServices, DatabaseRecreateTableResult, DatabasePartitionInfo, DatabaseCreatePartitionOptions, DatabaseAttachPartitionOptions, DatabaseIndexInfo, DatabaseCreateIndexOptions, DatabaseSessionMonitorServices, DatabaseSessionMonitorProvider, DatabaseCopilotReferenceProvider, DatabaseReferenceTopic, DatabaseExplainOptions, DatabaseExplainProvider, DatabaseQueryProfileProvider, DatabaseStageLocation, DatabaseInlineFileFormatOptions, DatabaseCopyIntoTableOptions, DatabaseCopyIntoStageOptions, DatabaseStageWorkflowProvider, DatabaseImportWizardInput, DatabaseImportExecutionPlan, DatabaseImportWizardProvider };
export type { DatabaseDesignerCapabilities, DatabaseDesignerCapability, DatabaseDesignerCapabilityKey, DatabaseDesignerColumn, DatabaseDesignerConstraint, DatabaseDesignerDefinition, DatabaseDesignerDiagnostic, DatabaseDesignerIndex, DatabaseDesignerNativeDefinition, DatabaseDesignerPartition, DatabaseDesignerProvider, DatabaseDesignerRelationalIndex, DatabaseDesignerRequirement, DatabaseDesignerRuntimeContext, DatabaseDesignerTarget, DatabaseDesignerTrigger, DatabaseDesignerTriggerCapability, DatabaseDesignerViewCapability, DatabaseDesignerRoutineCapability, DatabaseObjectSnapshot, DatabaseSchemaChangePlan, DatabaseSchemaChangeStatement, DatabaseViewDesignerDefinition, DatabaseTableDesignerDefinition, DesignerCapabilityReasonCode, DesignerNativeFeature, DesignerOperation, DesignerSupportLevel, DesignerRoutineBodyStyle, DesignerTriggerBodyStyle, DesignerTriggerEvent, DesignerTriggerLevel, DesignerTriggerTiming, DesignerViewReplaceStyle };
export { UnsupportedDesignerOperationError };
export { DATABASE_DESIGNER_CAPABILITY_MANIFESTS, DESIGNER_CAPABILITY_KEYS, DESIGNER_OPERATIONS, getDatabaseDesignerCapabilities, getDesignerCapability, resolveDatabaseDesignerCapabilities } from './designerCapabilities';
export {
  PROVIDER_BACKED_CAPABILITIES,
  PROVIDER_BACKED_CAPABILITY_KEYS,
  findCapabilityDrift,
  isProviderBackedCapability,
  resolveProviderBackedCapabilities,
} from './capabilityManifest';
export type { ProviderBackedCapabilityKey, ProviderBackedFeatureKey } from './capabilityManifest';
export {
  DIALECT_PROMOTION_PROFILES,
  DEFAULT_CONFORMANCE_TARGETS,
  PROMOTION_PARSER_CONSTRUCTION_BUDGET_MS,
  assessDialectPromotion,
  getDialectPromotionProfile,
} from './promotion';
export type {
  DialectConformanceEvidence,
  DialectConformancePriority,
  DialectConformanceTargets,
  DialectPromotionAssessment,
  DialectPromotionEvidence,
  DialectPromotionProfile,
  DialectSupportTier,
} from './promotion';

export interface DatabaseCapabilities {
  supportsExplainPlan: boolean;
  supportsExplainGraph: boolean;
  supportsTuningAdvisor: boolean;
  supportsExternalTables: boolean;
  supportsProcedures: boolean;
  supportsTableMaintenance: boolean;
  supportsSessionMonitor: boolean;
  /** Whether SPU/data-slice distribution and skew metrics are meaningful. */
  supportsDistributionMetrics: boolean;
  /** GENERATE STATISTICS / RUNSTATS / DBMS_STATS style table statistics. */
  supportsTableStatistics: boolean;
  /** VACUUM / REORG / SHRINK style space reclamation. */
  supportsVacuumTable: boolean;
  /** ANALYZE / UPDATE STATISTICS style optimizer statistics refresh. */
  supportsAnalyzeTable: boolean;
  /** REINDEX style index rebuild. */
  supportsReindexTable: boolean;
  /** Netezza GROOM TABLE. */
  supportsGroomTable: boolean;
  /** Netezza data-slice skew inspection. */
  supportsTableSkewCheck: boolean;
  /** TRUNCATE TABLE (or the dialect's fastest full-table clear). */
  supportsTruncateTable: boolean;
  /** COMMENT ON TABLE style table comments. */
  supportsTableComments: boolean;
  /** COMMENT ON COLUMN style column comments. */
  supportsColumnComments: boolean;
  /** GRANT ... ON TABLE style permission grants. */
  supportsGrants: boolean;
  /** ALTER TABLE ... RENAME TO style table renames. */
  supportsTableRename: boolean;
  /** ALTER TABLE ... OWNER TO style owner changes. */
  supportsTableOwnerChange: boolean;
  /** ADD PRIMARY KEY style constraint changes. */
  supportsPrimaryKeyChanges: boolean;
  /** ADD FOREIGN KEY style constraint changes. */
  supportsForeignKeyChanges: boolean;
  /** ADD UNIQUE style constraint changes. */
  supportsUniqueConstraintChanges: boolean;
  /** CREATE/DROP/ATTACH/DETACH partition management. */
  supportsPartitionManagement: boolean;
  /** CREATE/DROP INDEX management. */
  supportsIndexes: boolean;
  /** PostgreSQL storage parameters (fillfactor, tablespaces). */
  supportsTableStorageOptions: boolean;
  /**
   * Whether the Edit Data grid can address a row for UPDATE/DELETE through a
   * stable pseudo-column locator (Netezza/DuckDB `ROWID`). Dialects without
   * one open the same grid read-only instead of issuing `ROWID` SQL.
   */
  supportsRowEditing: boolean;
  /**
   * Whether Edit Data can address rows through the table primary key when the
   * dialect has no `ROWID` pseudo-column. Only tables with a declared primary
   * key become editable; tables without one stay read-only.
   */
  supportsPrimaryKeyRowEditing?: boolean;
  /** SQLite database-level maintenance (VACUUM, integrity_check, ...). */
  supportsSqliteDatabaseMaintenance: boolean;
  /** Schema-wide text/numeric value search script generation. */
  supportsSchemaValueSearch: boolean;
  /** CALL / SELECT routine invocation script generation. */
  supportsCallRoutine: boolean;
  /** Foreign-key based entity-relationship diagram for a schema. */
  supportsErDiagram: boolean;
  /** Catalog-backed dependencies, used-by and impact analysis. */
  supportsDependencyAnalysis: boolean;
  /** Read-only table size / row count report (`buildTableReportQuery(..., 'size')`). */
  supportsTableSizeReport: boolean;
  /** Read-only report of the privileges granted on a table. */
  supportsTablePrivilegesReport: boolean;
  /** Read-only maintenance status (statistics age, reorg/vacuum need, fragmentation). */
  supportsTableMaintenanceReport: boolean;
  /** Read-only report of lock waits / blocking sessions for a database. */
  supportsLockReport: boolean;
  /** Read-only list of invalid (uncompilable) objects in a database. */
  supportsInvalidObjectsReport: boolean;
  /** Refresh of materialized views (Db2: REFRESH DEFERRED materialized query tables). */
  supportsMaterializedViewRefresh: boolean;
  /**
   * Name the dialect uses for the space-reclaim operation behind `vacuumTable`
   * (VACUUM, REORG TABLE, OPTIMIZE TABLE, ALTER TABLE ... MOVE); it picks the
   * menu label. Undefined means "vacuum".
   */
  tableReclaimStyle?: DatabaseTableReclaimStyle;
}

export type DatabaseTableReclaimStyle = 'vacuum' | 'reorg' | 'optimize' | 'move';

export interface DatabaseSqlFunctionSignature {
  name: string;
  parameters: readonly string[];
  description: string;
  /** Optional example shown by authoring clients. */
  example?: string;
  /** Window usage supported by this signature. Required functions always insert OVER. */
  window?: 'required' | 'supported';
}

export interface DatabaseSqlTypeSpec {
  canonical: string;
  paramsMin: number;
  paramsMax: number;
  warnIfNoLength?: boolean;
}

export interface DatabaseSqlValidationProfile {
  /** Dialect identity used when semantic validation resolves ambiguous names. */
  databaseKind?: DatabaseKind;
  builtinFunctions: ReadonlySet<string>;
  systemColumns: ReadonlySet<string>;
  specialBuiltinValues: ReadonlySet<string>;
  getTypeSpec(typeName: string): DatabaseSqlTypeSpec | undefined;
  supportsProcedureAnySizeArgument(typeName: string): boolean;
  syntaxValidationMode?: 'strict' | 'bestEffort';
}

export interface DatabaseSqlFormatterProfile {
  keywords: ReadonlySet<string>;
  clauseKeywords: ReadonlySet<string>;
  newlineBeforeKeywords: ReadonlySet<string>;
  joinModifiers: ReadonlySet<string>;
  commaNewlineClauses: ReadonlySet<string>;
  logicalBreakKeywords: ReadonlySet<string>;
}

export interface DatabaseSqlParsingProfile {
  lexerModulePath: string;
  parserModulePath: string;
}

export interface DatabaseSqlStaticAssetProfile {
  snippetsPath?: string;
  grammarPath?: string;
  grammarScopeName?: string;
}

/** Shared serializable shape for lint results without a VS Code dependency. */
export interface DatabaseSqlLintIssue {
  ruleId: string;
  message: string;
  severity: 0 | 1 | 2 | 3;
  startOffset: number;
  endOffset: number;
  suggestedFix?: string;
}

/** A portable SQL quality rule implemented by a database dialect. */
export interface DatabaseSqlQualityRule {
  id: string;
  name: string;
  description: string;
  defaultSeverity: 0 | 1 | 2 | 3;
  onDemandOnly?: boolean;
  check(sql: string): DatabaseSqlLintIssue[];
}

export interface DatabaseSqlAuthoring {
  completionKeywords: readonly string[];
  signatures: ReadonlyMap<string, readonly DatabaseSqlFunctionSignature[]>;
  formatter: DatabaseSqlFormatterProfile;
  validation: DatabaseSqlValidationProfile;
  qualityRules: readonly DatabaseSqlQualityRule[];
  parsing?: DatabaseSqlParsingProfile;
  staticAssets?: DatabaseSqlStaticAssetProfile;
}

export interface DatabaseDialect {
  kind: DatabaseKind;
  displayName: string;
  defaultPort?: number;
  capabilities: DatabaseCapabilities;
  /** Static baseline; providers may refine this after runtime introspection. */
  designerCapabilities?: DatabaseDesignerCapabilities;
  connectionForm?: DatabaseConnectionFormSchema;
  traits: DatabaseDialectTraits;
  metadataProvider: DatabaseMetadataProvider;
  sqlAuthoring: DatabaseSqlAuthoring;
  advancedFeatures?: DatabaseAdvancedFeatures;
  /** Whether the driver speaks a transparent TCP protocol suitable for a core tunnel. */
  supportsRawTcpTunnel?: boolean;
  /** Whether a relay can supply the database login for this dialect's protocol. */
  supportsTunnelServiceLogin?: boolean;
  getConnectionConstructor(): DatabaseConnectionStaticConstructor;
  createConnection(config: DatabaseConnectionConfig): DatabaseConnection;
}

export function createDatabaseCapabilities(
  overrides: Partial<DatabaseCapabilities> = {},
): DatabaseCapabilities {
  return {
    supportsExplainPlan: false,
    supportsExplainGraph: false,
    supportsTuningAdvisor: false,
    supportsExternalTables: false,
    supportsProcedures: false,
    supportsTableMaintenance: false,
    supportsSessionMonitor: false,
    supportsDistributionMetrics: false,
    supportsTableStatistics: false,
    supportsVacuumTable: false,
    supportsAnalyzeTable: false,
    supportsReindexTable: false,
    supportsGroomTable: false,
    supportsTableSkewCheck: false,
    supportsTruncateTable: false,
    supportsTableComments: false,
    supportsColumnComments: false,
    supportsGrants: false,
    supportsTableRename: false,
    supportsTableOwnerChange: false,
    supportsPrimaryKeyChanges: false,
    supportsForeignKeyChanges: false,
    supportsUniqueConstraintChanges: false,
    supportsPartitionManagement: false,
    supportsIndexes: false,
    supportsTableStorageOptions: false,
    supportsRowEditing: false,
    supportsSqliteDatabaseMaintenance: false,
    supportsSchemaValueSearch: false,
    supportsCallRoutine: false,
    supportsErDiagram: false,
    supportsDependencyAnalysis: false,
    supportsTableSizeReport: false,
    supportsTablePrivilegesReport: false,
    supportsTableMaintenanceReport: false,
    supportsLockReport: false,
    supportsInvalidObjectsReport: false,
    supportsMaterializedViewRefresh: false,
    ...overrides,
  };
}

export { createDatabaseDialectTraits } from './dialectTraits';
