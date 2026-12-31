import { Readable } from "node:stream";
import type { DatabaseConnectionConfig } from "../contracts/database";
import {
  MysqlStreamingDataReader,
  buildMysqlConnectionOptions,
  mysqlColumnTypeName,
} from "../../extensions/mysql/src/mysqlConnection";

function connectionConfig(
  options: Record<string, string | number | boolean> = {},
): DatabaseConnectionConfig {
  return {
    host: "127.0.0.1",
    database: "testdb",
    user: "justybase",
    password: "secret",
    options,
  };
}

describe("buildMysqlConnectionOptions", () => {
  it("allows public key retrieval by default for plaintext MySQL 8 logins", () => {
    expect(buildMysqlConnectionOptions(connectionConfig())).toEqual({
      host: "127.0.0.1",
      port: 3306,
      database: "testdb",
      user: "justybase",
      password: "secret",
      multipleStatements: false,
      allowPublicKeyRetrieval: true,
    });
  });

  it("honors an explicit allowPublicKeyRetrieval opt-out", () => {
    expect(
      buildMysqlConnectionOptions(
        connectionConfig({ allowPublicKeyRetrieval: false }),
      ).allowPublicKeyRetrieval,
    ).toBe(false);
    expect(
      buildMysqlConnectionOptions(
        connectionConfig({ allowPublicKeyRetrieval: "false" }),
      ).allowPublicKeyRetrieval,
    ).toBe(false);
  });

  it("forwards the connect timeout and custom port", () => {
    const config = {
      ...connectionConfig({ connectTimeout: 5000 }),
      port: 3307,
    };
    expect(buildMysqlConnectionOptions(config)).toMatchObject({
      port: 3307,
      connectTimeout: 5000,
    });
  });
});

describe("MysqlStreamingDataReader", () => {
  it("maps FieldPacket types even when the result has no rows", () => {
    const stream = new Readable({ objectMode: true, read() { return undefined; } });
    const reader = new MysqlStreamingDataReader(
      stream as never,
      [
        { name: "budget", columnType: 246 },
        { name: "count", columnType: 8 },
      ],
    );
    stream.push(null);

    return expect(reader.read()).resolves.toBe(false).then(() => {
      expect(reader.fieldCount).toBe(2);
      expect(reader.getTypeName(0)).toBe("DECIMAL");
      expect(reader.getTypeName(1)).toBe("BIGINT");
    });
  });

  it("reads rows incrementally and destroys the native stream on close", async () => {
    const stream = new Readable({ objectMode: true, read() { return undefined; } });
    const reader = new MysqlStreamingDataReader(
      stream as never,
      [{ name: "id", columnType: 3 }],
    );
    stream.push([1]);
    stream.push([2]);

    expect(await reader.read()).toBe(true);
    expect(reader.getValue(0)).toBe(1);
    expect(await reader.read()).toBe(true);
    expect(reader.getValue(0)).toBe(2);

    const destroySpy = jest.spyOn(stream, "destroy");
    await reader.close();
    expect(destroySpy).toHaveBeenCalled();
  });

  it("covers the MySQL protocol numeric types used by metadata and result panels", () => {
    expect(mysqlColumnTypeName(0)).toBe("DECIMAL");
    expect(mysqlColumnTypeName(246)).toBe("DECIMAL");
    expect(mysqlColumnTypeName(245)).toBe("JSON");
    expect(mysqlColumnTypeName(252)).toBe("BLOB");
  });
});
