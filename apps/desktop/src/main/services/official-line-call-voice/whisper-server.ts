import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { dirname } from 'node:path';
import { WHISPER_BEAM_SIZE, WHISPER_LANGUAGE, WHISPER_PROMPT } from './voice-pins.js';

/** Error codes of the local speech recognition. `voice_stt_failed:<cause>` carries a short cause code. */
export type WhisperErrorCode = 'voice_stt_unavailable' | 'voice_stt_start_failed' | 'voice_stt_timeout' | `voice_stt_failed:${string}`;

export class WhisperError extends Error {
  constructor(readonly code: WhisperErrorCode) { super(code); this.name = 'WhisperError'; }
}

export type WhisperStartOptions = { exePath: string; modelPath: string; threads: number };

export type WhisperServerDeps = {
  /** Returns a free TCP port on 127.0.0.1. */
  pickPort?: () => Promise<number>;
  fetchImpl?: typeof fetch;
  startTimeoutMs?: number;
  requestTimeoutMs?: number;
  pollIntervalMs?: number;
  /** Ends the leftover processes of the installed program (default: `stopLeftoverWhisper`). */
  stopLeftovers?: (exePath: string) => Promise<unknown>;
};

const LIST_TIMEOUT_MS = 10_000;
const LIST_COMMAND = `Get-CimInstance Win32_Process -Filter "Name='whisper-server.exe'" | Select-Object ProcessId,ExecutablePath | ConvertTo-Json -Compress`;

function normalizeExePath(value: string): string {
  return value.replace(/[\\/]+/g, '\\').toLowerCase();
}

/** Parses the JSON of the process listing (PowerShell gives one object or an array). Pure function. */
export function parseWhisperProcessList(json: string): Array<{ pid: number; exePath: string }> {
  const text = json.trim();
  if (!text) return [];
  const parsed: unknown = JSON.parse(text);
  return (Array.isArray(parsed) ? parsed : [parsed]).flatMap((item) => {
    if (typeof item !== 'object' || item === null) return [];
    const record = item as Record<string, unknown>;
    const pid = record['ProcessId'];
    const exePath = record['ExecutablePath'];
    return typeof pid === 'number' && Number.isInteger(pid) && pid > 0 && typeof exePath === 'string' ? [{ pid, exePath }] : [];
  });
}

/**
 * Ends each running `whisper-server.exe` whose full executable path is exactly `exePath` (case-insensitive). Windows only.
 * No other process is touched. The listing uses `Get-CimInstance Win32_Process` through PowerShell, as the stale Chrome cleanup of the
 * download bridge does. Gives the number of ended processes. A failure of the listing throws.
 */
export async function stopLeftoverWhisper(exePath: string): Promise<number> {
  if (process.platform !== 'win32') return 0;
  const json = await new Promise<string>((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-Command', LIST_COMMAND], { timeout: LIST_TIMEOUT_MS, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout) => { if (error) reject(error); else resolve(String(stdout)); });
  });
  const wanted = normalizeExePath(exePath);
  const leftovers = parseWhisperProcessList(json).filter((item) => normalizeExePath(item.exePath) === wanted);
  for (const item of leftovers) { try { process.kill(item.pid); } catch { /* already gone */ } }
  return leftovers.length;
}

const DEFAULT_START_TIMEOUT_MS = 120_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
const DEFAULT_POLL_MS = 250;

/** Asks the OS for a free port on 127.0.0.1 and closes the socket again. */
export const pickFreePort = (): Promise<number> => new Promise<number>((resolve, reject) => {
  const server = createServer();
  server.once('error', reject);
  server.listen({ host: '127.0.0.1', port: 0, exclusive: true }, () => {
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    server.close(() => (port > 0 ? resolve(port) : reject(new Error('no_port'))));
  });
});

/** PCM16 mono 16000 Hz to a WAV file in memory (44-byte header). */
export function pcm16ToWav(pcm: Buffer, sampleRate = 16000): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/**
 * Runs whisper.cpp `whisper-server` as a child process (no shell) on 127.0.0.1.
 * Audio and text are never logged and never written to disk.
 */
