import * as vscode from 'vscode';
import { SchemaRecentObjectsService } from '../services/schemaRecentObjects';

describe('SchemaRecentObjectsService', () => {
    const globalState = new Map<string, unknown>();

    const context = {
        globalState: {
            get: <T>(key: string, defaultValue: T) => (globalState.get(key) as T | undefined) ?? defaultValue,
            update: async (key: string, value: unknown) => {
                globalState.set(key, value);
            },
        },
    } as unknown as vscode.ExtensionContext;

    beforeEach(() => {
        globalState.clear();
    });

    it('stores and returns recent objects for a connection', () => {
        const service = new SchemaRecentObjectsService(context);
        service.add({
            connectionName: 'conn1',
            database: 'MYDB',
            schema: 'ADMIN',
            name: 'DIM_ACCOUNT',
            objType: 'TABLE',
        });

        const recents = service.getRecents('conn1');
        expect(recents).toHaveLength(1);
        expect(recents[0].name).toBe('DIM_ACCOUNT');
    });

    it('moves duplicate entries to the top', () => {
        const service = new SchemaRecentObjectsService(context);
        service.add({
            connectionName: 'conn1',
            database: 'MYDB',
            schema: 'ADMIN',
            name: 'FIRST',
            objType: 'TABLE',
        });
        service.add({
            connectionName: 'conn1',
            database: 'MYDB',
            schema: 'ADMIN',
            name: 'SECOND',
            objType: 'TABLE',
        });
        service.add({
            connectionName: 'conn1',
            database: 'MYDB',
            schema: 'ADMIN',
            name: 'FIRST',
            objType: 'TABLE',
        });

        const recents = service.getRecents('conn1');
        expect(recents.map((entry) => entry.name)).toEqual(['FIRST', 'SECOND']);
    });

    it('strips the internal Netezza exact-cache marker from the database on add', () => {
        const service = new SchemaRecentObjectsService(context);
        service.add({
            connectionName: 'conn1',
            database: '@NZEX@JUST_DATA',
            schema: 'ADMIN',
            name: 'DIMACCOUNT',
            objType: 'TABLE',
        });

        const [recent] = service.getRecents('conn1');
        expect(recent.database).toBe('JUST_DATA');
        expect(service.toSearchResultItem(recent).DATABASE).toBe('JUST_DATA');
    });

    it('cleans legacy stored entries carrying the @NZEX@ marker at read time', () => {
        globalState.set('netezza.schemaRecentObjects', [{
            connectionName: 'conn1',
            database: '@NZEX@JUST_DATA',
            schema: 'ADMIN',
            name: 'DIMACCOUNT_LONG',
            objType: 'TABLE',
            timestamp: 1,
        }]);
        const service = new SchemaRecentObjectsService(context);

        const [recent] = service.getRecents('conn1');
        expect(service.toSearchResultItem(recent).DATABASE).toBe('JUST_DATA');
    });
});
