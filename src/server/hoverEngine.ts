import { getDatabaseSqlAuthoring } from "../core/sqlAuthoringRegistry";
import { normalizePostgresqlIdentifier } from "@justybase/sql-core/postgresqlLexical";
import { TextDocument } from "vscode-languageserver-textdocument";
import {
  Hover,
  MarkupKind,
  Position,
} from "vscode-languageserver/node";
import type { MetadataColumnItem } from "../lsp/protocol";
import type { MetadataBridge } from "./metadataBridge";
import type { AliasInfo } from "../providers/types";
import type { SqlColumnIdentity } from "@justybase/sql-core/validation/columnIdentity";
import {
  describeSqlColumnForHover,
  type SqlColumnHoverInfo,
} from "@justybase/sql-core/validation/columnAuthoring";

function getUniqueAliasTableBindings(
  aliasBindings: Map<string, AliasInfo>,
): AliasInfo[] {
  const seen = new Set<string>();
  const unique: AliasInfo[] = [];
  for (const binding of aliasBindings.values()) {
    const key = `${binding.db ?? ""}|${binding.schema ?? ""}|${binding.table.toUpperCase()}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(binding);
  }
  return unique;
}

function appendColumnMetadata(lines: string[], column: MetadataColumnItem): void {
  if (column.isNotNull !== undefined) lines.push(column.isNotNull ? "NOT NULL" : "Nullable");
  const keys: string[] = [];
  if (column.isPk) keys.push("Primary key");
  if (column.isFk || column.joinReferences?.length) keys.push("Foreign key");
  if (keys.length) lines.push(keys.join(" · "));
  appendColumnDescriptionLine(lines, column.description);
}

function appendColumnDescriptionLine(
  markdownLines: string[],
  description?: string,
): void {
  if (!description?.trim()) {
    return;
  }
  const trimmed = description.trim();
  const truncated =
    trimmed.length > 500 ? trimmed.substring(0, 500) + "…" : trimmed;
  markdownLines.push("", `Description: ${truncated}`);
}

const COLUMN_RELATION_LABELS: Record<string, string> = {
  table: "table",
  cte: "CTE",
  derived_table: "derived table",
  script_local_table: "script table",
  output_alias: "output alias",
};

function catalogPath(column: { database: string | null; schema: string | null; relation: string; column: string }): string {
  return [column.database, column.schema, column.relation, column.column]
    .filter((part): part is string => !!part)
    .join(".");
}

/** Column hover from the same identity that drives Definition and References. */
function formatColumnHover(info: SqlColumnHoverInfo, metadata?: MetadataColumnItem): string {
  const lines = [`**column** \`${info.name}\``];
  if (info.status === "ambiguous") {
    lines.push(`ambiguous: ${info.candidates.map((candidate) => `\`${candidate}\``).join(", ")}`);
    return lines.join("\n");
  }
  const label = info.relationKind ? COLUMN_RELATION_LABELS[info.relationKind] : undefined;
  if (label && info.relation) {
    lines.push(`${label}: \`${info.relation}\``);
  } else if (label) {
    lines.push(label);
  }
  if (info.origin) {
    lines.push(`origin: \`${catalogPath(info.origin)}\``);
  }
  const type = info.type ?? metadata?.type;
  if (type) lines.push(`type: \`${type}\``);
  if (metadata) appendColumnMetadata(lines, metadata);
  return lines.join("\n");
}

export interface HoverDependencies {
  resolveSqlRenameSymbol: (
    sql: string,
    offset: number,
    databaseKind?: string,
  ) => { kind: string; name: string; target: { text: string } } | undefined;
  getStatementAtPosition: (
    sql: string,
    offset: number,
  ) => { sql: string; start: number; end: number } | null;
  getAliasBindings: (
    statementSql: string,
    statementOffset: number,
    databaseKind?: string,
  ) => Map<string, AliasInfo>;
  getCompletionLocalDefinitions: (
    fullSql: string,
    statementSql: string,
    statementOffset: number,
    databaseKind?: string,
    cursorOffset?: number,
  ) => { name: string; type: string; columns: string[] }[];
  findLocalDefinition: (
    localDefinitions: { name: string; type: string; columns: string[] }[],
    name: string,
  ) => { name: string; type: string; columns: string[] } | undefined;
  formatObjectPath: (
    dbName: string | undefined,
    schemaName: string | undefined,
    tableName: string,
  ) => string;
  isCancellationRequested: () => boolean;
  /** Column identity at the offset with referenced-table metadata; omitted where unsupported. */
  resolveColumnIdentity?: (offset: number) => Promise<SqlColumnIdentity | undefined>;
}

