import { jest } from "@jest/globals";
import { describe, expect, it } from "@jest/globals";

jest.unmock("chevrotain");

import { ORACLE_SQL_PARSING_RUNTIME, parseSqlStatements } from "../../sqlParser";
import { ORACLE_MATRIX_POSITIVE_CASES, ORACLE_MATRIX_REJECTED_CASES } from "./oracleMatrixCases";
import { SqlLexer as directOracleLexer } from "../../dialects/oracle/sql/lexer";
import { createSqlParserInstance as createOracleParser } from "../../dialects/oracle/sql/parser";

function parse(sql: string) {
  const result = parseSqlStatements({ sql, runtime: ORACLE_SQL_PARSING_RUNTIME });
  return result;
}

describe("Oracle SQL parser", () => {
  it("lexes Oracle-only keywords and bind variables", () => {
    expect(directOracleLexer.tokenize("CONNECT BY PRIOR :x ORDER SIBLINGS BY").tokens.map((token) => token.tokenType.name)).toEqual([
      "OracleConnect",
      "OracleBy",
      "OraclePrior",
      "OracleBindVariable",
      "OracleOrderSiblingsBy",
    ]);
  });

  it("lexes Oracle parameter modes as keyword tokens", () => {
    expect(directOracleLexer.tokenize("p IN NUMBER").tokens.map((token) => token.tokenType.name)).toEqual([
      "Identifier",
      "In",
      "Identifier",
    ]);
  });

  it("parses Oracle qualified binds, package calls, database links, and timestamp time zones", () => {
    const statements = [
      "SELECT DBMS_METADATA.GET_DDL('TABLE', 'T') FROM HR.EMPLOYEES@PROD;",
      "CREATE TABLE t (event_at TIMESTAMP WITH TIME ZONE);",
      "CREATE OR REPLACE SYNONYM s FOR HR.EMPLOYEES;",
      "BEGIN IF :NEW.ID IS NULL THEN :NEW.ID := seq.NEXTVAL; END IF; END;",
      "BEGIN COMMIT; ROLLBACK; BEGIN NULL; END; END;",
    ];

    for (const sql of statements) {
      const result = parse(sql);
      expect(result.lexResult.errors).toHaveLength(0);
      expect(result.actionableParserErrors).toHaveLength(0);
    }
  });

  it.each([
    "CREATE INDEX idx_orders ON orders (id);",
    "CREATE INDEX app.idx_orders ON app.orders (id, code);",
    "CREATE SEQUENCE seq_orders START WITH 10 INCREMENT BY 5 MAXVALUE 1000 MINVALUE 1 CYCLE CACHE 20 ORDER;",
    "SELECT SUM(val) OVER w FROM (SELECT 1 AS val FROM DUAL UNION ALL SELECT 2 FROM DUAL) s WINDOW w AS (ORDER BY val);",
    "SELECT SYSTIMESTAMP AT TIME ZONE 'UTC' FROM DUAL;",
    "SELECT employee_id, CONNECT_BY_ROOT employee_id AS root_id FROM employees CONNECT BY PRIOR employee_id = manager_id;",
    "SELECT id FROM orders FOR UPDATE OF id NOWAIT;",
    "SELECT id FROM orders FOR UPDATE SKIP LOCKED;",
    "SELECT q'[a'b]' FROM DUAL;",
    "DECLARE TYPE t_tab IS TABLE OF NUMBER INDEX BY PLS_INTEGER; v t_tab; BEGIN v(1) := 5; END;",
    "CREATE UNIQUE INDEX idx_orders ON orders (id);",
    "MERGE INTO orders t USING (SELECT 1 AS id, 'x' AS name FROM DUAL) s ON (t.id = s.id) WHEN MATCHED THEN UPDATE SET t.name = s.name DELETE WHERE t.id = 1 WHEN NOT MATCHED THEN INSERT (id, name) VALUES (s.id, s.name);",
    "MERGE INTO orders t USING src s ON (t.id = s.id) WHEN NOT MATCHED BY SOURCE THEN DELETE;",
    "SELECT SUM(val) OVER w FROM orders WINDOW w AS (ORDER BY val);",
    "SELECT q'#a#b#' FROM DUAL;",
    "SELECT JSON_OBJECT('a' VALUE 1, KEY 'b' VALUE 'x'), JSON_ARRAY(1, 2) FROM DUAL;",
    "SELECT LISTAGG(name, ',' ON OVERFLOW TRUNCATE '...' WITHOUT COUNT) WITHIN GROUP (ORDER BY name) FROM orders;",
    "SELECT jt.a FROM JSON_TABLE('[{\"a\":1}]', '$[*]' COLUMNS (a NUMBER PATH '$.a')) jt;",
    "SELECT id, val FROM orders MODEL DIMENSION BY (id) MEASURES (val) RETURN ALL ROWS RULES (val[1] = 99);",
    "SELECT id, val FROM orders MODEL PARTITION BY (grp) DIMENSION BY (id) MEASURES (val) RULES UPDATE (val[id = 1] = val[id = 1] + 5);",
    "SELECT id, val FROM orders MODEL DIMENSION BY (id) MEASURES (val) RULES (val[id BETWEEN 1 AND 5] = val[id = 1] + 1);",
    "SELECT id, val FROM orders MODEL DIMENSION BY (id) MEASURES (val) RULES (val[id IS ANY] = 0);",
    "SELECT id, val FROM orders MODEL DIMENSION BY (id) MEASURES (val) RULES ITERATE (1) UNTIL (val[id = 1] > 10) (val[id = 1] = val[id = 1] + 1);",
    "SELECT id, val FROM orders MODEL REFERENCE refmodel ON (SELECT 1 AS id, 2 AS val FROM DUAL) DIMENSION BY (id) MEASURES (val) DIMENSION BY (id) MEASURES (val) RULES (val[id = 1] = refmodel.val[id = 1]);",
    // Live-verified on 23ai: scalar functions may take cell references;
    // group functions over cells are rejected by the server (ORA-00934).
    "SELECT id, val FROM orders MODEL DIMENSION BY (id) MEASURES (val) RULES (val[id = 1] = ABS(val[id = 2]));",
    "SELECT id, val FROM orders MODEL DIMENSION BY (id) MEASURES (val) RULES (val[id = 1] = ROUND(val[id = 2] + 0.6));",
    "SELECT id, val FROM orders MODEL DIMENSION BY (id) MEASURES (val) RULES (val[id = 1] = PRESENTV(val[id = 2], 99, 0));",
    "SELECT id, val FROM orders MODEL DIMENSION BY (id) MEASURES (val) RULES (val[id = 2] = val[id = CV(id) - 1] + 1);",
    "SELECT id, val FROM orders MODEL DIMENSION BY (id) MEASURES (val) RULES (val[id = 1] = CV(id) + ABS(val[id = 3]));",
    "SELECT id, val FROM orders MODEL DIMENSION BY (id) MEASURES (val) RULES (val[id IS ANY] ORDER BY id = val[id = 1] + 1);",
    "SELECT * FROM (SELECT 1 AS id FROM DUAL) t, LATERAL (SELECT t.id AS x FROM DUAL) l;",
    "SELECT * FROM (SELECT 1 AS id FROM DUAL) t CROSS APPLY (SELECT t.id AS x FROM DUAL) a;",
    "SELECT * FROM (SELECT 1 AS id FROM DUAL) t OUTER APPLY (SELECT t.id AS x FROM DUAL) a WHERE a.x = 1;",
  ])("parses wave-1 Oracle constructs: %s", (sql) => {
    const result = parse(sql);
    expect(result.lexResult.errors).toHaveLength(0);
    expect(result.actionableParserErrors).toHaveLength(0);
  });

  it.each([
    "MERGE INTO orders t USING (SELECT 1 AS id FROM DUAL) s ON (t.id = s.id);",
    "MERGE INTO orders t USING (SELECT 1 AS id FROM DUAL) s ON",
  ])("rejects incomplete MERGE statements: %s", (sql) => {
    const result = parse(sql);
    expect(result.actionableParserErrors.length).toBeGreaterThan(0);
  });

  it.each([
    "SELECT * FROM dual LIMIT 1;",
    "SELECT * FROM DB..TABLE;",
  ])("rejects Netezza-only Oracle syntax: %s", (sql) => {
    const result = parse(sql);
    expect(result.actionableParserErrors.length).toBeGreaterThan(0);
  });

  it("constructs the Oracle parser", () => {
    expect(createOracleParser()).toBeDefined();
  });

  it.each([
    [
      "hierarchical query",
      `SELECT employee_id, manager_id FROM employees START WITH manager_id IS NULL CONNECT BY NOCYCLE PRIOR employee_id = manager_id ORDER SIBLINGS BY employee_id;`,
    ],
    [
      "pivot query",
      `SELECT * FROM (SELECT department_id, job_id, salary FROM employees) PIVOT (SUM(salary) FOR job_id IN ('IT' AS it, 'SALES' AS sales));`,
    ],
    [
      "DML returning",
      `INSERT INTO employees (employee_id, last_name) VALUES (:id, :name) RETURNING employee_id INTO :out_id;`,
    ],
    [
      "quoted identifiers and CTE",
      `WITH "Sales" AS (SELECT "EmployeeId" FROM employees) SELECT "EmployeeId" FROM "Sales";`,
    ],
    [
      "alternative quoted string",
      `SELECT q'[Oracle ''quoted'' text]' FROM DUAL;`,
    ],
    [
      "offset fetch first",
      `SELECT employee_id FROM employees ORDER BY employee_id OFFSET 5 ROWS FETCH FIRST 10 ROWS ONLY;`,
    ],
    [
      "offset fetch next",
      `SELECT employee_id FROM employees ORDER BY employee_id OFFSET 5 ROWS FETCH NEXT 10 ROWS ONLY;`,
    ],
    [
      "offset without fetch",
      `SELECT employee_id FROM employees ORDER BY employee_id OFFSET 5 ROWS;`,
    ],
    [
      "fetch first without offset",
      `SELECT employee_id FROM employees FETCH FIRST 10 ROWS ONLY;`,
    ],
  ])("parses %s without actionable errors", (_name, sql) => {
    const result = parse(sql);

    expect(result.lexResult.errors).toHaveLength(0);
    expect(result.actionableParserErrors).toHaveLength(0);
    expect(result.cst).toBeDefined();
  });

  it("recognizes anonymous PL/SQL blocks and routine units as one CST statement", () => {
    const result = parse(`DECLARE
  v_count NUMBER := 0;
BEGIN
  SELECT COUNT(*) INTO v_count FROM employees;
  DBMS_OUTPUT.PUT_LINE(v_count);
EXCEPTION
  WHEN OTHERS THEN NULL;
END;`);

    expect(result.lexResult.errors).toHaveLength(0);
    expect(result.actionableParserErrors).toHaveLength(0);
    expect(result.cst).toBeDefined();
  });

  it("keeps nested PL/SQL control blocks inside the outer block", () => {
    const result = parse(`BEGIN
  IF 1 = 1 THEN
    NULL;
  END IF;
  NULL;
END;`);

    expect(result.lexResult.errors).toHaveLength(0);
    expect(result.actionableParserErrors).toHaveLength(0);
  });

  it("parses Oracle FOR and WHILE loop bodies", () => {
    const result = parse(`BEGIN
      FOR i IN 1..3 LOOP
        WHILE i > 0 LOOP
          NULL;
        END LOOP;
      END LOOP;
    END;`);

    expect(result.lexResult.errors).toHaveLength(0);
    expect(result.actionableParserErrors).toHaveLength(0);
  });

  it("rejects an unterminated anonymous block", () => {
    const result = parse("BEGIN NULL;");

    expect(result.actionableParserErrors.length).toBeGreaterThan(0);
  });

  it.each([
    ["named notation in PL/SQL call", "CREATE OR REPLACE PROCEDURE p AS BEGIN pkg.proc(p => 1, q => 'x'); END;"],
    ["named notation in SELECT call", "SELECT pkg.f(p => 1) FROM dual;"],
    ["positional comparison argument stays positional", "SELECT pkg.f(p = 1) FROM dual;"],
  ])("parses %s without actionable errors", (_name, sql) => {
    const result = parse(sql);

    expect(result.lexResult.errors).toHaveLength(0);
    expect(result.actionableParserErrors).toHaveLength(0);
  });

  it.each(ORACLE_MATRIX_POSITIVE_CASES.map((testCase) => [testCase.id, testCase.sql] as const))(
    "parses live-verified Oracle construct: %s",
    (_id, sql) => {
      const result = parse(sql);

      expect(result.lexResult.errors).toHaveLength(0);
      expect(result.actionableParserErrors).toHaveLength(0);
      expect(result.cst).toBeDefined();
    },
  );

  it.each(ORACLE_MATRIX_REJECTED_CASES.map((testCase) => [testCase.id, testCase.sql] as const))(
    "rejects Oracle construct the database also rejects: %s",
    (_id, sql) => {
      const result = parse(sql);

      expect(result.actionableParserErrors.length).toBeGreaterThan(0);
    },
  );

  it.each([
    "CREATE OR REPLACE PACKAGE BODY pkg AS BEGIN NULL;",
    "CREATE OR REPLACE TRIGGER trg BEFORE INSERT ON employees FOR EACH ROW BEGIN NULL;",
  ])("rejects an unterminated Oracle unit: %s", (sql) => {
    const result = parse(sql);

    expect(result.actionableParserErrors.length).toBeGreaterThan(0);
  });

  it.each([
    ["procedure", "CREATE OR REPLACE PROCEDURE p AS BEGIN NULL; END;"],
    ["function", "CREATE OR REPLACE FUNCTION f RETURN NUMBER IS BEGIN RETURN 1; END;"],
    ["parameterized function", "CREATE OR REPLACE FUNCTION f(p IN NUMBER, q IN OUT VARCHAR2 DEFAULT 'x') RETURN NUMBER IS v NUMBER := p; BEGIN RETURN v; END f;"],
    ["qualified function", "CREATE OR REPLACE FUNCTION HR.CALC_TOTAL(P_AMOUNT IN NUMBER) RETURN NUMBER IS V_TOTAL NUMBER; BEGIN V_TOTAL := P_AMOUNT; RETURN V_TOTAL; END;"],
    ["package", "CREATE OR REPLACE PACKAGE pkg AS FUNCTION value RETURN NUMBER; END pkg;"],
    ["package body", "CREATE OR REPLACE PACKAGE BODY pkg AS FUNCTION value RETURN NUMBER IS BEGIN RETURN 1; END value; END pkg;"],
    ["trigger", "CREATE OR REPLACE TRIGGER trg BEFORE INSERT ON employees FOR EACH ROW BEGIN NULL; END;"],
  ])("parses Oracle %s units", (_name, sql) => {
    const result = parse(sql);

    expect(result.lexResult.errors).toHaveLength(0);
    expect(result.actionableParserErrors).toHaveLength(0);
    expect(result.cst).toBeDefined();
  });

  it.each([
    "SELECT * FROM sales DISTRIBUTE ON (id);",
    "CREATE EXTERNAL TABLE ext_sales (id NUMBER);",
    "GROOM TABLE sales VERSIONS;",
    "GENERATE STATISTICS ON sales;",
    "CREATE TABLE sales (id NUMBER) DISTRIBUTE ON (id);",
    "CREATE TABLE sales (id NUMBER) ORGANIZE ON (id);",
  ])("does not enable Netezza-only syntax: %s", (sql) => {
    const result = parse(sql);

    expect(result.actionableParserErrors.length).toBeGreaterThan(0);
  });
});
