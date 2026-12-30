jest.unmock("chevrotain");

import {
  NetezzaSqlSemanticValidator,
  type SchemaProvider,
} from "../src/validation";

describe("NetezzaSqlSemanticValidator", () => {
  const schema: SchemaProvider = {
    getTable: (_database, _schema, name) =>
      name.toUpperCase() === "ORDERS"
        ? {
            name: "ORDERS",
            database: "DB",
            schema: "PUBLIC",
            isCte: false,
            isTempTable: false,
            columns: [
              { name: "ORDER_ID", dataType: "INTEGER" },
              { name: "DESCRIPTION", dataType: "VARCHAR(80)" },
            ],
          }
        : undefined,
    tableExists: (database, schemaName, name) =>
      name.toUpperCase() === "ORDERS" &&
      database === "DB" &&
      schemaName === "PUBLIC",
  };

  it("suggests an alias only for a unique source and avoids guessing with incomplete metadata", () => {
    const validator = new NetezzaSqlSemanticValidator(schema);
    const from = ' FROM DB."PUBLIC".ORDERS o';
    const suggestion = (tail: string) => validator.validate("SELECT x.ORDER_ID" + from + tail)
      .errors.find(error => error.code === "SQL003")?.suggestedFix;
    expect(suggestion("")?.toUpperCase()).toBe("O");
    expect(suggestion(' JOIN DB."PUBLIC".ORDERS b ON b.ORDER_ID = o.ORDER_ID')).toBeUndefined();
    expect(suggestion(' JOIN DB."PUBLIC".OTHER b ON b.ID = o.ORDER_ID')).toBeUndefined();
    expect(
      validator.validate('SELECT x.ORDER_ID FROM DB."PUBLIC".ORDERS')
        .errors.find(error => error.code === "SQL003")?.suggestedFix,
    ).toBe("ORDERS");
    const partial = validator.validate('SELECT OTHER_COL' + from + ' JOIN DB."PUBLIC".OTHER b ON b.ID = o.ORDER_ID');
    expect(partial.errors.some(error => error.code === "SQL004" && error.message.includes("OTHER_COL"))).toBe(false);
  });

  it("owns type-aware semantic diagnostics and scope construction", () => {
    const result = new NetezzaSqlSemanticValidator(schema).validate(
      "SELECT ORDER_ID FROM DB.\"PUBLIC\".ORDERS WHERE ORDER_ID = '1' AND DESCRIPTION > 10",
    );

    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings.map((warning) => warning.code)).toEqual(
      expect.arrayContaining(["SQL025", "SQL026"]),
    );
    expect(result.scope.level).toBe(0);
  });

  it.each([
    "%put 😀;\nSELECT FROM;",
    "%include \"😀.sql\";\nSELECT FROM;",
    "%if 1 %then %do;\n%put 😀;\n%end;\nSELECT FROM;",
  ])("keeps UTF-16 positions after masked macro directives: %s", (sql) => {
    const result = new NetezzaSqlSemanticValidator().validate(sql);
    const parserError = result.errors.find((error) => error.code === "PAR001");

    expect(parserError).toBeDefined();
    expect(parserError?.position.offset).toBe(
      sql.indexOf("SELECT") + "SELECT".length - 1,
    );
  });

  it("preserves EOF trailing-dot recovery while reporting a dot before a clause", () => {
    const validator = new NetezzaSqlSemanticValidator();

    expect(validator.validate("SELECT T.").errors).toEqual([]);
    expect(
      validator.validate("SELECT T. FROM DB.\"PUBLIC\".ORDERS T").errors,
    ).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "PAR001" })]),
    );
  });

  it("normalizes unavailable EOF token locations", () => {
    const result = new NetezzaSqlSemanticValidator().validate("SELECT 1 +");
    const parserError = result.errors.find((error) => error.code === "PAR001");

    expect(parserError).toBeDefined();
    expect(Object.values(parserError!.position).every((value) =>
      Number.isFinite(value) && value >= 0,
    )).toBe(true);
  });

  it("exposes the method-shaped unqualified-table capability", () => {
    const calls: string[] = [];
    const provider: SchemaProvider = {
      ...schema,
      getTable: (database, schemaName, name) =>
        database && schemaName ? schema.getTable(database, schemaName, name) : undefined,
      tableExists: (_database, _schemaName, name) => name.toUpperCase() === "ORDERS",
      canValidateUnqualifiedTableReferences: () => {
        calls.push("called");
        return true;
      },
    };

    new NetezzaSqlSemanticValidator(provider).validate("SELECT * FROM ORDERS");
    expect(calls).toContain("called");
  });

  it("does not validate schema objects or types hidden behind DECLARE macros", () => {
    const provider: SchemaProvider = {
      getTable: (_database, _schema, name) =>
        name.toUpperCase() === "ORDERS"
          ? {
              name: "ORDERS",
              database: "DB",
              schema: "PUBLIC",
              isCte: false,
              isTempTable: false,
              columns: [
                { name: "STATUS", dataType: "VARCHAR(20)" },
                { name: "ORDER_ID", dataType: "INTEGER" },
              ],
            }
          : undefined,
      tableExists: (_database, _schema, name) => name.toUpperCase() === "ORDERS",
    };

    const result = new NetezzaSqlSemanticValidator(provider).validate(`
DECLARE &TABLE_NAME = 'ORDERS';
DECLARE &SUFFIX = '2026';
DECLARE &SEARCHED = 'ACTIVE';
SELECT NAME_&SUFFIX FROM DB."PUBLIC".ORDERS WHERE STATUS = &SEARCHED;
SELECT * FROM DB."PUBLIC".&TABLE_NAME;
CREATE TABLE STAGE_&SUFFIX (ID INT4);
`);

    expect(result.errors).toEqual([]);
    expect(result.warnings.map((warning) => warning.code)).not.toContain("SQL025");
    expect(result.warnings.map((warning) => warning.code)).not.toContain("SQL026");
  });

  it("continues validating static references next to DECLARE macros", () => {
    const result = new NetezzaSqlSemanticValidator(schema).validate(
      "DECLARE &TABLE_NAME = 'ORDERS'; SELECT MISSING FROM DB.\"PUBLIC\".ORDERS;",
    );

    expect(result.errors.map((error) => error.code)).toContain("SQL004");
  });
});
