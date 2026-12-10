/**
 * Live-verified Oracle PL/SQL construct corpus.
 *
 * Every positive case was executed against Oracle Database 23ai Free
 * (ephemeral container, see scripts/live/oracleContainer.mjs) and accepted —
 * either cleanly or with a deliberate runtime raise (`liveExpect: 'raises'`,
 * which still proves the unit compiles). The parser suite asserts the same
 * verdicts offline; the live suite re-executes them against a real database.
 * Cases that the database also rejects belong in ORACLE_MATRIX_REJECTED_CASES.
 */
export interface OracleMatrixCase {
    id: string;
    sql: string;
    /** `raises` = compiles, but execution raises the expected ORA error. */
    liveExpect: 'ok' | 'raises';
    /** Extra statement executed after `sql` on the live database (e.g. CALL). */
    call?: string;
}

const proc = (id: string, sql: string, call?: string): OracleMatrixCase => ({ id, sql, liveExpect: 'ok', call });

export const ORACLE_MATRIX_POSITIVE_CASES: OracleMatrixCase[] = [
    // Explicit cursors and cursor attributes.
    { id: 'explicit-cursor', sql: `DECLARE CURSOR c IS SELECT id FROM t; v NUMBER; BEGIN OPEN c; FETCH c INTO v; CLOSE c; END;`, liveExpect: 'ok' },
    { id: 'for-over-cursor', sql: `DECLARE CURSOR c IS SELECT id FROM t; BEGIN FOR r IN c LOOP NULL; END LOOP; END;`, liveExpect: 'ok' },
    { id: 'cursor-attributes', sql: `DECLARE CURSOR c IS SELECT id FROM t; v NUMBER; BEGIN OPEN c; FETCH c INTO v; IF c%FOUND THEN NULL; END IF; CLOSE c; END;`, liveExpect: 'ok' },
    proc('proc-explicit-cursor', `CREATE OR REPLACE PROCEDURE p_jbl_mx AS CURSOR c IS SELECT id FROM t; v NUMBER; BEGIN OPEN c; FETCH c INTO v; CLOSE c; END;`, 'BEGIN p_jbl_mx; END;'),
    { id: 'parametric-cursor', sql: `DECLARE CURSOR c(p_id NUMBER) IS SELECT id FROM t WHERE id = p_id; v NUMBER; BEGIN OPEN c(1); FETCH c INTO v; CLOSE c; END;`, liveExpect: 'ok' },
    { id: 'parametric-cursor-percenttype', sql: `DECLARE CURSOR c(p_id t.id%TYPE) IS SELECT id FROM t WHERE id = p_id; v NUMBER; BEGIN OPEN c(1); FETCH c INTO v; CLOSE c; END;`, liveExpect: 'ok' },
    proc('proc-parametric-cursor', `CREATE OR REPLACE PROCEDURE p_jbl_mx AS CURSOR c(p_id NUMBER, p_name VARCHAR2 DEFAULT 'x') IS SELECT id FROM t WHERE id = p_id; v NUMBER; BEGIN OPEN c(1); FETCH c INTO v; CLOSE c; END;`, 'BEGIN p_jbl_mx; END;'),
    // Local types: records, collections, ref cursors, subtypes.
    { id: 'record-type', sql: `DECLARE TYPE t_rec IS RECORD (a NUMBER, b VARCHAR2(10)); v t_rec; BEGIN v.a := 1; v.b := 'x'; END;`, liveExpect: 'ok' },
    { id: 'rowtype-select-into', sql: `DECLARE r t%ROWTYPE; BEGIN SELECT * INTO r FROM t WHERE id = 1; END;`, liveExpect: 'ok' },
    { id: 'associative-array', sql: `DECLARE TYPE t_tab IS TABLE OF NUMBER INDEX BY PLS_INTEGER; v t_tab; BEGIN v(1) := 5; END;`, liveExpect: 'ok' },
    { id: 'varray', sql: `DECLARE TYPE t_var IS VARRAY(10) OF NUMBER; v t_var := t_var(1, 2); BEGIN NULL; END;`, liveExpect: 'ok' },
    { id: 'bulk-collect', sql: `DECLARE TYPE t_tab IS TABLE OF t.id%TYPE; v t_tab; BEGIN SELECT id BULK COLLECT INTO v FROM t; END;`, liveExpect: 'ok' },
    { id: 'forall', sql: `DECLARE TYPE t_tab IS TABLE OF NUMBER; v t_tab := t_tab(99); BEGIN FORALL i IN 1..1 INSERT INTO t VALUES (v(i), 'x'); END;`, liveExpect: 'ok' },
    { id: 'forall-save-exceptions', sql: `DECLARE TYPE t_tab IS TABLE OF NUMBER; v t_tab := t_tab(98); BEGIN FORALL i IN 1..1 SAVE EXCEPTIONS INSERT INTO t VALUES (v(i), 'x'); END;`, liveExpect: 'ok' },
    { id: 'ref-cursor', sql: `DECLARE TYPE rc IS REF CURSOR; v rc; BEGIN OPEN v FOR SELECT id FROM t; CLOSE v; END;`, liveExpect: 'ok' },
    { id: 'plain-subtype', sql: `DECLARE SUBTYPE pos IS NUMBER(10); v pos := 1; BEGIN NULL; END;`, liveExpect: 'ok' },
    { id: 'table-of-tstz-indexby', sql: `DECLARE TYPE t_tab IS TABLE OF TIMESTAMP WITH TIME ZONE INDEX BY PLS_INTEGER; v t_tab; BEGIN v(1) := SYSTIMESTAMP; END;`, liveExpect: 'ok' },
    { id: 'table-of-double-indexby', sql: `DECLARE TYPE t_tab IS TABLE OF DOUBLE PRECISION INDEX BY PLS_INTEGER; v t_tab; BEGIN v(1) := 1.5; END;`, liveExpect: 'ok' },
    { id: 'table-of-tstz-nested', sql: `DECLARE TYPE t_tab IS TABLE OF TIMESTAMP WITH TIME ZONE; v t_tab := t_tab(SYSTIMESTAMP); BEGIN NULL; END;`, liveExpect: 'ok' },
    { id: 'table-of-varchar-indexby', sql: `DECLARE TYPE t_tab IS TABLE OF VARCHAR2(10) INDEX BY PLS_INTEGER; v t_tab; BEGIN v(1) := 'x'; END;`, liveExpect: 'ok' },
    proc('proc-table-of-tstz', `CREATE OR REPLACE PROCEDURE p_jbl_mx AS TYPE t_tab IS TABLE OF TIMESTAMP WITH TIME ZONE INDEX BY PLS_INTEGER; v t_tab; BEGIN v(1) := SYSTIMESTAMP; END;`, 'BEGIN p_jbl_mx; END;'),
    proc('proc-record-type', `CREATE OR REPLACE PROCEDURE p_jbl_mx AS TYPE t_rec IS RECORD (a NUMBER, b VARCHAR2(10)); v t_rec; BEGIN v.a := 1; END;`, 'BEGIN p_jbl_mx; END;'),
    proc('proc-subtype-assoc-array', `CREATE OR REPLACE PROCEDURE p_jbl_mx AS SUBTYPE pos IS NUMBER(10); TYPE t_tab IS TABLE OF pos INDEX BY PLS_INTEGER; v t_tab; BEGIN v(1) := 5; END;`, 'BEGIN p_jbl_mx; END;'),
    proc('proc-bulk-collect', `CREATE OR REPLACE PROCEDURE p_jbl_mx AS TYPE t_tab IS TABLE OF NUMBER; v t_tab; BEGIN SELECT id BULK COLLECT INTO v FROM t; END;`, 'BEGIN p_jbl_mx; END;'),
    proc('proc-forall', `CREATE OR REPLACE PROCEDURE p_jbl_mx AS TYPE t_tab IS TABLE OF NUMBER; v t_tab := t_tab(97); BEGIN FORALL i IN 1..1 INSERT INTO t VALUES (v(i), 'x'); END;`, 'BEGIN p_jbl_mx; END;'),
    // Declarations: CONSTANT/NOT NULL/DEFAULT, nested subprograms, pragmas.
    { id: 'constant-not-null-default', sql: `DECLARE c1 CONSTANT NUMBER := 5; c2 NUMBER NOT NULL DEFAULT 3; BEGIN NULL; END;`, liveExpect: 'ok' },
    { id: 'nested-subprogram', sql: `DECLARE v NUMBER; FUNCTION f(x NUMBER) RETURN NUMBER IS BEGIN RETURN x; END; BEGIN v := f(1); END;`, liveExpect: 'ok' },
    proc('proc-nested-function', `CREATE OR REPLACE PROCEDURE p_jbl_mx AS v NUMBER; FUNCTION f(x NUMBER) RETURN NUMBER IS BEGIN RETURN x; END; BEGIN v := f(1); END;`, 'BEGIN p_jbl_mx; END;'),
    proc('proc-rowtype-constant', `CREATE OR REPLACE PROCEDURE p_jbl_mx AS r t%ROWTYPE; c1 CONSTANT NUMBER := 5; BEGIN NULL; END;`, 'BEGIN p_jbl_mx; END;'),
    { id: 'raise-application-error', sql: `BEGIN RAISE_APPLICATION_ERROR(-20001, 'boom'); END;`, liveExpect: 'raises' },
    { id: 'exception-init-pragma', sql: `DECLARE e EXCEPTION; PRAGMA EXCEPTION_INIT(e, -20001); BEGIN RAISE e; END;`, liveExpect: 'raises' },
    { id: 'user-exception', sql: `DECLARE e EXCEPTION; BEGIN RAISE e; EXCEPTION WHEN e THEN NULL; END;`, liveExpect: 'ok' },
    proc('proc-exception-declaration', `CREATE OR REPLACE PROCEDURE p_jbl_mx AS e EXCEPTION; PRAGMA EXCEPTION_INIT(e, -20001); BEGIN RAISE e; EXCEPTION WHEN e THEN NULL; END;`, 'BEGIN p_jbl_mx; END;'),
    // Labels, GOTO, loops.
    { id: 'labelled-block', sql: `<<outer>> BEGIN NULL; END outer;`, liveExpect: 'ok' },
    { id: 'goto-label', sql: `BEGIN GOTO lbl; <<lbl>> NULL; END;`, liveExpect: 'ok' },
    { id: 'nested-subblock-shadowing', sql: `DECLARE v NUMBER := 1; BEGIN DECLARE v NUMBER := 2; BEGIN NULL; END; END;`, liveExpect: 'ok' },
    proc('proc-label-goto', `CREATE OR REPLACE PROCEDURE p_jbl_mx AS BEGIN GOTO lbl; <<lbl>> NULL; END;`, 'BEGIN p_jbl_mx; END;'),
    proc('proc-labelled-block', `CREATE OR REPLACE PROCEDURE p_jbl_mx AS BEGIN <<outer>> BEGIN NULL; END outer; END;`, 'BEGIN p_jbl_mx; END;'),
    { id: 'loop-exit-when', sql: `BEGIN WHILE TRUE LOOP EXIT WHEN 1 = 1; END LOOP; END;`, liveExpect: 'ok' },
    { id: 'continue-when', sql: `BEGIN FOR i IN 1..3 LOOP CONTINUE WHEN i = 2; NULL; END LOOP; END;`, liveExpect: 'ok' },
    { id: 'case-statement', sql: `BEGIN CASE WHEN 1 = 1 THEN NULL; ELSE NULL; END CASE; END;`, liveExpect: 'ok' },
    { id: 'case-selector', sql: `BEGIN CASE 1 WHEN 1 THEN NULL; ELSE NULL; END CASE; END;`, liveExpect: 'ok' },
    proc('proc-exit-continue', `CREATE OR REPLACE PROCEDURE p_jbl_mx AS BEGIN FOR i IN 1..3 LOOP CONTINUE WHEN i = 2; EXIT WHEN i = 3; END LOOP; END;`, 'BEGIN p_jbl_mx; END;'),
    proc('proc-case-statement', `CREATE OR REPLACE PROCEDURE p_jbl_mx AS BEGIN CASE WHEN 1 = 1 THEN NULL; ELSE NULL; END CASE; END;`, 'BEGIN p_jbl_mx; END;'),
    // Implicit procedure calls and transaction statements in blocks.
    { id: 'implicit-call', sql: `BEGIN DBMS_OUTPUT.PUT_LINE('x'); END;`, liveExpect: 'ok' },
    { id: 'paramless-call', sql: `BEGIN DBMS_OUTPUT.DISABLE; END;`, liveExpect: 'ok' },
    proc('proc-implicit-call', `CREATE OR REPLACE PROCEDURE p_jbl_mx AS BEGIN DBMS_OUTPUT.PUT_LINE('x'); END;`, 'BEGIN p_jbl_mx; END;'),
    { id: 'savepoint-rollback-to', sql: `BEGIN SAVEPOINT s1; ROLLBACK TO s1; END;`, liveExpect: 'ok' },
    { id: 'lock-table-in-block', sql: `BEGIN LOCK TABLE t IN EXCLUSIVE MODE; END;`, liveExpect: 'ok' },
    { id: 'pls-integer-boolean', sql: `DECLARE a PLS_INTEGER := 1; b BOOLEAN := TRUE; BEGIN NULL; END;`, liveExpect: 'ok' },
    // DML forms inside blocks.
    { id: 'merge-in-block', sql: `BEGIN MERGE INTO t USING (SELECT 1 AS id, 'x' AS name FROM DUAL) s ON (t.id = s.id) WHEN MATCHED THEN UPDATE SET t.name = s.name WHEN NOT MATCHED THEN INSERT VALUES (s.id, s.name); END;`, liveExpect: 'ok' },
    proc('proc-merge', `CREATE OR REPLACE PROCEDURE p_jbl_mx AS BEGIN MERGE INTO t USING (SELECT 1 AS id FROM DUAL) s ON (t.id = s.id) WHEN MATCHED THEN UPDATE SET t.name = 'x'; END;`, 'BEGIN p_jbl_mx; END;'),
    // Units: triggers and packages with structured members. The package body
    // case relies on the spec case appearing earlier in this list.
    { id: 'trigger-referencing-when', sql: `CREATE OR REPLACE TRIGGER trg_jbl_mx BEFORE UPDATE OF name ON t REFERENCING OLD AS o NEW AS n FOR EACH ROW WHEN (n.id > 0) BEGIN NULL; END;`, liveExpect: 'ok' },
    { id: 'package-spec-types', sql: `CREATE OR REPLACE PACKAGE pkg_jbl_mx AS TYPE t_rec IS RECORD (a NUMBER); CURSOR c RETURN t_rec; gc CONSTANT NUMBER := 1; FUNCTION f RETURN NUMBER; END pkg_jbl_mx;`, liveExpect: 'ok' },
    { id: 'package-body-types', sql: `CREATE OR REPLACE PACKAGE BODY pkg_jbl_mx AS TYPE t_ignored IS RECORD (a NUMBER); FUNCTION f RETURN NUMBER IS BEGIN RETURN gc; END; END pkg_jbl_mx;`, liveExpect: 'ok' },
    { id: 'package-spec-parametric-cursor', sql: `CREATE OR REPLACE PACKAGE pkg_jbl_mx2 AS TYPE t_rec IS RECORD (a NUMBER); CURSOR c(p_id NUMBER) RETURN t_rec; END pkg_jbl_mx2;`, liveExpect: 'ok' },
];