export class WhisperServer {
  private child: ChildProcess | null = null;
  private port = 0;
  private ready = false;
  private starting: Promise<void> | null = null;
  /** Incremented by stop(); a start() that sees a change ends with voice_stt_unavailable. */
  private generation = 0;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly deps: WhisperServerDeps = {}) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
  }

  get isReady(): boolean { return this.ready; }

  async start(options: WhisperStartOptions): Promise<void> {
    if (this.ready) return;
    if (this.starting) return this.starting;
    this.starting = this.doStart(options).finally(() => { this.starting = null; });
    return this.starting;
  }

  private async doStart(options: WhisperStartOptions): Promise<void> {
    const token = this.generation;
    // An app crash can leave a `whisper-server.exe` of the installed path running (it holds the model). It ends before the new start.
    await (this.deps.stopLeftovers ?? stopLeftoverWhisper)(options.exePath).catch(() => undefined);
    let port: number;
    try { port = await (this.deps.pickPort ?? pickFreePort)(); } catch { throw new WhisperError('voice_stt_start_failed'); }
    const threads = Number.isInteger(options.threads) && options.threads > 0 ? options.threads : 4;
    // The prompt is sent in each request, not on the command line (non-ASCII text and the ANSI code page).
    const args = ['--host', '127.0.0.1', '--port', String(port), '-m', options.modelPath, '-l', WHISPER_LANGUAGE,
      '-bs', String(WHISPER_BEAM_SIZE), '-t', String(threads)];
    if (this.generation !== token) throw new WhisperError('voice_stt_unavailable');
    const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? 'C:\\Windows';
    let child: ChildProcess;
    try {
      child = spawn(options.exePath, args, { shell: false, windowsHide: true, cwd: dirname(options.exePath),
        env: { SystemRoot: systemRoot, PATH: `${dirname(options.exePath)};${systemRoot}\\System32` }, stdio: 'ignore' });
    } catch { throw new WhisperError('voice_stt_start_failed'); }
    let exited = false;
    child.once('error', () => { exited = true; });
    child.once('exit', () => { exited = true; if (this.child === child) { this.child = null; this.ready = false; } });
    this.child = child;
    this.port = port;

    const deadline = Date.now() + (this.deps.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS);
    const interval = this.deps.pollIntervalMs ?? DEFAULT_POLL_MS;
    for (;;) {
      if (this.generation !== token) throw new WhisperError('voice_stt_unavailable');
      if (exited) { if (this.child === child) this.child = null; throw new WhisperError('voice_stt_start_failed'); }
      if (Date.now() >= deadline) { await this.stop(); throw new WhisperError('voice_stt_start_failed'); }
      try {
        const response = await this.fetchImpl(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2_000) });
        const body = response.status === 200 ? await response.json() as { status?: unknown } : undefined;
        if (this.generation !== token) throw new WhisperError('voice_stt_unavailable');
        // A 200 from another program does not count: the child must still run and the body must match.
        if (body?.status === 'ok' && !exited && this.child === child && child.exitCode === null && child.signalCode === null) {
          this.ready = true;
          return;
        }
      } catch (error) {
        if (error instanceof WhisperError) throw error;
        /* not listening yet */
      }
      await new Promise<void>((resolve) => setTimeout(resolve, interval));
    }
  }

  /** Returns the recognised text (may be empty). `pcm` is PCM16 mono 16000 Hz. */
  async transcribe(pcm16At16k: Buffer, signal?: AbortSignal): Promise<string> {
    if (!this.ready || !this.child) throw new WhisperError('voice_stt_unavailable');
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(pcm16ToWav(pcm16At16k))], { type: 'audio/wav' }), 'utterance.wav');
    form.append('response_format', 'json');
    form.append('temperature', '0.0');
    form.append('prompt', WHISPER_PROMPT);
    const timeout = AbortSignal.timeout(this.deps.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response: Response;
    try {
      response = await this.fetchImpl(`http://127.0.0.1:${this.port}/inference`, { method: 'POST', body: form, signal: combined });
    } catch (error) {
      if (signal?.aborted) throw new WhisperError('voice_stt_failed:aborted');
      if (timeout.aborted) throw new WhisperError('voice_stt_timeout');
      if (!this.child) throw new WhisperError('voice_stt_unavailable');
      throw new WhisperError(`voice_stt_failed:${(error as { cause?: { code?: string } } | undefined)?.cause?.code ?? 'request'}`);
    }
    if (response.status !== 200) {
      await response.arrayBuffer().catch(() => undefined);
      throw new WhisperError(`voice_stt_failed:http_${response.status}`);
    }
    let body: unknown;
    try { body = await response.json(); } catch { throw new WhisperError('voice_stt_failed:bad_response'); }
    const record = body as { text?: unknown; error?: unknown };
    if (typeof record.error === 'string') throw new WhisperError('voice_stt_failed:server_error');
    if (typeof record.text !== 'string') throw new WhisperError('voice_stt_failed:bad_response');
    return record.text.trim();
  }

  /** Ends the child process. Safe to call more than once. */
  async stop(): Promise<void> {
    this.generation += 1;
    const child = this.child;
    this.child = null;
    this.ready = false;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 3_000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
      child.kill();
    });
  }
}
