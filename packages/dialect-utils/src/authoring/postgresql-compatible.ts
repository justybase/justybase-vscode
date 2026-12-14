import type {
  DatabaseSqlAuthoring,
  DatabaseSqlFunctionSignature,
  DatabaseSqlTypeSpec,
  DatabaseSqlValidationProfile,
} from "@justybase/sql-core/authoring/types";
import {
  BASE_SQL_BUILTIN_FUNCTIONS,
  BASE_SQL_COMPLETION_KEYWORDS,
  BASE_SQL_FORMATTER_PROFILE,
  BASE_SQL_FUNCTION_SIGNATURES,
  BASE_SQL_SPECIAL_BUILTIN_VALUES,
  extendFormatterProfile,
  mergeFunctionSignatures,
  mergeStringSets,
  mergeUniqueStrings,
} from "@justybase/sql-core/authoring/baseProfiles";

const POSTGRESQL_COMPATIBLE_KEYWORD_OVERLAYS = [
  "DISTINCT ON",
  "LEFT JOIN",
  "RIGHT JOIN",
  "FULL JOIN",
  "LATERAL",
  "RETURNING",
  "ON CONFLICT",
  "UPSERT",
  "ANALYZE",
  "VACUUM",
  "MATERIALIZED VIEW",
  "INDEX",
  "FUNCTION",
  "TRIGGER",
  "COPY",
  "HAVING",
  "WINDOW",
  "ORDER BY",
  "GROUP BY",
] as const;

const POSTGRESQL_COMPATIBLE_KEYWORDS = mergeUniqueStrings(
  BASE_SQL_COMPLETION_KEYWORDS,
  POSTGRESQL_COMPATIBLE_KEYWORD_OVERLAYS,
);

const POSTGRESQL_COMPATIBLE_BUILTIN_FUNCTION_OVERLAYS = new Set<string>([
  "AGE",
  "ARRAY_AGG",
  "ARRAY_APPEND",
  "ARRAY_CAT",
  "ARRAY_LENGTH",
  "ARRAY_LOWER",
  "ARRAY_POSITION",
  "ARRAY_PREPEND",
  "ARRAY_REMOVE",
  "ARRAY_REPLACE",
  "ARRAY_TO_STRING",
  "ARRAY_UPPER",
  "ASCII",
  "CARDINALITY",
  "CHR",
  "CLOCK_TIMESTAMP",
  "CONCAT",
  "CONCAT_WS",
  "CURRENT_DATABASE",
  "CURRENT_DATE",
  "CURRENT_CATALOG",
  "CURRENT_SCHEMA",
  "CURRENT_SCHEMAS",
  "CURRENT_TIME",
  "CURRENT_TIMESTAMP",
  "CURRENT_USER",
  "DATE_PART",
  "DATERANGE",
  "DECODE",
  "DIMENSIONS",
  "DIV",
  "ENCODE",
  "EXTRACT",
  "FACTORIAL",
  "FORMAT",
  "GENERATE_SERIES",
  "GEN_RANDOM_UUID",
  "INITCAP",
  "INT4MULTIRANGE",
  "INT4RANGE",
  "INT8RANGE",
  "JSON_ARRAY_LENGTH",
  "JSON_EXTRACT_PATH",
  "JSON_EXTRACT_PATH_TEXT",
  "JSON_TYPEOF",
  "JSONB_AGG",
  "JSONB_ARRAY_ELEMENTS",
  "JSONB_ARRAY_LENGTH",
  "JSONB_BUILD_ARRAY",
  "JSONB_BUILD_OBJECT",
  "JSONB_EXTRACT_PATH",
  "JSONB_EXTRACT_PATH_TEXT",
  "JSONB_INSERT",
  "JSONB_OBJECT_KEYS",
  "JSONB_PATH_EXISTS",
  "JSONB_PRETTY",
  "JSONB_SET",
  "JSONB_STRIP_NULLS",
  "JSONB_TYPEOF",
  "JSON_BUILD_ARRAY",
  "JSON_BUILD_OBJECT",
  "JUSTIFY_DAYS",
  "JUSTIFY_HOURS",
  "JUSTIFY_INTERVAL",
  "LEFT",
  "LPAD",
  "MAKE_DATE",
  "MAKE_INTERVAL",
  "MAKE_TIME",
  "MAKE_TIMESTAMP",
  "MAKE_TIMESTAMPTZ",
  "MD5",
  "MODE",
  "NUMRANGE",
  "PERCENTILE_CONT",
  "PERCENTILE_DISC",
  "PG_BACKEND_PID",
  "PG_TYPEOF",
  "REGEXP_REPLACE",
  "REPEAT",
  "RIGHT",
  "RPAD",
  "SPLIT_PART",
  "STATEMENT_TIMESTAMP",
  "STRING_AGG",
  "STRING_TO_ARRAY",
  "STRPOS",
  "TIMEOFDAY",
  "TO_JSON",
  "TO_JSONB",
  "TO_REGCLASS",
  "TRANSACTION_TIMESTAMP",
  "TRANSLATE",
  "TRUNC",
  "TSTZRANGE",
  "TSRANGE",
  "UNNEST",
  "WIDTH_BUCKET",
]);

