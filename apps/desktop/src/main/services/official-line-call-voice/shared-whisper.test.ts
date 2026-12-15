// The shared whisper owner: lease orders (one process for all leases) and the one-time cleanup. Test doubles only; no process starts.
import { describe, expect, it, vi } from 'vitest';
import { SharedWhisper } from './shared-whisper.js';
import type { WhisperServer, WhisperStartOptions } from './whisper-server.js';

const OPTIONS: WhisperStartOptions = { exePath: 'whisper-server.exe', modelPath: 'model.bin', threads: 2 };

function makeServer() {
  return {
    start: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    transcribe: vi.fn(async () => 'text'),
  };
}

function makeShared() {
  const servers: ReturnType<typeof makeServer>[] = [];
  const createServer = vi.fn(() => { const server = makeServer(); servers.push(server); return server as unknown as WhisperServer; });
  const stopLeftovers = vi.fn(async () => undefined);
  return { shared: new SharedWhisper(createServer, stopLeftovers), servers, createServer, stopLeftovers };
}

describe('SharedWhisper leases', () => {
  it('starts one process for two leases and stops it only when the last lease stops', async () => {
    const { shared, servers, createServer } = makeShared();
    const first = shared.acquire();
    const second = shared.acquire();
    await first.start(OPTIONS);
    await second.start(OPTIONS);
    expect(createServer).toHaveBeenCalledTimes(1);
    await first.stop();
    expect(servers[0]!.stop).not.toHaveBeenCalled();
    await expect(second.transcribe(Buffer.alloc(2))).resolves.toBe('text');
    await second.stop();
    expect(servers[0]!.stop).toHaveBeenCalledTimes(1);
  });

  it('starts a new process for a lease that comes after the last lease stopped', async () => {
    const { shared, servers, createServer } = makeShared();
    const first = shared.acquire();
    await first.start(OPTIONS);
    await first.stop();
    const second = shared.acquire();
    await second.start(OPTIONS);
    expect(createServer).toHaveBeenCalledTimes(2);
    expect(servers[1]!.start).toHaveBeenCalledTimes(1);
    await second.stop();
  });

  it('counts a lease that stops two times one time', async () => {
    const { shared, servers } = makeShared();
    const first = shared.acquire();
    const second = shared.acquire();
    await first.start(OPTIONS);
    await first.stop();
    await first.stop();
    expect(servers[0]!.stop).not.toHaveBeenCalled();
    await second.stop();
    expect(servers[0]!.stop).toHaveBeenCalledTimes(1);
  });

  it('refuses to transcribe after the lease stopped or before any start with voice_stt_unavailable', async () => {
    const { shared } = makeShared();
    const lease = shared.acquire();
    await expect(lease.transcribe(Buffer.alloc(2))).rejects.toMatchObject({ code: 'voice_stt_unavailable' });
    await lease.start(OPTIONS);
    await lease.stop();
    await expect(lease.transcribe(Buffer.alloc(2))).rejects.toMatchObject({ code: 'voice_stt_unavailable' });
  });

  it('starts no process for a lease that stops during the cleanup', async () => {
    let releaseCleanup: () => void = () => undefined;
    const servers: ReturnType<typeof makeServer>[] = [];
    const shared = new SharedWhisper(
      () => { const server = makeServer(); servers.push(server); return server as unknown as WhisperServer; },
      () => new Promise<void>((resolve) => { releaseCleanup = resolve; }),
    );
    const lease = shared.acquire();
    const started = lease.start(OPTIONS);
    await lease.stop();
    releaseCleanup();
    await started;
    expect(servers).toHaveLength(0);
  });

  it('stops a server that no lease holds when the last lease stops during the start', async () => {
    let releaseStart: () => void = () => undefined;
    const server = makeServer();
    server.start.mockImplementation(() => new Promise<undefined>((resolve) => { releaseStart = () => resolve(undefined); }));
    const shared = new SharedWhisper(() => server as unknown as WhisperServer, async () => undefined);
    const lease = shared.acquire();
    const started = lease.start(OPTIONS);
    await vi.waitFor(() => { expect(server.start).toHaveBeenCalled(); });
    await lease.stop();
    expect(server.stop).toHaveBeenCalledTimes(1);
    releaseStart();
    await started;
    expect(server.stop.mock.calls.length).toBeLessThanOrEqual(2);
  });
});

describe('SharedWhisper cleanup', () => {
  it('ends the leftover processes one time for all leases', async () => {
    const { shared, stopLeftovers } = makeShared();
    const first = shared.acquire();
    const second = shared.acquire();
    await Promise.all([first.start(OPTIONS), second.start(OPTIONS)]);
    await first.stop();
    await second.stop();
    const third = shared.acquire();
    await third.start(OPTIONS);
    expect(stopLeftovers).toHaveBeenCalledTimes(1);
    expect(stopLeftovers).toHaveBeenCalledWith('whisper-server.exe');
    await third.stop();
  });

  it('runs the cleanup before the first start of the process', async () => {
    const order: string[] = [];
    const server = makeServer();
    server.start.mockImplementation(async () => { order.push('start'); });
    const shared = new SharedWhisper(() => server as unknown as WhisperServer, async () => { order.push('cleanup'); });
    const lease = shared.acquire();
    await lease.start(OPTIONS);
    expect(order).toEqual(['cleanup', 'start']);
    await lease.stop();
  });

  it('starts the process when the cleanup fails', async () => {
    const server = makeServer();
    const shared = new SharedWhisper(() => server as unknown as WhisperServer, async () => { throw new Error('denied'); });
    const lease = shared.acquire();
    await lease.start(OPTIONS);
    expect(server.start).toHaveBeenCalledTimes(1);
    await lease.stop();
  });
});
