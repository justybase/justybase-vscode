/**
 * PostgreSQL quoted-catalog case sensitivity in the host metadata cache
 * (roadmap Wave 1, PG.1). Two quoted PG objects whose names differ only by
 * case ("Foo" vs "foo") are distinct catalog entries; the shared legacy
 * upper-case key normalization must not merge them. Non-case-sensitive
 * dialects keep the legacy behavior.
 */

import { describe, expect, it, jest } from "@jest/globals";
import type * as vscode from "vscode";
import { MetadataCache } from "../metadataCache";
import type { TableMetadata } from "../metadata/types";
import {
    buildIdLookupKey,
    mergeTableLikeObjectsForSchema,
} from "../metadata/helpers";
import { Logger } from "../utils/logger";

jest.mock("vscode");

function table(name: string, schema: string): TableMetadata {
    return {
        OBJNAME: name,
        TABLENAME: name,
        SCHEMA: schema,
        label: name,
        objType: "TABLE",
        kind: 6,
    } as TableMetadata;
}

function pgCache(): MetadataCache {
    const mockOutputChannel = {
        appendLine: jest.fn(),
        show: jest.fn(),
        dispose: jest.fn(),
    } as unknown as vscode.OutputChannel;
    Logger.initialize(mockOutputChannel);
    return new MetadataCache({} as vscode.ExtensionContext, {
        getConnectionDatabaseKind: jest.fn().mockReturnValue("postgresql"),
    } as never);
}

describe("PostgreSQL case-sensitive metadata cache keys", () => {
    it("keeps quoted tables Foo and foo in separate lookup-index entries", () => {
        const cache = pgCache();
        const upper = table("Foo", "public");
        const lower = table("foo", "public");
        const idMap = new Map<string, number>([
            [buildIdLookupKey("justybase", "public", "Foo"), 0],
            [buildIdLookupKey("justybase", "public", "foo"), 1],
        ]);

        cache.setTables("conn1", "justybase.public", [upper, lower], idMap);

        expect(cache.getTables("conn1", "justybase.public")).toEqual([upper, lower]);
        expect(cache.findObjectWithType("conn1", "justybase", "public", "Foo")?.name).toBe("Foo");
        expect(cache.findObjectWithType("conn1", "justybase", "public", "foo")?.name).toBe("foo");
    });

    it("keeps schemas differing only by case in separate cache layers", () => {
        const cache = pgCache();
        const publicUpper = [table("orders", "Public")];
        const publicLower = [table("orders", "public")];

        cache.setTables("conn1", "justybase.Public", publicUpper, new Map());
        cache.setTables("conn1", "justybase.public", publicLower, new Map());

        expect(cache.getTables("conn1", "justybase.Public")).toEqual(publicUpper);
        expect(cache.getTables("conn1", "justybase.public")).toEqual(publicLower);
    });

    it("preserves case in table-like merge identity only when requested", () => {
        const updated = [table("Foo", "public"), table("foo", "public")];

        const preserved = mergeTableLikeObjectsForSchema([], updated, "TABLE", {
            preserveCase: true,
        });
        expect(preserved.map((item) => item.OBJNAME).sort()).toEqual(["Foo", "foo"]);

        const legacy = mergeTableLikeObjectsForSchema([], updated, "TABLE");
        expect(legacy).toHaveLength(1);
    });

    it("keeps legacy upper-case normalization for non-case-sensitive dialects", () => {
        const mockOutputChannel = {
            appendLine: jest.fn(),
            show: jest.fn(),
            dispose: jest.fn(),
        } as unknown as vscode.OutputChannel;
        Logger.initialize(mockOutputChannel);
        const cache = new MetadataCache({} as vscode.ExtensionContext, {
            getConnectionDatabaseKind: jest.fn().mockReturnValue("oracle"),
        } as never);
        const rows = [table("ORDERS", "PUBLIC")];

        cache.setTables("conn1", "db.public", rows, new Map());

        expect(cache.getTables("conn1", "DB.PUBLIC")).toEqual(rows);
    });
});