export async function provideHoverWithTarget(
  document: TextDocument,
  params: { position: Position },
  deps: HoverDependencies,
  metadataBridge: MetadataBridge,
): Promise<(Hover & { targetKind: string; column?: SqlColumnHoverInfo }) | null> {
  if (deps.isCancellationRequested()) {
    return null;
  }

  const sql = document.getText();
  const offset = document.offsetAt(params.position);
  const context = await metadataBridge.getContext(document.uri);
  const referenceKey = (name: string): string => context.databaseKind === 'postgresql'
    ? normalizePostgresqlIdentifier(name) : name.toUpperCase();
  if (deps.isCancellationRequested()) {
    return null;
  }

  const symbol = deps.resolveSqlRenameSymbol(sql, offset, context.databaseKind);
  // The statement, alias bindings and local definitions are only needed by the
  // relation-symbol and metadata hovers, so a column hover skips them.
  let scope: { aliasBindings: Map<string, AliasInfo>; localDefinitions: ReturnType<HoverDependencies["getCompletionLocalDefinitions"]> } | undefined;
  const statementScope = () => {
    if (scope) return scope;
    const statement = deps.getStatementAtPosition(sql, offset);
    const statementSql = statement?.sql ?? sql;
    const statementOffset = statement
      ? Math.max(0, offset - statement.start)
      : offset;
    scope = {
      aliasBindings: deps.getAliasBindings(statementSql, statementOffset, context.databaseKind),
      localDefinitions: deps.getCompletionLocalDefinitions(
        sql,
        statementSql,
        statementOffset,
        context.databaseKind,
        offset,
      ),
    };
    return scope;
  };
  const effectiveDatabase = context.effectiveDatabase;

  if (symbol) {
    const { aliasBindings, localDefinitions } = statementScope();
    const markdownLines = [
      `**${symbol.kind.replace("_", " ")}** \`${symbol.name}\``,
    ];

    const aliasReference =
      aliasBindings.get(referenceKey(symbol.name)) ??
      aliasBindings.get(referenceKey(symbol.target.text));

    let resolvedReference:
      | { database?: string; schema?: string; table: string }
      | undefined;
    if (aliasReference) {
      resolvedReference = {
        database: aliasReference.db,
        schema: aliasReference.schema,
        table: aliasReference.table,
      };
    } else if (symbol.kind === "table") {
      resolvedReference = { table: symbol.name };
      for (const [, aliasRef] of aliasBindings) {
        if (aliasRef.table.toUpperCase() === symbol.name.toUpperCase()) {
          resolvedReference = {
            database: aliasRef.db,
            schema: aliasRef.schema,
            table: aliasRef.table,
          };
          break;
        }
      }
    }

    if (resolvedReference) {
      if (effectiveDatabase || resolvedReference.database) {
        const database = resolvedReference.database || effectiveDatabase;
        if (database) {
          const tableInfo = await metadataBridge.getTableInfo(
            document.uri,
            database,
            resolvedReference.table,
            resolvedReference.schema,
          );
          if (deps.isCancellationRequested()) {
            return null;
          }

          if (tableInfo) {
            const kindLabel =
              symbol.kind === "table_alias" ? "table alias" : symbol.kind;
            markdownLines.length = 0;
            markdownLines.push(
              `**${kindLabel}** \`${symbol.name}\``,
            );
            if (resolvedReference.schema) {
              markdownLines.push(
                `${resolvedReference.schema} \`${deps.formatObjectPath(database, resolvedReference.schema, resolvedReference.table)}\``,
              );
            } else {
              markdownLines.push(
                `\`${deps.formatObjectPath(database, resolvedReference.schema, resolvedReference.table)}\``,
              );
            }
            if (tableInfo.description) {
              markdownLines.push("", tableInfo.description);
            }
            if (tableInfo.columns.length) {
              markdownLines.push("", "---", "");
              const colLines = tableInfo.columns
                .map((column) => {
                  let badge = "";
                  if (column.isPk) badge += " \u25C6";
                  if (column.isFk) badge += " \u25CB";
                  const badgeStr = badge ? ` ${badge.trim()}` : "";
                    let line = `- **${column.name}**`;
                    if (column.type) {
                      line += ` : \`${column.type}\``;
                  }
                  if (badgeStr) {
                    line += badgeStr;
                  }
                  if (column.description) {
                    const desc =
                      column.description.length > 500
                        ? column.description.substring(0, 500) + "\u2026"
                        : column.description;
                    line += ` — _${desc}_`;
                  }
                  return line;
                });
              markdownLines.push(colLines.join("\n"));
            }
          }
        }
      }

      if (markdownLines.length === 1) {
        const localTarget = deps.findLocalDefinition(
          localDefinitions,
          resolvedReference.table,
        );
        if (localTarget && localTarget.columns.length > 0) {
          const preview = localTarget.columns
            .map((column) => `\`${column}\``)
            .join(", ");
          markdownLines.push("", `Source: \`${resolvedReference.table}\``);
          markdownLines.push(
            "",
            `Columns (${localTarget.columns.length}): ${preview}`,
          );
        }
      }
    }

    return {
      targetKind: symbol.kind === "table_alias" ? "alias" : symbol.kind,
      contents: {
        kind: MarkupKind.Markdown,
        value: markdownLines.join("\n"),
      },
    };
  }

  // Columns: the semantic identity, never a spelling guess. Unresolved
  // references keep the metadata hover below.
  const column = await deps.resolveColumnIdentity?.(offset);
  if (deps.isCancellationRequested()) {
    return null;
  }
  if (column && column.status !== "unresolved") {
    const info = describeSqlColumnForHover(column);
    let metadata: MetadataColumnItem | undefined;
    const originDatabase = info.origin?.database ?? effectiveDatabase;
    if (info.origin && originDatabase) {
      const tableInfo = await metadataBridge.getTableInfo(
        document.uri,
        originDatabase,
        info.origin.relation,
        info.origin.schema ?? undefined,
      );
      if (deps.isCancellationRequested()) {
        return null;
      }
      const originColumn = info.origin.column.toUpperCase();
      metadata = tableInfo?.columns.find((candidate) => candidate.name.toUpperCase() === originColumn);
    }
    return {
      targetKind: "column",
      column: info,
      contents: { kind: MarkupKind.Markdown, value: formatColumnHover(info, metadata) },
    };
  }

  const { aliasBindings, localDefinitions } = statementScope();

  // Manual hover: resolve table or column at cursor
  const fullLineText = document.getText({
    start: { line: params.position.line, character: 0 },
    end: {
      line: params.position.line,
      character: params.position.character + 50,
    },
  });
  const character = params.position.character;

  const wordRegex = /[A-Za-z_][A-Za-z0-9_$]*/g;
  let wordMatch: RegExpExecArray | null;
  let hoverWord: string | undefined;
  let wordStart = -1;
  while ((wordMatch = wordRegex.exec(fullLineText)) !== null) {
    const start = wordMatch.index;
    const end = start + wordMatch[0].length;
    if (character >= start && character <= end) {
      hoverWord = wordMatch[0];
      wordStart = start;
      break;
    }
  }
  if (!hoverWord) {
    return null;
  }

  // Try table name match first (handles JUST_DATA_2.ADMIN.FACT_SALES_2)
  const upperWord = hoverWord.toUpperCase();
  const signatures = getDatabaseSqlAuthoring(context.databaseKind).signatures.get(upperWord);
  const afterWord = fullLineText.slice(wordStart + hoverWord.length);
  if (signatures?.length && /^\s*\(/.test(afterWord)) {
    return {
      targetKind: "function",
      contents: { kind: MarkupKind.Markdown, value: signatures.map(signature =>
        `${signature.name}(${signature.parameters.join(", ")})`).join("\n") },
    };
  }

  const localDefinition = deps.findLocalDefinition(localDefinitions, hoverWord);
  if (
    localDefinition &&
    (localDefinition.type.toUpperCase() === "VARIABLE" ||
      localDefinition.type.toUpperCase() === "PARAMETER")
  ) {
    return {
      targetKind: "variable",
      contents: {
        kind: MarkupKind.Markdown,
        value: `**PL/SQL ${localDefinition.type.toLowerCase()}** \`${localDefinition.name}\``,
      },
    };
  }

  for (const [, aliasRef] of aliasBindings) {
    if (aliasRef.table.toUpperCase() === upperWord) {
      const database = aliasRef.db || effectiveDatabase;
      if (!database) {
        continue;
      }

      const tableInfo = await metadataBridge.getTableInfo(
        document.uri,
        database,
        aliasRef.table,
        aliasRef.schema,
      );
      if (deps.isCancellationRequested()) {
        return null;
      }

      if (tableInfo) {
        const markdownLines = [`**table** \`${hoverWord}\``];
        if (aliasRef.schema) {
          markdownLines.push(
            `${aliasRef.schema} \`${deps.formatObjectPath(database, aliasRef.schema, aliasRef.table)}\``,
          );
        } else {
          markdownLines.push(
            `\`${deps.formatObjectPath(database, aliasRef.schema, aliasRef.table)}\``,
          );
        }
        if (tableInfo.description) {
          markdownLines.push("", tableInfo.description);
        }
        if (tableInfo.columns.length) {
          markdownLines.push("", "---", "");
          const colLines = tableInfo.columns.map((column) => {
            let badge = "";
            if (column.isPk) badge += " \u25C6";
            if (column.isFk) badge += " \u25CB";
            const badgeStr = badge ? ` ${badge.trim()}` : "";
            let line = `- **${column.name}**`;
            if (column.type) {
              line += ` : \`${column.type}\``;
            }
            if (badgeStr) {
              line += badgeStr;
            }
            if (column.description) {
              const desc =
                column.description.length > 500
                  ? column.description.substring(0, 500) + "\u2026"
                  : column.description;
              line += ` — _${desc}_`;
            }
            return line;
          });
          markdownLines.push(colLines.join("\n"));
        }

        return {
      targetKind: "table",
          contents: {
            kind: MarkupKind.Markdown,
            value: markdownLines.join("\n"),
          },
        };
      }
    }
  }

  const beforeWordText = fullLineText.substring(0, wordStart);
  const beforeWord = beforeWordText;

  // Qualified column: qualifier.columnName
  const qualifierMatch = beforeWord.match(
    /("(?:[^"]|"")*"|[A-Za-z_][A-Za-z0-9_$]*)\s*\.\s*$/,
  );

  if (qualifierMatch) {
    const qualifier = qualifierMatch[1];
    const aliasRef = aliasBindings.get(referenceKey(qualifier));
    if (!aliasRef) {
      return null;
    }

    const database = aliasRef.db || effectiveDatabase;
    if (!database) {
      return null;
    }

    const tableInfo = await metadataBridge.getTableInfo(
      document.uri,
      database,
      aliasRef.table,
      aliasRef.schema,
    );
    if (deps.isCancellationRequested()) {
      return null;
    }

    const matchedColumn = tableInfo?.columns.find(
      (c) => context.databaseKind === 'postgresql'
        ? c.name === referenceKey(hoverWord) : c.name.toUpperCase() === hoverWord.toUpperCase(),
    );

    const markdownLines = [`**column** \`${hoverWord}\``];
    if (matchedColumn) {
      if (matchedColumn.type) {
        markdownLines.push(`: \`${matchedColumn.type}\``);
      }
      const pathStr = deps.formatObjectPath(database, aliasRef.schema, aliasRef.table);
      markdownLines.push(`${qualifier} → \`${pathStr}\``);
      appendColumnMetadata(markdownLines, matchedColumn);
    } else {
      const pathStr = deps.formatObjectPath(database, aliasRef.schema, aliasRef.table);
      markdownLines.push(`${qualifier} → \`${pathStr}\``);
    }

    return {
      targetKind: "column",
      contents: {
        kind: MarkupKind.Markdown,
        value: markdownLines.join("\n"),
      },
    };
  }

  // Unqualified column: single local definition or unique table source match
  const localColumnSources = localDefinitions.filter((definition) =>
    definition.columns.some(
      (column) => column.toUpperCase() === upperWord,
    ),
  );
  if (localColumnSources.length === 1) {
    const source = localColumnSources[0];
    const markdownLines = [`**column** \`${hoverWord}\``];
    markdownLines.push(`Source: ${source.type} \`${source.name}\``);
    return {
      targetKind: "column",
      contents: {
        kind: MarkupKind.Markdown,
        value: markdownLines.join("\n"),
      },
    };
  }

  const uniqueBindings = getUniqueAliasTableBindings(aliasBindings);
  if (uniqueBindings.length > 0) {
    const columnMatches: Array<{
      binding: AliasInfo;
      column: MetadataColumnItem;
    }> = [];

    for (const binding of uniqueBindings) {
      const database = binding.db || effectiveDatabase;
      if (!database) {
        continue;
      }

      const tableInfo = await metadataBridge.getTableInfo(
        document.uri,
        database,
        binding.table,
        binding.schema,
      );
      if (deps.isCancellationRequested()) {
        return null;
      }

      const matchedColumn = tableInfo?.columns.find(
        (column) => column.name.toUpperCase() === upperWord,
      );
      if (matchedColumn) {
        columnMatches.push({ binding, column: matchedColumn });
      }
    }

    if (columnMatches.length === 1) {
      const { binding, column: matchedColumn } = columnMatches[0];
      const database = binding.db || effectiveDatabase;
      if (!database) {
        return null;
      }

      const markdownLines = [`**column** \`${hoverWord}\``];
      if (matchedColumn.type) {
        markdownLines.push(`: \`${matchedColumn.type}\``);
      }
      const pathStr = deps.formatObjectPath(
        database,
        binding.schema,
        binding.table,
      );
      markdownLines.push(`→ \`${pathStr}\``);
      appendColumnMetadata(markdownLines, matchedColumn);

      return {
      targetKind: "column",
        contents: {
          kind: MarkupKind.Markdown,
          value: markdownLines.join("\n"),
        },
      };
    }
  }

  // Fallback: resolve as direct table reference (e.g. INSERT INTO, UPDATE, DELETE)
  // Extract the qualifier parts directly before the word to determine context
  const beforeDotMatch = beforeWordText.match(/([A-Za-z_][A-Za-z0-9_$]*(?:\.[A-Za-z_][A-Za-z0-9_$]*)*)\.\s*$/);
  const isBareWord = !beforeWordText.match(/\.\s*$/);
  const hasMultipleDotsBefore = beforeDotMatch && (beforeDotMatch[1].match(/\./g) || []).length >= 1;
  const isColumnRef = beforeDotMatch && aliasBindings.has(beforeDotMatch[1].toUpperCase());
  const qualifiesForTableLookup = isBareWord || (hasMultipleDotsBefore && !isColumnRef);
  if (effectiveDatabase && qualifiesForTableLookup) {
    let lookupDb = effectiveDatabase;
    let lookupSchema: string | undefined;
    if (hasMultipleDotsBefore && beforeDotMatch) {
      const qualifierParts = beforeDotMatch[1].split(".");
      if (qualifierParts.length >= 2) {
        lookupDb = qualifierParts[0];
        lookupSchema = qualifierParts[1];
      }
    }
    const tableInfo = await metadataBridge.getTableInfo(
      document.uri,
      lookupDb,
      hoverWord,
      lookupSchema,
    );
    if (deps.isCancellationRequested()) {
      return null;
    }
    if (tableInfo && tableInfo.columns.length > 0) {
      const markdownLines = [`**table** \`${hoverWord}\``];
      markdownLines.push(`\`${deps.formatObjectPath(effectiveDatabase, undefined, hoverWord)}\``);
      if (tableInfo.description) {
        markdownLines.push("", tableInfo.description);
      }
      if (tableInfo.columns.length) {
        markdownLines.push("", "---", "");
        const colLines = tableInfo.columns.map((column) => {
          let badge = "";
          if (column.isPk) badge += " \u25C6";
          if (column.isFk) badge += " \u25CB";
          const badgeStr = badge ? ` ${badge.trim()}` : "";
          let line = `- **${column.name}**`;
          if (column.type) line += ` : \`${column.type}\``;
          if (badgeStr) line += badgeStr;
          if (column.description) {
            const desc = column.description.length > 500
              ? column.description.substring(0, 500) + "\u2026"
              : column.description;
            line += ` — _${desc}_`;
          }
          return line;
        });
        markdownLines.push(colLines.join("\n"));
      }
      return {
      targetKind: "table",
        contents: {
          kind: MarkupKind.Markdown,
          value: markdownLines.join("\n"),
        },
      };
    }
  }

  return null;
}

/** Original LSP response; authoring target metadata stays inside production APIs. */
export async function provideHover(
  document: TextDocument,
  params: { position: Position },
  deps: HoverDependencies,
  metadataBridge: MetadataBridge,
): Promise<Hover | null> {
  const result = await provideHoverWithTarget(document, params, deps, metadataBridge);
  if (!result) return null;
  return result.range ? { contents: result.contents, range: result.range } : { contents: result.contents };
}
