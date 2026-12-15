import {
    McpHttpBodyTooLargeError,
    MCP_MAX_HTTP_BODY_BYTES,
    readMcpJsonBody,
    type McpHttpRequestBody,
} from '../../mcp/mcpHttpBody';

function request(method: string, chunks: Array<string | Buffer>): McpHttpRequestBody {
    return {
        method,
        async *[Symbol.asyncIterator]() {
            for (const chunk of chunks) {
                yield chunk;
            }
        },
    };
}

describe('MCP HTTP JSON body reader', () => {
    it('does not read a body for GET or DELETE', async () => {
        await expect(readMcpJsonBody(request('GET', ['{"jsonrpc":"2.0"}']))).resolves.toBeUndefined();
        await expect(readMcpJsonBody(request('DELETE', ['ignored']))).resolves.toBeUndefined();
    });

    it('parses chunked JSON bodies', async () => {
        const body = '{"jsonrpc":"2.0","id":1,"method":"tools/list"}';
        const mid = Math.floor(body.length / 2);
        await expect(readMcpJsonBody(request('POST', [Buffer.from(body.slice(0, mid)), body.slice(mid)])))
            .resolves.toEqual({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    });

    it('returns undefined for empty, whitespace-only-ish and malformed bodies', async () => {
        await expect(readMcpJsonBody(request('POST', []))).resolves.toBeUndefined();
        await expect(readMcpJsonBody(request('POST', ['']))).resolves.toBeUndefined();
        await expect(readMcpJsonBody(request('POST', ['{not-json']))).resolves.toBeUndefined();
    });

    it('accepts a body at the limit and rejects one byte over it', async () => {
        const body = Buffer.from('{"x":"12345678"}');
        expect(body.length).toBeLessThan(MCP_MAX_HTTP_BODY_BYTES);
        await expect(readMcpJsonBody(request('POST', [body]), body.length)).resolves.toEqual({ x: '12345678' });
        await expect(readMcpJsonBody(request('POST', [body]), body.length - 1))
            .rejects.toBeInstanceOf(McpHttpBodyTooLargeError);
    });

    it('rejects oversized chunks before parsing or concatenating the whole stream', async () => {
        const maxBytes = 16;
        const error = await readMcpJsonBody(request('POST', ['x'.repeat(10), 'y'.repeat(10)]), maxBytes)
            .catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(McpHttpBodyTooLargeError);
        expect((error as McpHttpBodyTooLargeError).code).toBe('MCP_HTTP_BODY_TOO_LARGE');
        expect((error as McpHttpBodyTooLargeError).maxBytes).toBe(maxBytes);
    });
});
