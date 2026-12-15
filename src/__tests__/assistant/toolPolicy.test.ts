import {
    DEFAULT_AI_TOOL_ACCESS,
    allowedToolIds,
    effectiveToolTier,
    normalizeAiToolAccess,
    surfaceAllowsConnectionWrites,
    type AiToolAccessConfig,
} from '../../core/assistant/toolPolicy';
import { getAssistantTool } from '../../core/assistant/toolCatalog';

const executeSql = getAssistantTool('execute_sql')!;
const dropObject = getAssistantTool('drop_object')!;
const compileProcedure = getAssistantTool('compile_procedure')!;

describe('assistant tool access policy', () => {
    it('disables every assistant tool by default', () => {
        expect(allowedToolIds('copilot', DEFAULT_AI_TOOL_ACCESS)).toEqual([]);
        expect(allowedToolIds('mcp', DEFAULT_AI_TOOL_ACCESS, 'Dev')).toEqual([]);
        expect(allowedToolIds('mcpExternal', DEFAULT_AI_TOOL_ACCESS, 'Dev')).toEqual([]);
    });

    it('read-only exposes only read tools', () => {
        const access = normalizeAiToolAccess({ copilot: 'read-only' });
        const ids = allowedToolIds('copilot', access);
        expect(ids).toContain('get_context');
        expect(ids).not.toContain('execute_sql');
        expect(ids).not.toContain('drop_object');
        expect(ids).not.toContain('compile_procedure');
    });

    it('read-write exposes write tools but not destructive tools', () => {
        const access = normalizeAiToolAccess({ copilot: 'read-write' });
        expect(effectiveToolTier(executeSql, 'copilot', access)).toBe('write');
        expect(effectiveToolTier(compileProcedure, 'copilot', access)).toBe('write');
        expect(effectiveToolTier(dropObject, 'copilot', access)).toBeUndefined();
    });

    it('full exposes destructive tools', () => {
        const access = normalizeAiToolAccess({ copilot: 'full' });
        expect(effectiveToolTier(dropObject, 'copilot', access)).toBe('destructive');
        expect(effectiveToolTier(executeSql, 'copilot', access)).toBe('destructive');
        expect(effectiveToolTier(compileProcedure, 'copilot', access)).toBe('destructive');
    });

    it('narrows execute_sql to reads without disabling the tool', () => {
        const access = normalizeAiToolAccess({
            copilot: { access: 'read-write', overrides: { execute_sql: 'read' } },
        });
        expect(effectiveToolTier(executeSql, 'copilot', access)).toBe('read');
    });

    it('disables tools that have no reduced mode when narrowed below their tier', () => {
        const access = normalizeAiToolAccess({
            copilot: {
                access: 'full',
                overrides: { compile_procedure: 'read', drop_object: 'write' },
            },
        });
        expect(effectiveToolTier(compileProcedure, 'copilot', access)).toBeUndefined();
        expect(effectiveToolTier(dropObject, 'copilot', access)).toBeUndefined();
    });

    it('requires an allowlisted connection for MCP writes', () => {
        const access = normalizeAiToolAccess({
            mcp: 'read-write',
            writableConnections: ['Dev'],
        });
        expect(effectiveToolTier(executeSql, 'mcp', access, 'Dev')).toBe('write');
        expect(effectiveToolTier(executeSql, 'mcp', access, 'Production')).toBeUndefined();
        expect(surfaceAllowsConnectionWrites(access, 'mcp', 'Dev')).toBe(true);
        expect(surfaceAllowsConnectionWrites(access, 'mcp', 'Production')).toBe(false);
    });

    it('does not expose MCP writes on a read-only profile even with an allowlisted connection', () => {
        const access = normalizeAiToolAccess({
            mcp: 'read-only',
            writableConnections: ['Dev'],
        });
        expect(allowedToolIds('mcp', access, 'Dev')).not.toContain('execute_sql');
        expect(surfaceAllowsConnectionWrites(access, 'mcp', 'Dev')).toBe(false);
    });

    describe('adversarial policy payloads', () => {
        it.each(['FULL', 'read-write ', 'admin', 'constructor', '__proto__'])(
            'falls back to off for invalid profile %p',
            profile => {
                const access = normalizeAiToolAccess({ copilot: profile });
                expect(access.copilot.access).toBe('off');
                expect(allowedToolIds('copilot', access)).toEqual([]);
            },
        );

        it('never lets an override widen the surface profile', () => {
            const access = normalizeAiToolAccess({
                copilot: {
                    access: 'read-only',
                    overrides: {
                        execute_sql: 'destructive',
                        drop_object: 'write',
                        get_context: 'destructive',
                    },
                },
            });
            expect(effectiveToolTier(executeSql, 'copilot', access)).toBeUndefined();
            expect(effectiveToolTier(dropObject, 'copilot', access)).toBeUndefined();
            expect(effectiveToolTier(compileProcedure, 'copilot', access)).toBeUndefined();
            // A read tool stays read; an override can never lift it to write.
            expect(effectiveToolTier(getAssistantTool('get_context')!, 'copilot', access)).toBe('read');
        });

        it('fails closed for a malformed override value on a known tool', () => {
            const access = normalizeAiToolAccess({
                copilot: {
                    access: 'read-write',
                    overrides: {
                        execute_sql: 'administrator' as never,
                        compile_procedure: 42 as never,
                        drop_object: 'destructive',
                    },
                },
            });
            expect(effectiveToolTier(executeSql, 'copilot', access)).toBeUndefined();
            expect(effectiveToolTier(compileProcedure, 'copilot', access)).toBeUndefined();
            expect(effectiveToolTier(dropObject, 'copilot', access)).toBeUndefined();
        });

        it('ignores unknown override keys and proto pollution attempts', () => {
            const access = normalizeAiToolAccess(JSON.parse(
                '{"copilot":{"access":"read-only","overrides":{"constructor":"full","__proto__":{"access":"full"},"made_up":"destructive"}},"writableConnections":["Dev"]}'
            ) as unknown);
            expect(access.copilot.access).toBe('read-only');
            expect(access.copilot.overrides).toEqual({});
            expect(({} as Record<string, unknown>).access).toBeUndefined();
            expect(allowedToolIds('copilot', access)).not.toContain('execute_sql');
        });

        it('matches writable connections case-insensitively with trimmed names and ignores junk', () => {
            const access = normalizeAiToolAccess({
                mcp: 'read-write',
                writableConnections: ['  Dev Warehouse  ', '', '   ', 42, null, 'Production'],
            });
            expect(access.writableConnections).toEqual(['  Dev Warehouse  ', 'Production']);
            expect(surfaceAllowsConnectionWrites(access, 'mcp', 'dev warehouse')).toBe(true);
            expect(surfaceAllowsConnectionWrites(access, 'mcp', ' DEV WAREHOUSE ')).toBe(true);
            expect(surfaceAllowsConnectionWrites(access, 'mcp', 'Other')).toBe(false);
            expect(effectiveToolTier(executeSql, 'mcp', access, 'Production')).toBe('write');
            expect(effectiveToolTier(executeSql, 'mcp', access, 'Staging')).toBeUndefined();
        });

        it('rejects non-record or inherited policy fields from manual configs', () => {
            const inheritedOverrides = Object.create({ execute_sql: 'destructive' }) as Record<string, never>;
            const manual: AiToolAccessConfig = {
                copilot: { access: 'read-write', overrides: inheritedOverrides },
                mcp: { access: 'off', overrides: {} },
                mcpExternal: { access: 'off', overrides: {} },
                writableConnections: 'Dev' as unknown as readonly string[],
            };
            expect(effectiveToolTier(executeSql, 'copilot', manual)).toBe('write');
            expect(effectiveToolTier(dropObject, 'copilot', manual)).toBeUndefined();
            expect(surfaceAllowsConnectionWrites(manual, 'mcp', 'Dev')).toBe(false);
            expect(normalizeAiToolAccess('read-write' as unknown).copilot.access).toBe('off');
        });
    });
});
