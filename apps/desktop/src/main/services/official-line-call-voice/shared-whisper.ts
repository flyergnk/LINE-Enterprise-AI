// One whisper-server for the whole app. The official LINE call voice service and the Agent account call voice service both use the local
// route, and each route used to start and stop its own `WhisperServer`; the leftover cleanup of one service then ended the process of the other.
// Now one owner holds the process. Each route takes a lease; the process starts at the first start of a lease and stops when the last lease stops.
// The cleanup of a leftover `whisper-server.exe` (after an app crash) runs one time for each app start, before the first start of the process.
import { stopLeftoverWhisper, WhisperError, WhisperServer, type WhisperServerDeps, type WhisperStartOptions } from './whisper-server.js';

/** The part of `WhisperServer` that a route uses. */
export type WhisperLease = Pick<WhisperServer, 'start' | 'transcribe' | 'transcribeDetailed' | 'stop' | 'backend'>;

export class SharedWhisper {
  private server: WhisperServer | null = null;
  private leases = 0;
  /** One cleanup for each program path (the CPU and the CUDA program have different paths). */
  private readonly cleanups = new Map<string, Promise<void>>();

  constructor(
    private readonly createServer: (deps: WhisperServerDeps) => WhisperServer = (deps) => new WhisperServer(deps),
    private readonly stopLeftovers: (exePath: string) => Promise<unknown> = stopLeftoverWhisper,
  ) {}

  /** Ends the leftover processes of `exePath` one time. A second call, from any service, gives the first result and ends nothing. */
  cleanupOnce(exePath: string): Promise<void> {
    let done = this.cleanups.get(exePath);
    if (!done) { done = Promise.resolve(this.stopLeftovers(exePath)).then(() => undefined, () => undefined); this.cleanups.set(exePath, done); }
    return done;
  }

  /** A lease for one route. `stop` of the last open lease stops the process. */
  acquire(): WhisperLease {
    this.leases += 1;
    let released = false;
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;
    return {
      get backend() { return self.server?.backend ?? 'cpu'; },
      start: async (options: WhisperStartOptions) => {
        if (released) return;
        await this.cleanupOnce(options.exePath);
        if (options.fallback) await this.cleanupOnce(options.fallback.exePath);
        // The lease can stop during the cleanup: then no process starts.
        if (released) return;
        // The server does its own cleanup never: the shared owner did it above.
        const server = (this.server ??= this.createServer({ stopLeftovers: async () => undefined }));
        try { await server.start(options); }
        finally {
          // The lease can stop during the start. `stop` of the last lease already stopped this server (and ended the start).
          // This is a second guard: a server that no lease holds is never left running.
          if (released && this.leases === 0 && this.server === server) { this.server = null; await server.stop().catch(() => undefined); }
        }
        if (released) return;
      },
      transcribe: (pcm, signal) => {
        if (released || !this.server) return Promise.reject(new WhisperError('voice_stt_unavailable'));
        return this.server.transcribe(pcm, signal);
      },
      transcribeDetailed: (pcm, signal) => {
        if (released || !this.server) return Promise.reject(new WhisperError('voice_stt_unavailable'));
        return this.server.transcribeDetailed(pcm, signal);
      },
      stop: async () => {
        if (released) return;
        released = true;
        this.leases -= 1;
        if (this.leases > 0) return;
        const server = this.server;
        this.server = null;
        await server?.stop();
      },
    };
  }
}

/** The one whisper owner of the app. */
export const appWhisper = new SharedWhisper();
