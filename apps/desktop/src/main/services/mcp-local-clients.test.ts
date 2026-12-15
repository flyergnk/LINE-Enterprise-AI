import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addCodexManagedBlock, removeCodexManagedBlock, updateClaudeManagedEntry, writeClientConfig, McpLocalClients, type LocalClientKind } from './mcp-local-clients.js';
import { McpBridgeInstall } from './mcp-bridge-install.js';

const roots: string[] = [];
async function tempFile(name: string, contents?: string): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'linejs-mcp-client-'));
  roots.push(root);
  const file = path.join(root, name);
  if (contents !== undefined) await writeFile(file, contents, 'utf8');
  return file;
}
afterEach(async () => { vi.unstubAllGlobals(); await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

describe('Codex managed config', () => {
  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['populated', '# keep exactly\nmodel = "x"\n'],
  ])('connects with a %s config and preserves unrelated text', async (_label, initial) => {
    const file = await tempFile('config.toml', initial);
    const output = addCodexManagedBlock(initial ?? '', 38471);
    await writeClientConfig('codex', file, output);
    expect(await readFile(file, 'utf8')).toBe(output);
    expect(await readFile(`${file}.linejs-backup`, 'utf8').catch(() => '')).toBe(initial ?? '');
    expect(output).toContain('url = "http://127.0.0.1:38471/mcp"');
    expect(output).not.toMatch(/http_headers|Authorization|Bearer|token/i);
    if (initial) {
      expect(output.slice(0, initial.length)).toBe(initial);
      expect(output).toContain('# keep exactly\nmodel = "x"\n');
    }
  });

  it('replaces one managed block and refuses an unmanaged linejs table', () => {
    const first = addCodexManagedBlock('', 38471);
    const second = addCodexManagedBlock(first, 38472);
    expect(second.match(/\[mcp_servers\.linejs\]/g)).toHaveLength(1);
    expect(second).toContain('38472');
    expect(() => addCodexManagedBlock('[mcp_servers.linejs]\nurl = "user"\n', 38471))
      .toThrowError(expect.objectContaining({ code: 'LOCAL_MCP_CONFIG_CONFLICT' }));
    expect(removeCodexManagedBlock(first)).toBe('');
  });

  it.each([
    '[mcp_servers."linejs"]\nurl = "user"\n',
    '[mcp_servers]\nlinejs = { url = "user" }\n',
    '[mcp_servers.linejs.auth]\nkey = "user"\n',
  ])('rejects unmanaged Codex linejs forms', (contents) => {
    expect(() => addCodexManagedBlock(contents, 38471)).toThrowError(expect.objectContaining({ code: 'LOCAL_MCP_CONFIG_CONFLICT' }));
  });
});

describe('Claude Desktop config', () => {
  it('sets and removes only mcpServers.linejs and refuses invalid JSON', async () => {
    const file = await tempFile('claude_desktop_config.json', JSON.stringify({ other: true, mcpServers: { keep: { command: 'x' } } }));
    const result = await writeClientConfig('claude-desktop', file, updateClaudeManagedEntry(await readFile(file, 'utf8'), { command: 'node' }));
    expect(result).toBeUndefined();
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ other: true, mcpServers: { keep: { command: 'x' }, linejs: { command: 'node' } } });
    expect(() => updateClaudeManagedEntry('{ nope', { command: 'node' })).toThrowError(expect.objectContaining({ code: 'LOCAL_MCP_CONFIG_INVALID' }));
  });
});

it('types the supported local client kinds', () => {
  const kind: LocalClientKind = 'codex';
  expect(kind).toBe('codex');
});

