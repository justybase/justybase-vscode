import type { Edge, Node } from '@xyflow/react';

const METADATA_NAME = 'justybase-elk-uri';

function setElkUri(uri: string | undefined): void {
    document.head.querySelectorAll(`meta[name="${METADATA_NAME}"]`).forEach(meta => meta.remove());
    if (uri === undefined) return;
    const meta = document.createElement('meta');
    meta.name = METADATA_NAME;
    meta.content = uri;
    document.head.appendChild(meta);
}

function createEngine(
    layout: (graph: unknown) => Promise<unknown> = async graph => graph,
): { layout: jest.Mock } {
    return { layout: jest.fn(layout) };
}

async function loadLayoutModule(): Promise<typeof import('../diagram/elkLayout')> {
    jest.resetModules();
    return import('../diagram/elkLayout');
}

const NODES = [
    {
        id: 'source',
        position: { x: 10, y: 20 },
        data: { portOrder: ['target:in', 'source:out'] },
    },
    {
        id: 'target',
        position: { x: Number.NaN, y: 40 },
        data: { portOrder: ['target:in'] },
    },
] as unknown as Node[];

const EDGES = [
    {
        id: 'edge-1',
        source: 'source',
        target: 'target',
        sourceHandle: 'out',
        targetHandle: 'in',
    },
] as unknown as Edge[];

describe('lazy ELK diagram layout', () => {
    afterEach(() => {
        setElkUri(undefined);
        delete (globalThis as { ELK?: unknown }).ELK;
        jest.restoreAllMocks();
    });

    it('lays out nodes with an injected engine and keeps explicit port ids', async () => {
        const { layoutWithElk } = await loadLayoutModule();
        const engine = createEngine(async graph => {
            const elkGraph = graph as {
                children: Array<{ id: string; x?: number; y?: number }>;
                edges: Array<{ sources: string[]; targets: string[] }>;
            };
            return {
                ...elkGraph,
                children: elkGraph.children.map((child, index) => ({ ...child, x: 100 + index, y: 200 + index })),
            };
        });

        const result = await layoutWithElk(NODES, EDGES, {}, engine);

        expect(result.usedFallback).toBe(false);
        expect(result.positions.get('source')).toEqual({ x: 100, y: 200 });
        expect(result.positions.get('target')).toEqual({ x: 101, y: 201 });
        const graph = engine.layout.mock.calls[0][0] as {
            children: Array<{ id: string; ports?: Array<{ id: string }> }>;
            edges: Array<{ sources: string[]; targets: string[] }>;
        };
        expect(graph.children[0].ports?.map(port => port.id)).toEqual([
            'source:target:in',
            'source:source:out',
        ]);
        expect(graph.edges[0]).toMatchObject({
            sources: ['source:source:out'],
            targets: ['target:target:in'],
        });
    });

    it('returns caller positions when the ELK asset is not configured', async () => {
        const { layoutWithElk } = await loadLayoutModule();

        const result = await layoutWithElk(NODES, EDGES);

        expect(result.usedFallback).toBe(true);
        expect(result.error).toBeInstanceOf(Error);
        expect(result.positions.get('source')).toEqual({ x: 10, y: 20 });
        expect(result.positions.get('target')).toEqual({ x: 120, y: 120 });
    });

    it('loads the configured bundle once and reuses the ELK global', async () => {
        setElkUri('webview-uri:///test/dist/media/elk.bundled.js');
        const firstLayout = jest.fn(async graph => graph);
        const secondLayout = jest.fn(async graph => graph);
        (globalThis as { ELK?: unknown }).ELK = class {
            layout = firstLayout;
        };
        const { layoutWithElk } = await loadLayoutModule();

        await layoutWithElk(NODES, EDGES);
        (globalThis as { ELK?: unknown }).ELK = class {
            layout = secondLayout;
        };
        await layoutWithElk(NODES, EDGES);

        expect(firstLayout).toHaveBeenCalledTimes(2);
        expect(secondLayout).not.toHaveBeenCalled();
    });

    it('injects the shared asset with the document nonce when ELK is absent', async () => {
        setElkUri('webview-uri:///test/dist/media/elk.bundled.js');
        const nonceSource = document.createElement('script');
        nonceSource.nonce = 'test-nonce';
        document.head.appendChild(nonceSource);
        delete (globalThis as { ELK?: unknown }).ELK;

        const layout = jest.fn(async graph => graph);
        const appended = jest.spyOn(document.head, 'appendChild').mockImplementation(node => {
            if (node instanceof HTMLScriptElement) {
                (globalThis as { ELK?: unknown }).ELK = class {
                    layout = layout;
                };
                node.dispatchEvent(new Event('load'));
            }
            return node;
        });
        const { layoutWithElk } = await loadLayoutModule();

        const result = await layoutWithElk(NODES, EDGES);

        expect(result.usedFallback).toBe(false);
        expect(layout).toHaveBeenCalledTimes(1);
        const script = appended.mock.calls
            .map(([node]) => node)
            .find((node): node is HTMLScriptElement => node instanceof HTMLScriptElement);
        expect(script?.src).toBe('webview-uri:///test/dist/media/elk.bundled.js');
        expect(script?.nonce).toBe('test-nonce');
        nonceSource.remove();
    });

    it('falls back to saved positions when the engine rejects the graph', async () => {
        const { layoutWithElk } = await loadLayoutModule();
        const engine = createEngine(async () => {
            throw new Error('layout failed');
        });

        const result = await layoutWithElk(NODES, EDGES, {}, engine);

        expect(result.usedFallback).toBe(true);
        expect(result.error).toBeInstanceOf(Error);
        expect(result.positions.get('source')).toEqual({ x: 10, y: 20 });
    });

    it('skips ELK when there are no nodes', async () => {
        const { layoutWithElk } = await loadLayoutModule();
        const engine = createEngine();

        const result = await layoutWithElk([], [], {}, engine);

        expect(result).toEqual({ positions: new Map(), usedFallback: false });
        expect(engine.layout).not.toHaveBeenCalled();
    });
});
