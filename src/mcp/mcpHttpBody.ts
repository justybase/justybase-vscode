import type { IncomingMessage } from 'node:http';

/** Upper bound for one JSON-RPC request body on the loopback HTTP MCP transport. */
export const MCP_MAX_HTTP_BODY_BYTES = 8 * 1024 * 1024;

export class McpHttpBodyTooLargeError extends Error {
    public readonly code = 'MCP_HTTP_BODY_TOO_LARGE';

    public constructor(public readonly maxBytes: number) {
        super(`MCP HTTP request body exceeds the ${maxBytes} byte limit.`);
        this.name = 'McpHttpBodyTooLargeError';
    }
}

export type McpHttpRequestBody = Pick<IncomingMessage, 'method'> & AsyncIterable<unknown>;

/**
 * Read and parse a JSON-RPC POST body with a hard byte limit. GET and DELETE
 * requests carry no body and resolve to undefined. Malformed JSON resolves to
 * undefined so the transport can reject it as an invalid request.
 */
export async function readMcpJsonBody(
    req: McpHttpRequestBody,
    maxBytes: number = MCP_MAX_HTTP_BODY_BYTES,
): Promise<unknown> {
    if (req.method !== 'POST') {
        return undefined;
    }
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    for await (const chunk of req) {
        const buffer = Buffer.isBuffer(chunk)
            ? chunk
            : Buffer.from(typeof chunk === 'string' ? chunk : String(chunk));
        totalBytes += buffer.length;
        if (totalBytes > maxBytes) {
            throw new McpHttpBodyTooLargeError(maxBytes);
        }
        chunks.push(buffer);
    }
    if (totalBytes === 0) {
        return undefined;
    }
    const body = Buffer.concat(chunks, totalBytes).toString('utf8');
    if (body.length === 0) {
        return undefined;
    }
    try {
        return JSON.parse(body) as unknown;
    } catch {
        return undefined;
    }
}
