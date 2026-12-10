import { jest } from '@jest/globals';
import { describe, expect, it } from '@jest/globals';

jest.unmock('chevrotain');
import { oracleSqlAuthoring } from '../../../extensions/oracle/src/sql/authoring';
import { createMockSchemaProvider } from '../../sqlParser/schemaProvider';
import { SqlValidator } from '../../sqlParser/validator';

describe('Oracle SQL validator', () => {
  it.each(['app.sum', 'app.pkg.sum', '"app".sum', 'app."sum"'])(
    'preserves the qualified function name %s during validation', (functionName) => {
      const result = new SqlValidator(undefined, oracleSqlAuthoring.validation).validate(
        `SELECT ${functionName}(1) FROM dual WHERE ${functionName}(1) > 0`,
      );

      expect(result.errors.map(error => error.code)).not.toContain('SQL021');
      expect(result.errors.filter(error => error.code === 'SQL011').map(error => error.message)).toEqual([
        `Function '${functionName}' does not exist`,
        `Function '${functionName}' does not exist`,
      ]);
    },
  );

  it('still rejects unqualified aggregate functions in WHERE', () => {
    const result = new SqlValidator(undefined, oracleSqlAuthoring.validation).validate(
      'SELECT sum(1) FROM dual WHERE sum(1) > 0',
    );

    expect(result.errors.map(error => error.code)).toContain('SQL021');
  });

  it('validates an anonymous PL/SQL block through the Oracle runtime', () => {
    const result = new SqlValidator(undefined, oracleSqlAuthoring.validation).validate(`
      DECLARE
        v_count NUMBER := 0;
      BEGIN
        NULL;
      END;
    `);
    expect(result.errors).toHaveLength(0);
  });

  it('rejects Netezza-only statements in strict Oracle mode', () => {
    const result = new SqlValidator(undefined, oracleSqlAuthoring.validation).validate(
      'GROOM TABLE sales VERSIONS;',
    );

    expect(result.errors.length).toBeGreaterThan(0);
  });

  it('runs PL/SQL scope diagnostics for Oracle blocks', () => {
    const result = new SqlValidator(undefined, oracleSqlAuthoring.validation).validate(`
      DECLARE
        v_unused NUMBER;
      BEGIN
        SELECT employee_id FROM employees;
      END;
    `);
    expect(result.warnings.map((warning) => warning.code)).toEqual(
      expect.arrayContaining(['SQL037', 'SQL039']),
    );
  });

  it('does not report SELECT INTO targets as unused variables', () => {
    const result = new SqlValidator(undefined, oracleSqlAuthoring.validation).validate(`
      DECLARE
        v_count NUMBER;
      BEGIN
        SELECT 1 INTO v_count FROM dual;
      END;
    `);
    expect(result.warnings.map((warning) => warning.code)).not.toContain('SQL039');
  });

  it('warns on implicit type conversions in Oracle comparisons (SQL025/SQL026)', () => {
    const schema = createMockSchemaProvider([
      {
        database: 'ORCL',
        schema: 'HR',
        name: 'EMPLOYEES',
        columns: [
          { name: 'EMPLOYEE_ID', dataType: 'NUMBER(6)' },
          { name: 'LAST_NAME', dataType: 'VARCHAR2(25)' },
        ],
      },
    ]);
    const validator = new SqlValidator(schema, oracleSqlAuthoring.validation);

    const numericVsString = validator.validate(
      "SELECT * FROM HR.EMPLOYEES e WHERE e.EMPLOYEE_ID = 'A'",
    );
    expect(numericVsString.warnings.map((warning) => warning.code)).toContain('SQL025');

    const textVsNumericEquality = validator.validate(
      'SELECT * FROM HR.EMPLOYEES e WHERE e.LAST_NAME = 5',
    );
    expect(textVsNumericEquality.warnings.map((warning) => warning.code)).toContain('SQL025');

    const textVsNumericOrdered = validator.validate(
      'SELECT * FROM HR.EMPLOYEES e WHERE e.LAST_NAME > 5',
    );
    expect(textVsNumericOrdered.warnings.map((warning) => warning.code)).toContain('SQL026');

    const cleanComparison = validator.validate(
      "SELECT * FROM HR.EMPLOYEES e WHERE e.EMPLOYEE_ID = 5 AND e.LAST_NAME = 'King'",
    );
    expect(cleanComparison.warnings.map((warning) => warning.code)).not.toContain('SQL025');
    expect(cleanComparison.warnings.map((warning) => warning.code)).not.toContain('SQL026');
  });

  it('walks PL/SQL declaration and cursor constructs through the visitor', () => {
    const result = new SqlValidator(undefined, oracleSqlAuthoring.validation).validate(`
      CREATE OR REPLACE PROCEDURE p_cover AS
        TYPE t_rec IS RECORD (a NUMBER, b VARCHAR2(10));
        TYPE t_tab IS TABLE OF t_rec.a%TYPE INDEX BY PLS_INTEGER;
        TYPE t_var IS VARRAY(10) OF NUMBER;
        TYPE rc IS REF CURSOR;
        TYPE rc2 IS REF CURSOR RETURN t_rec;
        SUBTYPE pos IS NUMBER(10);
        CURSOR c IS SELECT employee_id FROM employees;
        CURSOR cp(p_id NUMBER) IS SELECT employee_id FROM employees WHERE employee_id = p_id;
        TYPE t_ts IS TABLE OF TIMESTAMP WITH TIME ZONE INDEX BY PLS_INTEGER;
        e EXCEPTION;
        PRAGMA EXCEPTION_INIT(e, -20001);
        r employees%ROWTYPE;
        v t_rec;
        n NUMBER := 0;
        result_cursor rc;
      BEGIN
        OPEN c;
        OPEN result_cursor FOR SELECT employee_id FROM employees;
        FETCH c INTO n;
        IF c%FOUND THEN
          <<lbl>> NULL;
          GOTO lbl;
        END IF;
        WHILE TRUE LOOP EXIT WHEN n > 10; CONTINUE WHEN n < 0; END LOOP;
        IF n < 0 THEN RAISE e; END IF;
        CASE WHEN n > 0 THEN NULL; ELSE NULL; END CASE;
        DBMS_OUTPUT.PUT_LINE('x');
        SAVEPOINT s1;
        ROLLBACK TO s1;
        SELECT employee_id BULK COLLECT INTO n FROM employees;
        OPEN cp(1);
        FETCH cp INTO n;
        CLOSE cp;
        CLOSE c;
        v.a := n;
      EXCEPTION
        WHEN e THEN RAISE;
        WHEN OTHERS THEN RAISE;
      END;
    `);

    // Parse-clean; the only errors are the validator's pre-existing
    // unknown-data-type diagnostics for the local types used above
    // (t_rec, t_tab, employees%ROWTYPE) and unknown-package diagnostics,
    // not grammar failures.
    const codes = result.errors.map((error) => error.code);
    expect(codes).not.toContain('PAR001');
    expect(codes.every((code) => code === 'SQL013' || code === 'SQL011')).toBe(true);

    const packageResult = new SqlValidator(undefined, oracleSqlAuthoring.validation).validate(`
      CREATE OR REPLACE PACKAGE pkg_cover AS
        TYPE t_rec IS RECORD (a NUMBER);
        CURSOR c RETURN t_rec;
        gc CONSTANT NUMBER := 1;
      END pkg_cover;
    `);
    expect(packageResult.errors.map((error) => error.code)).not.toContain('PAR001');
  });

  it('checks Oracle function returns and OUT parameter assignment', () => {
    const result = new SqlValidator(undefined, oracleSqlAuthoring.validation).validate(`
      CREATE OR REPLACE FUNCTION missing_return RETURN NUMBER IS
      BEGIN
        NULL;
      END;
      CREATE OR REPLACE PROCEDURE missing_out(p OUT NUMBER) IS
      BEGIN
        NULL;
      END;
    `);

    expect(result.warnings.map((warning) => warning.code)).toEqual(
      expect.arrayContaining(['SQL038', 'SQL040']),
    );
  });

  it('analyzes trigger PL/SQL bodies while accepting package units', () => {
    const result = new SqlValidator(undefined, oracleSqlAuthoring.validation).validate(`
      CREATE OR REPLACE PACKAGE BODY pkg AS
        FUNCTION value RETURN NUMBER IS BEGIN RETURN 1; END value;
      END pkg;
      CREATE OR REPLACE TRIGGER trg BEFORE INSERT ON employees FOR EACH ROW
      BEGIN
        SELECT employee_id FROM employees;
      END;
    `);

    expect(result.warnings.map((warning) => warning.code)).toContain('SQL037');
  });

  it('validates nested package-body routines as procedure scopes', () => {
    const result = new SqlValidator(undefined, oracleSqlAuthoring.validation).validate(`
      CREATE OR REPLACE PACKAGE BODY pkg AS
        FUNCTION missing RETURN NUMBER IS
          v_unused NUMBER;
        BEGIN
          NULL;
        END missing;
      END pkg;
    `);

    expect(result.warnings.map((warning) => warning.code)).toEqual(
      expect.arrayContaining(['SQL038', 'SQL039']),
    );
  });

  it('validates SQL statements embedded in Oracle PL/SQL blocks', () => {
    const schema = createMockSchemaProvider([
      {
        database: 'ORCL',
        schema: 'HR',
        name: 'EMPLOYEES',
        columns: ['EMPLOYEE_ID', 'MANAGER_ID'],
      },
    ]);
    const result = new SqlValidator(schema, oracleSqlAuthoring.validation).validate(`
      BEGIN
        SELECT missing_column INTO v_result FROM HR.EMPLOYEES;
      END;
    `);

    expect(result.errors.map((error) => error.code)).toContain('SQL004');
  });

  it('reports unsupported database.schema.object qualification in Oracle', () => {
    const result = new SqlValidator(undefined, oracleSqlAuthoring.validation).validate(
      'SELECT * FROM ORCL.HR.EMPLOYEES;',
    );

    const diagnostic = result.errors.find((error) => error.code === 'SQL050');
    expect(diagnostic).toBeDefined();
    expect(diagnostic?.suggestedFix).toBe('HR.EMPLOYEES');
  });
});
