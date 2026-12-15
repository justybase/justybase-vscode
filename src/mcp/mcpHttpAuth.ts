import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * Bearer-token gate for the HTTP MCP transport.
 *
 * Read-only HTTP stays tokenless for local clients. As soon as the policy
 * exposes a write tool, the extension generates a per-run token and every
 * request must present it.
 */

export interface HttpAuthorizationHeaders {
    readonly authorization?: string | readonly string[] | undefined;
}

function digest(value: string): Buffer {
    return createHash('sha256').update(value, 'utf8').digest();
}

export function isAuthorizedHttpRequest(
    headers: HttpAuthorizationHeaders,
    token: string | undefined,
): boolean {
    if (!token) {
        return true;
    }
    const raw = headers?.authorization;
    const value = Array.isArray(raw)
        ? raw.length === 1 ? raw[0] : undefined
        : raw;
    if (typeof value !== 'string') {
        return false;
    }
    // Constant-time comparison over fixed-length digests (token lengths differ
    // from the header value, so compare hashes instead of raw buffers).
    return timingSafeEqual(digest(value), digest(`Bearer ${token}`));
}