const POSTGRESQL_COMPATIBLE_SPECIAL_BUILTIN_VALUE_OVERLAYS = new Set<string>([
  "NULL",
  "TRUE",
  "FALSE",
]);

const POSTGRESQL_COMPATIBLE_TYPE_SPECS: Readonly<
  Record<string, DatabaseSqlTypeSpec>
> = {
  SMALLINT: { canonical: "SMALLINT", paramsMin: 0, paramsMax: 0 },
  INTEGER: { canonical: "INTEGER", paramsMin: 0, paramsMax: 0 },
  BIGINT: { canonical: "BIGINT", paramsMin: 0, paramsMax: 0 },
  NUMERIC: { canonical: "NUMERIC", paramsMin: 1, paramsMax: 2 },
  DECIMAL: { canonical: "DECIMAL", paramsMin: 1, paramsMax: 2 },
  REAL: { canonical: "REAL", paramsMin: 0, paramsMax: 0 },
  "DOUBLE PRECISION": {
    canonical: "DOUBLE PRECISION",
    paramsMin: 0,
    paramsMax: 0,
  },
  BOOLEAN: { canonical: "BOOLEAN", paramsMin: 0, paramsMax: 0 },
  SERIAL: { canonical: "SERIAL", paramsMin: 0, paramsMax: 0 },
  BIGSERIAL: { canonical: "BIGSERIAL", paramsMin: 0, paramsMax: 0 },
  SMALLSERIAL: { canonical: "SMALLSERIAL", paramsMin: 0, paramsMax: 0 },
  CHAR: { canonical: "CHAR", paramsMin: 1, paramsMax: 1, warnIfNoLength: true },
  VARCHAR: {
    canonical: "VARCHAR",
    paramsMin: 1,
    paramsMax: 1,
    warnIfNoLength: true,
  },
  CHARACTER: {
    canonical: "CHARACTER",
    paramsMin: 1,
    paramsMax: 1,
    warnIfNoLength: true,
  },
  "CHARACTER VARYING": {
    canonical: "CHARACTER VARYING",
    paramsMin: 1,
    paramsMax: 1,
    warnIfNoLength: true,
  },
  TEXT: { canonical: "TEXT", paramsMin: 0, paramsMax: 0 },
  DATE: { canonical: "DATE", paramsMin: 0, paramsMax: 0 },
  TIME: { canonical: "TIME", paramsMin: 0, paramsMax: 1 },
  TIMESTAMP: { canonical: "TIMESTAMP", paramsMin: 0, paramsMax: 1 },
  TIMESTAMPTZ: { canonical: "TIMESTAMPTZ", paramsMin: 0, paramsMax: 1 },
  "TIMESTAMP WITH TIME ZONE": {
    canonical: "TIMESTAMP WITH TIME ZONE",
    paramsMin: 0,
    paramsMax: 0,
  },
  "TIMESTAMP WITHOUT TIME ZONE": {
    canonical: "TIMESTAMP WITHOUT TIME ZONE",
    paramsMin: 0,
    paramsMax: 0,
  },
  JSON: { canonical: "JSON", paramsMin: 0, paramsMax: 0 },
  BYTEA: { canonical: "BYTEA", paramsMin: 0, paramsMax: 0 },
  UUID: { canonical: "UUID", paramsMin: 0, paramsMax: 0 },
  JSONB: { canonical: "JSONB", paramsMin: 0, paramsMax: 0 },
  XML: { canonical: "XML", paramsMin: 0, paramsMax: 0 },
};

const POSTGRESQL_COMPATIBLE_SIGNATURE_OVERLAYS = new Map<
  string,
  readonly DatabaseSqlFunctionSignature[]
