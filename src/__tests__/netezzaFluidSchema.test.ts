import { netezzaMetadataProvider } from '../dialects/netezza/metadata/provider';
import { NETEZZA_FLUID_FUNCTION_ENV_PATTERN } from '../dialects/netezza/metadata/systemQueries';

function compact(sql: string): string {
    return sql.replace(/\s+/g, ' ').trim();
}

describe('Netezza fluid query data source schema group', () => {
    it('synthesises the FLUID group only when a fluid function exists', () => {
        const sql = netezzaMetadataProvider.buildTypeGroupsQuery('JUST_DATA');

        expect(sql).toContain('SELECT DISTINCT OBJTYPE');
        expect(sql).toContain("UNION");
        expect(compact(sql)).toContain("SELECT 'FLUID' FROM JUST_DATA.._V_FUNCTION");
        expect(sql).toContain(`ENV LIKE '${NETEZZA_FLUID_FUNCTION_ENV_PATTERN}'`);
        expect(sql.trim().endsWith('ORDER BY OBJTYPE')).toBe(true);
    });

    it('lists fluid objects from _V_OBJECT_DATA joined to the fluid launcher environment', () => {
        const sql = compact(netezzaMetadataProvider.buildObjectTypeQuery('JUST_DATA', 'FLUID'));

        expect(sql).toContain('INNER JOIN JUST_DATA.._V_FUNCTION F ON F.OBJID = O.OBJID');
        expect(sql).toContain(`F.ENV LIKE '${NETEZZA_FLUID_FUNCTION_ENV_PATTERN}'`);
        expect(sql).toContain('ORDER BY O.OBJNAME');
    });

    it('keeps fluids out of the plain FUNCTION group', () => {
        const sql = compact(netezzaMetadataProvider.buildObjectTypeQuery('JUST_DATA', 'FUNCTION'));

        expect(sql).toContain("O.OBJTYPE = 'FUNCTION'");
        expect(sql).toContain(`COALESCE(F.ENV, '') NOT LIKE '${NETEZZA_FLUID_FUNCTION_ENV_PATTERN}'`);
    });
});
