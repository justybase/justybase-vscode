import {
    ANALYTICAL_STATES_KEY,
    analyticalSchemaKey,
    loadAnalyticalState,
    sanitizeAnalyticalState,
    saveAnalyticalState,
} from '../../../media/resultPanel/analytical/analyticalPersistence.js';
import { createDefaultAnalyticalState, type AnalyticalPersistedState } from '../../../media/resultPanel/analytical/types.js';

const columns = [{ name: 'CATEGORY' }, { name: 'AMOUNT' }, { name: 'DAY' }];
const schemaKey = analyticalSchemaKey(columns);

function savedState(overrides: Partial<AnalyticalPersistedState> = {}): AnalyticalPersistedState {
    return {
        ...createDefaultAnalyticalState(),
        schemaKey,
        groupColumns: [{ index: 0, name: 'CATEGORY' }],
        sensitivity: 'high',
        minGroupRows: 12,
        sort: { key: 'score', desc: false },
        detection: { mode: 'reference', referenceGroupKey: '["A"]' },
        disabledRules: ['MEAN_SHIFT'],
        excludedColumns: [{ index: 2, name: 'DAY' }],
        anomaliesOnly: true,
        selectedGroupKey: '["A"]',
        ...overrides,
    };
}

function holderOf(hostState: Record<string, unknown>): Record<string, AnalyticalPersistedState> {
    return hostState[ANALYTICAL_STATES_KEY] as Record<string, AnalyticalPersistedState>;
}

describe('analytical persistence', () => {
    it('round-trips validated options per result', () => {
        const state = savedState();
        const store = saveAnalyticalState({}, 'file:///query.sql#0', state);
        expect(loadAnalyticalState(store, 'file:///query.sql#0', columns, schemaKey)).toEqual(state);
    });

    it('stores entries in the _analyticalStates holder', () => {
        const store = saveAnalyticalState({}, 'key', savedState());
        expect(Object.keys(store)).toEqual([ANALYTICAL_STATES_KEY]);
        expect(holderOf(store).key).toMatchObject({ version: 2, schemaKey });
    });

    it('reads a legacy flat entry and moves it into the holder on the next save', () => {
        const legacyHost = {
            key: savedState(),
            _sharedGridViewState: { scrollTop: 10 },
        };

        const loaded = loadAnalyticalState(legacyHost, 'key', columns, schemaKey);
        expect(loaded).toMatchObject({ schemaKey, sensitivity: 'high' });

        const store = saveAnalyticalState(legacyHost, 'key', loaded);
        expect(store.key).toBeUndefined();
        expect(holderOf(store).key).toMatchObject({ version: 2, schemaKey, sensitivity: 'high' });
        expect(store._sharedGridViewState).toEqual({ scrollTop: 10 });
    });

    it('drops options when the result schema changes', () => {
        const store = saveAnalyticalState({}, 'key', savedState());
        const changed = analyticalSchemaKey([{ name: 'CATEGORY' }, { name: 'AMOUNT' }]);
        expect(sanitizeAnalyticalState(holderOf(store).key, columns, changed)).toMatchObject({
            schemaKey: changed,
            groupColumns: [],
            excludedColumns: [],
            sensitivity: 'normal',
            detection: { mode: 'default' },
        });
    });

    it('migrates a version 1 entry to version 2 defaults', () => {
        const migrated = sanitizeAnalyticalState({
            version: 1,
            schemaKey,
            groupColumns: [{ index: 0, name: 'CATEGORY' }],
            sensitivity: 'high',
            minGroupRows: 7,
            sort: { key: 'score', desc: false },
            anomaliesOnly: true,
            selectedGroupKey: '["A"]',
        }, columns, schemaKey);

        expect(migrated).toMatchObject({
            version: 2,
            schemaKey,
            groupColumns: [{ index: 0, name: 'CATEGORY' }],
            sensitivity: 'high',
            minGroupRows: 7,
            sort: { key: 'score', desc: false },
            anomaliesOnly: true,
            selectedGroupKey: '["A"]',
            detection: { mode: 'default' },
            disabledRules: [],
            excludedColumns: [],
        });
    });

    it('removes stale columns, invalid rules and out-of-range values', () => {
        const state = sanitizeAnalyticalState({
            version: 2,
            schemaKey,
            groupColumns: [{ index: 0, name: 'CATEGORY' }, { index: 0, name: 'CATEGORY' }, { index: 9, name: 'GHOST' }],
            excludedColumns: [{ index: 2, name: 'DAY' }, { index: 0, name: 'CATEGORY' }, { index: 7, name: 'GHOST' }],
            sensitivity: 'extreme',
            minGroupRows: 0,
            sort: { key: 'bogus', desc: 'yes' },
            detection: { mode: 'bogus', referenceGroupKey: '["A"]' },
            disabledRules: ['MEAN_SHIFT', 'NOT_A_RULE'],
            anomaliesOnly: 'yes',
        }, columns, schemaKey);

        expect(state).toMatchObject({
            groupColumns: [{ index: 0, name: 'CATEGORY' }],
            excludedColumns: [{ index: 2, name: 'DAY' }],
            sensitivity: 'normal',
            minGroupRows: 1,
            sort: { key: 'size', desc: true },
            detection: { mode: 'default' },
            disabledRules: ['MEAN_SHIFT'],
            anomaliesOnly: false,
        });
    });

    it('returns defaults for a missing entry and keeps the active entry when pruning', () => {
        expect(loadAnalyticalState(undefined, 'missing', columns, schemaKey)).toMatchObject({
            version: 2,
            schemaKey,
            groupColumns: [],
        });

        let store: Record<string, unknown> = {};
        for (let index = 0; index < 60; index += 1) {
            store = saveAnalyticalState(store, `key-${index}`, savedState(), 50);
        }
        store = saveAnalyticalState(store, 'active', savedState(), 50);
        const holder = holderOf(store);
        expect(Object.keys(holder)).toHaveLength(50);
        expect(holder.active).toBeDefined();
        expect(holder['key-10']).toBeUndefined();
    });

    it('leaves grid and Explore state untouched while pruning analytical entries', () => {
        const gridState = { scrollTop: 120, hiddenColumns: [2] };
        const exploreState = { 'file:///query.sql#0': { version: 2, filters: { dimensions: [] } } };
        let store: Record<string, unknown> = {
            _sharedGridViewState: gridState,
            _exploreStates: exploreState,
            unrelated: { keep: true },
        };

        for (let index = 0; index < 60; index += 1) {
            store = saveAnalyticalState(store, `key-${index}`, savedState(), 50);
        }

        expect(Object.keys(holderOf(store))).toHaveLength(50);
        expect(store._sharedGridViewState).toBe(gridState);
        expect(store._exploreStates).toBe(exploreState);
        expect(store.unrelated).toEqual({ keep: true });
    });
});