>([
  [
    "COUNT",
    [
      {
        name: "COUNT",
        parameters: ["expression"],
        description:
          "Returns the number of input rows where the expression is not null.",
      },
    ],
  ],
  [
    "COALESCE",
    [
      {
        name: "COALESCE",
        parameters: ["value1", "value2", "..."],
        description: "Returns the first non-null argument.",
      },
    ],
  ],
  [
    "NOW",
    [
      {
        name: "NOW",
        parameters: [],
        description: "Returns the current timestamp with time zone.",
      },
    ],
  ],
  [
    "ARRAY_AGG",
    [
      {
        name: "ARRAY_AGG",
        parameters: ["expression"],
        description: "Aggregates input values into a PostgreSQL array.",
      },
    ],
  ],
  [
    "DATE_TRUNC",
    [
      {
        name: "DATE_TRUNC",
        parameters: ["precision", "source"],
        description:
          "Truncates a timestamp or interval to the requested precision.",
      },
    ],
  ],
  [
    "GENERATE_SERIES",
    [
      {
        name: "GENERATE_SERIES",
        parameters: ["start", "stop", "step?"],
        description:
          "Set-returning function that generates a numeric or timestamp series.",
      },
    ],
  ],
  [
    "JSONB_BUILD_OBJECT",
    [
      {
        name: "JSONB_BUILD_OBJECT",
        parameters: ["key1", "value1", "..."],
        description: "Builds a JSONB object from alternating key/value pairs.",
      },
    ],
  ],
  [
    "STRING_AGG",
    [
      {
        name: "STRING_AGG",
        parameters: ["expression", "delimiter"],
        description:
          "Concatenates grouped values using the supplied delimiter.",
      },
    ],
  ],
  [
    "JSONB_AGG",
    [
      {
        name: "JSONB_AGG",
        parameters: ["expression"],
        description: "Aggregates input values into a JSONB array.",
      },
    ],
  ],
  [
    "JSONB_SET",
    [
      {
        name: "JSONB_SET",
        parameters: ["target", "path", "new_value", "create_missing?"],
        description:
          "Replaces the value at a JSONB path; the optional fourth argument (default true) creates missing parents.",
      },
    ],
  ],
  [
    "JSONB_INSERT",
    [
      {
        name: "JSONB_INSERT",
        parameters: ["target", "path", "new_value", "create_missing?"],
        description: "Inserts a new value into a JSONB document at the given path.",
      },
    ],
  ],
  [
    "REGEXP_REPLACE",
    [
      {
        name: "REGEXP_REPLACE",
        parameters: ["source", "pattern", "replacement", "start?", "flags?"],
        description:
          "Replaces regexp matches in a string; use the flags argument (for example 'g') for global replacement.",
      },
    ],
  ],
  [
    "FORMAT",
    [
      {
        name: "FORMAT",
        parameters: ["format_string", "..."],
        description:
          "Formats a string with % placeholders, %% for a literal percent, and %I/%L/%s quoted arguments.",
      },
    ],
  ],
  [
    "CONCAT",
    [
      {
        name: "CONCAT",
        parameters: ["value1", "..."],
        description: "Concatenates text arguments, ignoring NULL values.",
      },
    ],
  ],
  [
    "UNNEST",
    [
      {
        name: "UNNEST",
        parameters: ["array"],
        description: "Expands an array into a set of rows; supports WITH ORDINALITY.",
      },
    ],
  ],
  [
    "GEN_RANDOM_UUID",
    [
      {
        name: "GEN_RANDOM_UUID",
        parameters: [],
        description: "Returns a random UUID (v4) value.",
      },
    ],
  ],
  [
    "TO_JSONB",
    [
      {
        name: "TO_JSONB",
        parameters: ["value"],
        description: "Converts a value to JSONB.",
      },
    ],
  ],
]);

const postgresqlCompatibleFormatterProfile = extendFormatterProfile(
  BASE_SQL_FORMATTER_PROFILE,
  {
    keywords: POSTGRESQL_COMPATIBLE_KEYWORD_OVERLAYS,
    clauseKeywords: ["GROUP BY", "HAVING", "ORDER BY", "LIMIT", "OFFSET", "RETURNING"],
    newlineBeforeKeywords: ["GROUP BY", "HAVING", "ORDER BY", "LIMIT", "OFFSET", "RETURNING"],
    joinModifiers: ["LATERAL"],
  },
);

const postgresqlCompatibleValidationProfile: DatabaseSqlValidationProfile = {
  builtinFunctions: mergeStringSets(
    BASE_SQL_BUILTIN_FUNCTIONS,
    POSTGRESQL_COMPATIBLE_BUILTIN_FUNCTION_OVERLAYS,
  ),
  systemColumns: new Set(["CTID", "TABLEOID", "XMIN", "XMAX", "CMIN", "CMAX"]),
  specialBuiltinValues: mergeStringSets(
    BASE_SQL_SPECIAL_BUILTIN_VALUES,
    POSTGRESQL_COMPATIBLE_SPECIAL_BUILTIN_VALUE_OVERLAYS,
  ),
  getTypeSpec(typeName: string): DatabaseSqlTypeSpec | undefined {
    if (!typeName) return undefined;
    return POSTGRESQL_COMPATIBLE_TYPE_SPECS[typeName.trim().toUpperCase()];
  },
  supportsProcedureAnySizeArgument(): boolean {
    return false;
  },
  syntaxValidationMode: "bestEffort",
};

export const postgresqlCompatibleSqlAuthoring: DatabaseSqlAuthoring = {
  completionKeywords: POSTGRESQL_COMPATIBLE_KEYWORDS,
  signatures: mergeFunctionSignatures(
    BASE_SQL_FUNCTION_SIGNATURES,
    POSTGRESQL_COMPATIBLE_SIGNATURE_OVERLAYS,
  ),
  formatter: postgresqlCompatibleFormatterProfile,
  validation: postgresqlCompatibleValidationProfile,
  qualityRules: [],
};
