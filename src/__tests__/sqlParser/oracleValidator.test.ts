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

    // Parse-clean with scope semantics applied: local types (t_rec, t_tab),
    // %ROWTYPE bases and PLS_INTEGER are no longer unknown-data-type errors;
    // only the unknown-package diagnostic for DBMS_OUTPUT may remain.
    const codes = result.errors.map((error) => error.code);
    expect(codes).not.toContain('PAR001');
    expect(codes).toEqual([]);

    const packageResult = new SqlValidator(undefined, oracleSqlAuthoring.validation).validate(`
      CREATE OR REPLACE PACKAGE pkg_cover AS
        TYPE t_rec IS RECORD (a NUMBER);
        CURSOR c RETURN t_rec;
        gc CONSTANT NUMBER := 1;
      END pkg_cover;
    `);
    expect(packageResult.errors.map((error) => error.code)).not.toContain('PAR001');
  });

  it('registers explicit cursors and reports unused ones (SQL039)', () => {
    const validator = new SqlValidator(undefined, oracleSqlAuthoring.validation);

    const unused = validator.validate(`
      CREATE OR REPLACE PROCEDURE p AS
        CURSOR c_unused IS SELECT 1 FROM DUAL;
      BEGIN
        NULL;
      END;
    `);
    expect(unused.warnings.filter((w) => w.code === 'SQL039').map((w) => w.message))
      .toEqual([expect.stringContaining('C_UNUSED')]);

    const used = validator.validate(`
      CREATE OR REPLACE PROCEDURE p AS
        CURSOR c IS SELECT 1 FROM DUAL;
        v NUMBER;
      BEGIN
        OPEN c;
        FETCH c INTO v;
        CLOSE c;
      END;
    `);
    expect(used.warnings.map((w) => w.code)).not.toContain('SQL039');
    expect(used.errors.map((e) => e.code)).not.toContain('PAR001');
  });

  it('registers FOR loop variables and attributes cursor use from the header', () => {
    const validator = new SqlValidator(undefined, oracleSqlAuthoring.validation);
    const result = validator.validate(`
      CREATE OR REPLACE PROCEDURE p AS
        CURSOR c IS SELECT 1 AS id FROM DUAL;
        v NUMBER;
      BEGIN
        FOR r IN c LOOP
          v := r.id;
        END LOOP;
        FOR i IN 1..3 LOOP
          NULL;
        END LOOP;
      END;
    `);

    const unused = result.warnings.filter((w) => w.code === 'SQL039').map((w) => w.message);
    // Loop variable i is never referenced; cursor c and record r are used.
    expect(unused).toEqual([expect.stringContaining("'I'")]);
    expect(result.errors.map((e) => e.code)).not.toContain('PAR001');
  });

  it('validates record field access against locally declared RECORD types (SQL042)', () => {
    const validator = new SqlValidator(undefined, oracleSqlAuthoring.validation);
    const wrap = (body: string) => `
      CREATE OR REPLACE PROCEDURE p AS
        TYPE t_inner IS RECORD (x NUMBER);
        TYPE t_outer IS RECORD (inner1 t_inner, n NUMBER);
        SUBTYPE my_outer IS t_outer;
        v my_outer;
      BEGIN
        ${body}
      END;
    `;

    const ok = validator.validate(wrap('v.inner1.x := 1; v.n := 2;'));
    expect(ok.errors.map((e) => e.code)).not.toContain('SQL042');
    expect(ok.errors.map((e) => e.code)).not.toContain('SQL013');

    const typo = validator.validate(wrap('v.inner1.y := 1;'));
    expect(typo.errors.filter((e) => e.code === 'SQL042').map((e) => e.message))
      .toEqual([expect.stringContaining('T_INNER')]);

    const unknownTop = validator.validate(wrap('v.zzz := 1;'));
    expect(unknownTop.errors.filter((e) => e.code === 'SQL042').map((e) => e.message))
      .toEqual([expect.stringContaining('T_OUTER')]);
  });

  it('validates collection subscripts against declared types (SQL043)', () => {
    const validator = new SqlValidator(undefined, oracleSqlAuthoring.validation);
    const wrap = (body: string) => `
      CREATE OR REPLACE PROCEDURE p AS
        TYPE t_rec IS RECORD (a NUMBER);
        TYPE t_tab IS TABLE OF NUMBER INDEX BY PLS_INTEGER;
        rec t_rec;
        coll t_tab;
        n NUMBER;
      BEGIN
        ${body}
      END;
    `;

    const ok = validator.validate(wrap('coll(1) := 5; n := coll(2);'));
    expect(ok.errors.map((e) => e.code)).not.toContain('SQL043');
    expect(ok.errors.map((e) => e.code)).not.toContain('SQL013');

    const subscriptOnRecord = validator.validate(wrap('rec(1) := 5;'));
    expect(subscriptOnRecord.errors.map((e) => e.code)).toContain('SQL043');

    const subscriptOnRecordExpr = validator.validate(wrap('n := rec(1);'));
    expect(subscriptOnRecordExpr.errors.map((e) => e.code)).toContain('SQL043');

    const fieldOnCollection = validator.validate(wrap('coll.x := 5;'));
    expect(fieldOnCollection.errors.map((e) => e.code)).toContain('SQL043');
  });

  it('does not report local types or %ROWTYPE bases as unknown data types', () => {
    const validator = new SqlValidator(undefined, oracleSqlAuthoring.validation);
    const result = validator.validate(`
      CREATE OR REPLACE PROCEDURE p AS
        TYPE t_rec IS RECORD (a NUMBER);
        SUBTYPE pos IS NUMBER(10);
        v t_rec;
        w pos;
        r employees%ROWTYPE;
        big PLS_INTEGER;
      BEGIN
        v.a := w;
        big := 1;
      END;
    `);

    expect(result.errors.map((e) => e.code)).not.toContain('SQL013');
    expect(result.errors.map((e) => e.code)).not.toContain('PAR001');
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

  it('accepts MODEL rules over declared measures and dimensions', () => {
    const result = new SqlValidator(undefined, oracleSqlAuthoring.validation).validate(
      'SELECT id, val FROM orders MODEL DIMENSION BY (id) MEASURES (val) RULES (val[id BETWEEN 1 AND 5] = val[id = 1] + 1, val[id IS ANY] = 1);',
    );

    expect(result.errors.map((error) => error.code)).not.toContain('SQL054');
    expect(result.errors.map((error) => error.code)).not.toContain('SQL055');
  });

  it('reports undeclared MODEL measures (SQL054) and dimensions (SQL055)', () => {
    const validator = new SqlValidator(undefined, oracleSqlAuthoring.validation);

    const badMeasure = validator.validate(
      'SELECT id, val FROM orders MODEL DIMENSION BY (id) MEASURES (val) RULES (bogus[id = 1] = 99);',
    );
    expect(badMeasure.errors.map((error) => error.code)).toContain('SQL054');

    const badDimension = validator.validate(
      'SELECT id, val FROM orders MODEL DIMENSION BY (id) MEASURES (val) RULES (val[nope = 1] = 99);',
    );
    expect(badDimension.errors.map((error) => error.code)).toContain('SQL055');

    const badRhsMeasure = validator.validate(
      'SELECT id, val FROM orders MODEL DIMENSION BY (id) MEASURES (val) RULES (val[id = 1] = other[id = 1]);',
    );
    expect(badRhsMeasure.errors.map((error) => error.code)).toContain('SQL054');
  });

  it('accepts functions over cells, CV() and symbolic ORDER BY in MODEL rules', () => {
    const validator = new SqlValidator(undefined, oracleSqlAuthoring.validation);

    const functions = validator.validate(
      'SELECT id, val FROM orders MODEL DIMENSION BY (id) MEASURES (val) RULES (val[id = 1] = ABS(val[id = 2]) + ROUND(val[id = 3] + 0.6), val[id = 1] = PRESENTV(val[id = 99], 99, 0), val[id = 2] = val[id = CV(id) - 1] + CV(id));',
    );
    expect(functions.errors.map((error) => error.code)).not.toContain('SQL054');
    expect(functions.errors.map((error) => error.code)).not.toContain('SQL055');

    const symbolic = validator.validate(
      'SELECT id, val FROM orders MODEL DIMENSION BY (id) MEASURES (val) RULES (val[id IS ANY] ORDER BY id = val[id = 1] + 1);',
    );
    expect(symbolic.errors.map((error) => error.code)).not.toContain('SQL054');
    expect(symbolic.errors.map((error) => error.code)).not.toContain('SQL055');
  });

  it('reports unknown CV() dimensions (SQL055) in MODEL rules', () => {
    const validator = new SqlValidator(undefined, oracleSqlAuthoring.validation);

    const badCv = validator.validate(
      'SELECT id, val FROM orders MODEL DIMENSION BY (id) MEASURES (val) RULES (val[id = 1] = CV(nope));',
    );
    expect(badCv.errors.map((error) => error.code)).toContain('SQL055');

    const badCvPredicate = validator.validate(
      'SELECT id, val FROM orders MODEL DIMENSION BY (id) MEASURES (val) RULES (val[id = 2] = val[id = CV(nope) - 1]);',
    );
    expect(badCvPredicate.errors.map((error) => error.code)).toContain('SQL055');
  });

  it('validates qualified MODEL references against reference-model columns', () => {
    const validator = new SqlValidator(undefined, oracleSqlAuthoring.validation);
    const withRef = (rule: string) =>
      `SELECT id, val FROM orders MODEL REFERENCE refmodel ON (SELECT 1 AS id, 2 AS val FROM DUAL) DIMENSION BY (id) MEASURES (val) DIMENSION BY (id) MEASURES (val) RULES (${rule});`;

    expect(validator.validate(withRef('val[id = 1] = refmodel.val[id = 1]')).errors.map((e) => e.code)).not.toContain('SQL054');

    const badRefMeasure = validator.validate(withRef('val[id = 1] = refmodel.bogus[id = 1]'));
    expect(badRefMeasure.errors.map((error) => error.code)).toContain('SQL054');

    const unknownQualifier = validator.validate(withRef('val[id = 1] = nosuch.val[id = 1]'));
    expect(unknownQualifier.errors.map((error) => error.code)).toContain('SQL054');

    const badRefDimension = validator.validate(withRef('val[id = 1] = refmodel.val[nope = 1]'));
    expect(badRefDimension.errors.map((error) => error.code)).toContain('SQL055');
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
