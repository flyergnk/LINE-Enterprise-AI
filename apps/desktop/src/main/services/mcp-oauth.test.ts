import { isIP } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { McpOAuthService } from './mcp-oauth.js';

const { lookup } = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock('node:dns/promises', () => ({ lookup }));

// Use a public service entry point to exercise the shared endpoint and redirect policy without network I/O.
async function sendTo(endpoint: string, addresses: string[], redirect?: string) {
  lookup.mockReset().mockResolvedValue(addresses.map(address => ({ address, family: isIP(address) })));
  const fetch = vi.fn(async () => new Response(null, { status: 204 }));
  if (redirect) fetch.mockResolvedValueOnce(new Response(null, { status: 307, headers: { location: redirect } }));
  const service = new McpOAuthService({
    repository: { readOAuth: vi.fn(), changeOAuth: vi.fn() },
    openExternal: vi.fn(), notifyLoginRequired: vi.fn(), fetch,
  });
  const issuer = 'https://auth.example';
  await service.revoke({
    id: 'example', name: 'Example', url: 'https://mcp.example', oauth: {
      registration: { issuer, clientId: 'test', redirectUri: 'http://127.0.0.1/callback' },
      authorizationServer: { issuer, tokenEndpoint: issuer + '/token', revocationEndpoint: endpoint },
      tokens: { accessToken: 'fixture', refreshToken: 'fixture' },
    },
  });
  return fetch;
}

describe('MCP OAuth endpoint address policy', () => {
  it.each([
    ['IPv4', ['8.8.8.8']], ['IPv6', ['2606:4700:4700::1111']], ['dual-stack', ['1.1.1.1', '2001:4860:4860::8888']],
  ] as const)('accepts public %s DNS answers', async (_, addresses) => {
    expect(await sendTo('https://auth.example/revoke', [...addresses])).toHaveBeenCalledOnce();
    expect(lookup).toHaveBeenCalledWith('auth.example', { all: true });
  });

  it.each(['https://8.8.8.8/revoke', 'https://[2606:4700:4700::1111]/revoke'])('accepts a public literal %s', async endpoint => {
    expect(await sendTo(endpoint, [])).toHaveBeenCalledOnce();
    expect(lookup).not.toHaveBeenCalled();
  });

  it.each([
    '0.0.0.1', '10.1.2.3', '100.64.0.1', '127.0.0.2', '169.254.1.1', '172.16.1.1', '192.0.0.1',
    '192.168.0.1', '198.18.0.1', '224.0.0.1', '240.0.0.1', '::', '::1', '::ffff:8.8.8.8',
    '::ffff:192.168.1.1', '64:ff9b::808:808', 'fc00::1', 'fe80::1', 'ff02::1', 'invalid',
  ])('rejects each forbidden or invalid answer including mixed DNS for %s', async address => {
    expect(await sendTo('https://auth.example/revoke', [address])).not.toHaveBeenCalled();
    expect(await sendTo('https://auth.example/revoke', ['8.8.8.8', '2606:4700:4700::1111', address])).not.toHaveBeenCalled();
  });

  it('rejects empty DNS and a mapped IPv6 literal even on redirects', async () => {
    expect(await sendTo('https://auth.example/revoke', [])).not.toHaveBeenCalled();
    const mapped = 'https://[::ffff:8.8.8.8]/revoke';
    expect(await sendTo(mapped, [])).not.toHaveBeenCalled();
    expect(await sendTo('https://auth.example/revoke', ['8.8.8.8'], mapped)).toHaveBeenCalledOnce();
  });
});
