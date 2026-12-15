import { isAuthorizedHttpRequest } from '../../mcp/mcpHttpAuth';

describe('MCP HTTP bearer-token gate', () => {
    it('allows every request when no write token is configured', () => {
        expect(isAuthorizedHttpRequest({}, undefined)).toBe(true);
        expect(isAuthorizedHttpRequest({ authorization: 'Bearer anything' }, undefined)).toBe(true);
        expect(isAuthorizedHttpRequest({ authorization: '' }, '')).toBe(true);
    });

    it('requires the exact bearer token once writes are enabled', () => {
        const token = '2f0e6f0f-6c47-4e1a-9d5d-8d6f0c0b1a2e';

        expect(isAuthorizedHttpRequest({ authorization: `Bearer ${token}` }, token)).toBe(true);
        expect(isAuthorizedHttpRequest({ authorization: ['Bearer ' + token] }, token)).toBe(true);
        expect(isAuthorizedHttpRequest({}, token)).toBe(false);
        expect(isAuthorizedHttpRequest({ authorization: token }, token)).toBe(false);
        expect(isAuthorizedHttpRequest({ authorization: 'Bearer wrong' }, token)).toBe(false);
    });

    const badHeaders: Array<[string, (token: string) => unknown]> = [
        ['lowercase scheme', token => ({ authorization: `bearer ${token}` })],
        ['missing space', token => ({ authorization: `Bearer${token}` })],
        ['leading space', token => ({ authorization: `Bearer  ${token}` })],
        ['trailing newline', token => ({ authorization: `Bearer ${token}\n` })],
        ['prefix token', token => ({ authorization: `Bearer ${token.slice(0, -1)}` })],
        ['suffix token', token => ({ authorization: `Bearer ${token}x` })],
        ['duplicate headers', token => ({ authorization: [`Bearer ${token}`, `Bearer ${token}`] })],
        ['empty header array', () => ({ authorization: [] })],
        ['non-string header', () => ({ authorization: 42 })],
    ];
    it.each(badHeaders)('rejects malformed authorization header (%s)', (_label, header) => {
        const token = '2f0e6f0f-6c47-4e1a-9d5d-8d6f0c0b1a2e';
        expect(isAuthorizedHttpRequest(header(token) as never, token)).toBe(false);
    });
});
