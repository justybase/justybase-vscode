jest.unmock('chevrotain');

import {
    isWebviewCommandMessage,
    isWebviewMessageRecord,
    isWebviewString,
    isWebviewTypeMessage,
    readWebviewBoolean,
    readWebviewFiniteNumber,
    readWebviewString,
} from '../contracts/webviews';
import { validateTableDesignerDdlSql } from '../views/tableDesignerDdlGuard';

describe('webview message boundary guards', () => {
    it.each([null, undefined, 1, true, 'ready', [], () => undefined, new Date()])(
        'rejects non-record payload %p',
        value => {
            expect(isWebviewMessageRecord(value)).toBe(false);
            expect(isWebviewCommandMessage(value as unknown)).toBe(false);
            expect(isWebviewTypeMessage(value as unknown)).toBe(false);
        },
    );

    it('rejects prototype-polluted records and own __proto__ keys', () => {
        const inherited = Object.create({ command: 'ready' }) as unknown;
        expect(isWebviewCommandMessage(inherited)).toBe(false);

        const ownProto = JSON.parse('{"command":"ready","__proto__":{"polluted":true}}') as unknown;
        expect(isWebviewMessageRecord(ownProto)).toBe(false);
        expect(isWebviewCommandMessage(ownProto)).toBe(false);
        expect(isWebviewTypeMessage(ownProto)).toBe(false);
    });

    it('accepts plain records with a non-empty string discriminant', () => {
        expect(isWebviewCommandMessage({ command: 'ready' })).toBe(true);
        expect(isWebviewTypeMessage({ type: 'ready' })).toBe(true);
        expect(isWebviewCommandMessage({ command: '' })).toBe(false);
        expect(isWebviewCommandMessage({ command: '   ' })).toBe(false);
        expect(isWebviewCommandMessage({ command: 'constructor' })).toBe(false);
        expect(isWebviewCommandMessage({ command: 42 })).toBe(false);
        expect(isWebviewTypeMessage({ command: 'ready' })).toBe(false);
        expect(isWebviewCommandMessage(Object.assign(Object.create(null) as object, { command: 'ready' }))).toBe(true);
    });

    it('reads bounded string fields without coercing other types', () => {
        const record: Record<string, unknown> = {
            text: 'hello',
            long: '123456',
            number: 42,
            enabled: true,
            disabled: 'true',
            count: 3,
            notFinite: Number.POSITIVE_INFINITY,
            nested: { text: 'x' },
        };
        expect(isWebviewString('x')).toBe(true);
        expect(isWebviewString(1)).toBe(false);
        expect(readWebviewString(record, 'text')).toBe('hello');
        expect(readWebviewString(record, 'long', 3)).toBeUndefined();
        expect(readWebviewString(record, 'number')).toBeUndefined();
        expect(readWebviewString(record, 'missing')).toBeUndefined();
        expect(readWebviewBoolean(record, 'enabled')).toBe(true);
        expect(readWebviewBoolean(record, 'disabled')).toBeUndefined();
        expect(readWebviewFiniteNumber(record, 'count')).toBe(3);
        expect(readWebviewFiniteNumber(record, 'notFinite')).toBeUndefined();
    });
});

describe('table designer DDL guard', () => {
    it.each([
        'CREATE TABLE IF NOT EXISTS public.orders (\n    id BIGINT NOT NULL\n);',
        'CREATE GLOBAL TEMPORARY TABLE APP."orders" (\n    "id" NUMBER(10,0)\n) ON COMMIT PRESERVE ROWS;',
        'CREATE TABLE #orders ([id] INT);',
        'CREATE TEMP TABLE t (id INT);',
    ])('accepts a single CREATE TABLE statement: %s', ddl => {
        expect(validateTableDesignerDdlSql(ddl)).toBe(ddl.trim());
    });

    it.each([
        null,
        undefined,
        42,
        '',
        '   ',
        'DROP TABLE admin.orders',
        'CREATE VIEW v AS SELECT 1',
        'CREATE TABLE t (id INT); DROP TABLE admin.orders',
        'CREATE TABLE t (id INT); INSERT INTO t VALUES (1)',
        `CREATE TABLE t (id INT);\u0000DROP TABLE x`,
    ])('rejects non-table or multi-statement DDL: %p', ddl => {
        expect(() => validateTableDesignerDdlSql(ddl)).toThrow();
    });
});
