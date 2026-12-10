import { buildColumnTypeName, normalizeExecutableSql } from '../../../../extensions/oracle/src/oracleConnection';

describe('Oracle executable SQL normalization', () => {
    it('preserves the terminating semicolon of labelled PL/SQL blocks', () => {
        expect(normalizeExecutableSql('<<outer>> BEGIN NULL; END outer;'))
            .toBe('<<outer>> BEGIN NULL; END outer;');
        expect(normalizeExecutableSql('<<outer>> DECLARE v NUMBER; BEGIN NULL; END outer;'))
            .toBe('<<outer>> DECLARE v NUMBER; BEGIN NULL; END outer;');
    });

    it('preserves semicolons of anonymous blocks and strips them elsewhere', () => {
        expect(normalizeExecutableSql('BEGIN NULL; END;')).toBe('BEGIN NULL; END;');
        expect(normalizeExecutableSql('SELECT 1 FROM DUAL;')).toBe('SELECT 1 FROM DUAL');
        expect(normalizeExecutableSql('DELETE FROM t WHERE id = 1;')).toBe('DELETE FROM t WHERE id = 1');
    });
});

describe('Oracle result metadata type names', () => {
    it('preserves NUMBER precision and scale', () => {
        expect(buildColumnTypeName({
            dbTypeName: 'NUMBER',
            precision: 10,
            scale: 2,
        })).toBe('NUMBER(10,2)');
    });

    it('keeps unconstrained NUMBER distinguishable from a scaled NUMBER', () => {
        expect(buildColumnTypeName({
            dbTypeName: 'NUMBER',
            precision: 0,
            scale: -127,
        })).toBe('NUMBER');
    });

    it.each([
        ['VARCHAR2', 20, 'VARCHAR2(20)'],
        ['CHAR', 8, 'CHAR(8)'],
        ['RAW', 16, 'RAW(16)'],
    ])('preserves %s length metadata', (typeName, length, expected) => {
        expect(buildColumnTypeName({
            dbTypeName: typeName,
            byteSize: length,
        })).toBe(expected);
    });

    it('uses the native Oracle type name when dbTypeName is absent', () => {
        expect(buildColumnTypeName({
            dbType: {
                name: 'DB_TYPE_VARCHAR',
                columnTypeName: 'VARCHAR2',
            },
            byteSize: 30,
        })).toBe('VARCHAR2(30)');
    });

    it('preserves timestamp precision', () => {
        expect(buildColumnTypeName({
            dbTypeName: 'TIMESTAMP',
            precision: 6,
        })).toBe('TIMESTAMP(6)');
    });

    it('places precision before the time-zone suffix', () => {
        expect(buildColumnTypeName({
            dbTypeName: 'TIMESTAMP WITH TIME ZONE',
            precision: 6,
        })).toBe('TIMESTAMP(6) WITH TIME ZONE');
    });
});