describe('McpLocalClients lifecycle', () => {
  async function setup(client: LocalClientKind, initial: string) {
    const root = await mkdtemp(path.join(tmpdir(), 'linejs-mcp-lifecycle-'));
    roots.push(root);
    const claudeConfigPath = path.join(root, 'Claude', 'claude_desktop_config.json');
    const codexConfigPath = path.join(root, '.codex', 'config.toml');
    const file = client === 'codex' ? codexConfigPath : claudeConfigPath;
    await import('node:fs/promises').then(({ mkdir }) => Promise.all([mkdir(path.dirname(file), { recursive: true }), mkdir(path.dirname(client === 'codex' ? claudeConfigPath : codexConfigPath), { recursive: true })]));
    if (initial) await writeFile(file, initial, 'utf8');
    const probes: Array<{ endpoint: string; headers: Record<string, string> }> = [];
    vi.stubGlobal('fetch', vi.fn(async (endpoint: URL, init: RequestInit) => {
      probes.push({ endpoint: String(endpoint), headers: init.headers as Record<string, string> });
      return { ok: true, json: async () => ({ jsonrpc: '2.0', id: 'local-client-status', result: {} }) };
    }));
    const exe = path.join(root, 'bridge', 'runtime.exe');
    const script = path.join(root, 'bridge', 'mcp-stdio-bridge.js');
    await mkdir(path.dirname(exe), { recursive: true });
    await writeFile(exe, 'exe', 'utf8');
    await writeFile(script, 'script', 'utf8');
    const ensure = vi.fn(async () => ({ command: exe, bridgePath: script }));
    const removeOldRuntimes = vi.fn(async () => undefined);
    const service = new McpLocalClients({ claudeConfigPath, codexConfigPath, bridge: { ensure, removeOldRuntimes }, getPort: () => 38500 });
    return { service, file, probes, exe, script, ensure, removeOldRuntimes };
  }

  it('reconnects by replacing the single managed entry, with no token in the config', async () => {
    const { service, file } = await setup('codex', '');
    expect(await service.connect('codex')).toEqual({ client: 'codex', installed: true, connected: true });
    await service.connect('codex');
    const config = await readFile(file, 'utf8');
    expect(config.match(/\[mcp_servers\.linejs\]/g)).toHaveLength(1);
    expect(config).toContain('url = "http://127.0.0.1:38500/mcp"');
    expect(config).not.toMatch(/http_headers|Authorization|Bearer|la_mcp_/);
  });

  it('probes the endpoint without an Authorization header', async () => {
    const { service, probes } = await setup('codex', '');
    await service.connect('codex');
    expect(probes.length).toBeGreaterThan(0);
    for (const probe of probes) {
      expect(probe.endpoint).toBe('http://127.0.0.1:38500/mcp');
      expect(Object.keys(probe.headers).map((name) => name.toLowerCase())).not.toContain('authorization');
    }
  });

  it('reads an old Codex block with http_headers as connected and rewrites it without the token', async () => {
    const old = '# >>> LINEJS MCP (managed by LINE Agent Assistant; do not edit)\n[mcp_servers.linejs]\nurl = "http://127.0.0.1:38500/mcp"\nhttp_headers = { Authorization = "Bearer la_mcp_old" }\n# <<< LINEJS MCP\n';
    const { service, file } = await setup('codex', old);
    expect((await service.status()).find((item) => item.client === 'codex')).toEqual({ client: 'codex', installed: true, connected: true });
    await service.connect('codex');
    const config = await readFile(file, 'utf8');
    expect(config).toContain('url = "http://127.0.0.1:38500/mcp"');
    expect(config).not.toMatch(/http_headers|Authorization|la_mcp_old/);
  });

  it('reads an old Claude Desktop entry with LINEJS_MCP_TOKEN as connected and rewrites it without the token', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'linejs-mcp-old-'));
    roots.push(dir);
    const oldExe = path.join(dir, 'old.exe');
    const oldScript = path.join(dir, 'old.js');
    await writeFile(oldExe, 'x', 'utf8');
    await writeFile(oldScript, 'y', 'utf8');
    const old = JSON.stringify({ mcpServers: { linejs: { command: oldExe, args: [oldScript], env: { LINEJS_MCP_URL: 'http://127.0.0.1:38500/mcp', LINEJS_MCP_TOKEN: 'la_mcp_old' } } } });
    const { service, file } = await setup('claude-desktop', old);
    expect((await service.status()).find((item) => item.client === 'claude-desktop')).toEqual({ client: 'claude-desktop', installed: true, connected: true });
    await service.connect('claude-desktop');
    const config = JSON.parse(await readFile(file, 'utf8'));
    expect(config.mcpServers.linejs.env).toEqual({ ELECTRON_RUN_AS_NODE: '1', LINEJS_MCP_URL: 'http://127.0.0.1:38500/mcp' });
  });

  it('reports disconnected when the configured endpoint is not the active endpoint', async () => {
    const { service, file } = await setup('codex', '');
    await service.connect('codex');
    await writeFile(file, (await readFile(file, 'utf8')).replace('38500', '38501'));
    expect((await service.status()).find((item) => item.client === 'codex')).toMatchObject({ connected: false });
  });

  it('reports disconnected when the initialize probe fails', async () => {
    const { service } = await setup('claude-desktop', '{}');
    await service.connect('claude-desktop');
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })));
    expect((await service.status()).find((item) => item.client === 'claude-desktop')).toMatchObject({ connected: false });
  });

  it('serializes concurrent connects for the same client kind', async () => {
    const { service, file } = await setup('codex', '');
    await Promise.all([service.connect('codex'), service.connect('codex')]);
    expect((await readFile(file, 'utf8')).match(/\[mcp_servers\.linejs\]/g)).toHaveLength(1);
  });

  it('validates Codex conflicts and invalid Claude JSON without changing the config', async () => {
    const codex = await setup('codex', '[mcp_servers.linejs]\nurl = "user"\n');
    await expect(codex.service.connect('codex')).rejects.toMatchObject({ code: 'LOCAL_MCP_CONFIG_CONFLICT' });
    expect(await readFile(codex.file, 'utf8')).toBe('[mcp_servers.linejs]\nurl = "user"\n');
    const claude = await setup('claude-desktop', '{ broken');
    await expect(claude.service.connect('claude-desktop')).rejects.toMatchObject({ code: 'LOCAL_MCP_CONFIG_INVALID' });
    expect(await readFile(claude.file, 'utf8')).toBe('{ broken');
  });

  it('writes Claude Desktop stdio config with no token and disconnects only the managed entry', async () => {
    const { service, file, exe, script } = await setup('claude-desktop', '{"other":true,"mcpServers":{"keep":{"command":"keep"}}}');
    await service.connect('claude-desktop');
    const connected = JSON.parse(await readFile(file, 'utf8'));
    expect(connected.other).toBe(true);
    expect(connected.mcpServers.keep).toEqual({ command: 'keep' });
    expect(connected.mcpServers.linejs).toEqual({ command: exe, args: [script],
      env: { ELECTRON_RUN_AS_NODE: '1', LINEJS_MCP_URL: 'http://127.0.0.1:38500/mcp' } });
    await service.disconnect('claude-desktop');
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ other: true, mcpServers: { keep: { command: 'keep' } } });
  });

  it('connects Claude Desktop when its config file is missing', async () => {
    const { service, file } = await setup('claude-desktop', '');
    await service.connect('claude-desktop');
    expect(JSON.parse(await readFile(file, 'utf8')).mcpServers.linejs.env.LINEJS_MCP_URL).toBe('http://127.0.0.1:38500/mcp');
  });

  it('keeps the config when reconnect validation fails', async () => {
    const { service, file } = await setup('claude-desktop', '{}');
    await service.connect('claude-desktop');
    await writeFile(file, '{ broken', 'utf8');
    await expect(service.connect('claude-desktop')).rejects.toMatchObject({ code: 'LOCAL_MCP_CONFIG_INVALID' });
    expect(await readFile(file, 'utf8')).toBe('{ broken');
  });

  it('refuses to connect when the client config directory is absent', async () => {
    const { service, file } = await setup('codex', '');
    await import('node:fs/promises').then(({ rm }) => rm(path.dirname(file), { recursive: true, force: true }));
    await expect(service.connect('codex')).rejects.toThrow('not installed');
  });

  it('refreshClaudeDesktopEntry rewrites a managed entry with other paths and keeps the other keys', async () => {
    const old = JSON.stringify({ other: true, mcpServers: { keep: { command: 'keep' },
      linejs: { command: 'C:/old/app.exe', args: ['C:/old/dist/mcp-stdio-bridge.js'], env: { ELECTRON_RUN_AS_NODE: '1', LINEJS_MCP_URL: 'http://127.0.0.1:38500/mcp' } } } });
    const { service, file, exe, script, removeOldRuntimes } = await setup('claude-desktop', old);
    expect(await service.refreshClaudeDesktopEntry()).toBe(true);
    expect(removeOldRuntimes).toHaveBeenCalled();
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ other: true, mcpServers: { keep: { command: 'keep' },
      linejs: { command: exe, args: [script], env: { ELECTRON_RUN_AS_NODE: '1', LINEJS_MCP_URL: 'http://127.0.0.1:38500/mcp' } } } });
    expect(await service.refreshClaudeDesktopEntry()).toBe(false);
  });

  it.each([
    ['a missing file', ''],
    ['broken JSON', '{ broken'],
    ['a config with no linejs', '{"mcpServers":{"keep":{"command":"keep"}}}'],
    ['an unmanaged linejs entry', '{"mcpServers":{"linejs":{"command":"node","args":["server.js"]}}}'],
  ])('refreshClaudeDesktopEntry leaves %s unchanged and does not call ensure', async (_label, initial) => {
    const { service, file, ensure, removeOldRuntimes } = await setup('claude-desktop', initial);
    expect(await service.refreshClaudeDesktopEntry()).toBe(false);
    expect(await readFile(file, 'utf8').catch(() => '')).toBe(initial);
    expect(ensure).not.toHaveBeenCalled();
    expect(removeOldRuntimes).not.toHaveBeenCalled();
  });

  it('refreshClaudeDesktopEntry writes nothing when the entry is removed while ensure runs', async () => {
    const old = JSON.stringify({ mcpServers: { keep: { command: 'keep' },
      linejs: { command: 'C:/old/app.exe', args: ['C:/old/dist/mcp-stdio-bridge.js'], env: { LINEJS_MCP_URL: 'http://127.0.0.1:38500/mcp' } } } });
    const { service, file, ensure, exe, script, removeOldRuntimes } = await setup('claude-desktop', old);
    const removed = '{"mcpServers":{"keep":{"command":"keep"}}}';
    ensure.mockImplementation(async () => { await writeFile(file, removed, 'utf8'); return { command: exe, bridgePath: script }; });
    expect(await service.refreshClaudeDesktopEntry()).toBe(false);
    expect(await readFile(file, 'utf8')).toBe(removed);
    expect(removeOldRuntimes).not.toHaveBeenCalled();
  });

  it('reports disconnected when the command file of the Claude Desktop entry does not exist', async () => {
    const { service, file, script } = await setup('claude-desktop', '');
    await writeFile(file, JSON.stringify({ mcpServers: { linejs: { command: path.join(path.dirname(script), 'missing.exe'), args: [script],
      env: { LINEJS_MCP_URL: 'http://127.0.0.1:38500/mcp' } } } }), 'utf8');
    expect((await service.status()).find((item) => item.client === 'claude-desktop')).toMatchObject({ connected: false });
  });
});