/**
 * Forms the database rejects as well; the parser must not accept them either.
 * (`SELECT ... INTO STRICT` and subtype CHECK constraints were probed live
 * and are not part of the 23ai Free syntax accepted by this build.)
 */
export const ORACLE_MATRIX_REJECTED_CASES: Array<{ id: string; sql: string }> = [
    {
        id: 'variable-after-subprogram',
        sql: `DECLARE FUNCTION f(x NUMBER) RETURN NUMBER IS BEGIN RETURN x; END; v NUMBER; BEGIN v := f(1); END;`,
    },
    {
        id: 'subtype-check-constraint',
        sql: `DECLARE SUBTYPE pos IS NUMBER(10) CHECK (VALUE > 0); v pos := 1; BEGIN NULL; END;`,
    },
    {
        id: 'unterminated-anonymous-block',
        sql: `BEGIN NULL;`,
    },
    // Structured-path garbage: inside CREATE PROCEDURE bodies these forms
    // must not decompose into per-token statements.
    {
        id: 'structured-garbage-statement',
        sql: `CREATE OR REPLACE PROCEDURE p_strict AS BEGIN FOO BAR BAZ; END;`,
    },
    {
        id: 'structured-broken-select',
        sql: `CREATE OR REPLACE PROCEDURE p_strict AS BEGIN SELECT FROM WHERE; END;`,
    },
    {
        id: 'structured-if-without-condition',
        sql: `CREATE OR REPLACE PROCEDURE p_strict AS BEGIN IF THEN NULL; END IF; END;`,
    },
    {
        id: 'structured-exit-when-missing-condition',
        sql: `CREATE OR REPLACE PROCEDURE p_strict AS BEGIN WHILE TRUE LOOP EXIT WHEN; END LOOP; END;`,
    },
    {
        id: 'structured-unterminated-call',
        sql: `CREATE OR REPLACE PROCEDURE p_strict AS BEGIN DBMS_OUTPUT.PUT_LINE(; END;`,
    },
    {
        id: 'structured-goto-missing-label',
        sql: `CREATE OR REPLACE PROCEDURE p_strict AS BEGIN GOTO; END;`,
    },
];