describe('McpBridgeInstall', () => {
  it('copies the bridge layout, skips a second exe copy, replaces a changed script, removes old runtimes and cleans up a failed verify', async () => {
    const base = await mkdtemp(path.join(tmpdir(), 'linejs-mcp-install-'));
    roots.push(base);
    const sourceDir = path.join(base, 'src');
    await mkdir(sourceDir, { recursive: true });
    const sourceExecPath = path.join(sourceDir, 'app.exe');
    const sourceBridgePath = path.join(sourceDir, 'mcp-stdio-bridge.js');
    await writeFile(sourceExecPath, 'exe');
    await writeFile(sourceBridgePath, 'script-1');
    await writeFile(path.join(sourceDir, 'icudtl.dat'), 'icu');
    await writeFile(path.join(sourceDir, 'v8_context_snapshot.bin'), 'v8');
    const root = path.join(base, 'mcp-bridge');
    const oldRuntime = path.join(root, 'runtime-0.0.1');
    await mkdir(oldRuntime, { recursive: true });
    await writeFile(path.join(oldRuntime, 'linejs-mcp-bridge.exe'), 'old');
    const verifyRuntime = vi.fn(async () => undefined);
    const install = new McpBridgeInstall({ root, sourceExecPath, sourceBridgePath, runtimeVersion: '1.2.3', verifyRuntime });
    const launch = await install.ensure();
    const runtime = path.join(root, 'runtime-1.2.3');
    expect(launch).toEqual({ command: path.join(runtime, 'linejs-mcp-bridge.exe'), bridgePath: path.join(root, 'mcp-stdio-bridge.js') });
    expect(await readFile(launch.bridgePath, 'utf8')).toBe('script-1');
    expect(await readFile(path.join(runtime, 'icudtl.dat'), 'utf8')).toBe('icu');
    expect(await readFile(path.join(runtime, 'v8_context_snapshot.bin'), 'utf8')).toBe('v8');
    expect(await readFile(launch.command, 'utf8')).toBe('exe');
    expect(verifyRuntime).toHaveBeenCalledTimes(1);
    expect(await stat(oldRuntime).then(() => true, () => false)).toBe(true);
    await install.removeOldRuntimes();
    expect(await stat(oldRuntime).then(() => true, () => false)).toBe(false);
    await install.ensure();
    expect(verifyRuntime).toHaveBeenCalledTimes(1);
    await writeFile(sourceBridgePath, 'script-2');
    await install.ensure();
    expect(await readFile(launch.bridgePath, 'utf8')).toBe('script-2');

    const failing = new McpBridgeInstall({ root: path.join(base, 'fail'), sourceExecPath, sourceBridgePath, runtimeVersion: '9.9.9',
      verifyRuntime: async () => { throw Object.assign(new Error('bad'), { code: 'LOCAL_MCP_BRIDGE_RUNTIME_INVALID' }); } });
    await expect(failing.ensure()).rejects.toMatchObject({ code: 'LOCAL_MCP_BRIDGE_RUNTIME_INVALID' });
    expect(await readdir(path.join(base, 'fail', 'runtime-9.9.9')).then((names) => names.filter((name) => name.endsWith('.exe')))).toEqual([]);
  });
});
