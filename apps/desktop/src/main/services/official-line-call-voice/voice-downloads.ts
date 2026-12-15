import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { request } from 'node:https';
import { basename, join } from 'node:path';
import {
  VOICE_ITEM_IDS, WHISPER_RELEASE_TAG, WHISPER_SERVER_EXE_NAME, isAllowedVoiceHost, pinOf,
  type VoiceItemId, type VoicePin,
} from './voice-pins.js';

/** `checking`: the file has the right size and its SHA-256 check runs in the background (`status()` never waits for it). */
export type VoiceItemStatus = 'absent' | 'present' | 'downloading' | 'checking' | `failed:${string}`;
export type VoiceItemState = { status: VoiceItemStatus; receivedBytes: number; totalBytes: number };

/** Codes kept in `failed:<code>`. */
export type VoiceDownloadCode =
  | 'voice_download_failed' | 'voice_download_cancelled' | 'voice_download_timeout' | 'voice_download_refused'
  | 'voice_download_hash_mismatch' | 'voice_extract_failed' | 'voice_download_busy';

export class VoiceDownloadError extends Error {
  constructor(readonly code: VoiceDownloadCode, readonly detail?: string) { super(code); this.name = 'VoiceDownloadError'; }
}

export type VoiceDownloadOptions = {
  idleTimeoutMs?: number;
  maxRedirects?: number;
  onProgress?: (item: VoiceItemId, state: VoiceItemState) => void;
  /** Test seam: HTTPS GET of one URL without redirect following. */
  get?: (url: string, signal: AbortSignal) => Promise<IncomingMessage>;
};

type MarkerFile = { p: string; size: number; sha256: string };
type Marker = { tag: string; sha256: string; exe: string; files: MarkerFile[] };

const INSTALLED_MARKER = '.installed.json';
const PROGRESS_INTERVAL_MS = 250;
const HASH_MISMATCH: `failed:${VoiceDownloadCode}` = 'failed:voice_download_hash_mismatch';

const httpsGet = (url: string, signal: AbortSignal): Promise<IncomingMessage> => new Promise((resolve, reject) => {
  const req = request(url, { method: 'GET', signal, headers: { 'user-agent': 'LineAgentAssistant' } }, resolve);
  req.once('error', reject);
  req.end();
});

/** The CPU program and the GPU (CUDA) program: items that are a zip with a server program, not a model file. */
const isProgramItem = (item: VoiceItemId): boolean => item === 'program' || item === 'program-cuda';

function isSafeEntryName(name: string): boolean {
  if (!name || name.includes('\0') || name.includes('\\')) return false;
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return false;
  return !name.split('/').some((part) => part === '..');
}

function execTar(tarExe: string, args: string[], env: Record<string, string>, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(tarExe, args, { env, windowsHide: true, timeout: 600_000, maxBuffer: 64 * 1024 * 1024, signal }, (error, stdout) => {
      if (error) reject(error); else resolve(String(stdout));
    });
  });
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

export class VoiceDownloads {
  private readonly states = new Map<VoiceItemId, VoiceItemState>();
  private readonly active = new Map<VoiceItemId, Promise<void>>();
  private readonly lastProgressAt = new Map<VoiceItemId, number>();
  /** Files whose SHA-256 passed in this app run, keyed by path, size and mtime. */
  private readonly verified = new Set<string>();
  /** Running hash jobs, keyed like `verified`. */
  private readonly hashing = new Map<string, Promise<string | null>>();
  /** Background checks that `status()` started. */
  private readonly checks = new Map<VoiceItemId, Promise<unknown>>();

  /** `root` is the voice folder, for example %LOCALAPPDATA%\LineAgentAssistant\voice. */
  constructor(private readonly root: string, private readonly options: VoiceDownloadOptions = {}) {}

  private get downloadsDir(): string { return join(this.root, 'downloads'); }
  private get modelsDir(): string { return join(this.root, 'models'); }
  private get whisperDir(): string { return join(this.root, 'whisper'); }
  /** The install folder of a program variant: the CPU build in `<tag>`, the CUDA build in `<tag>-cuda`. */
  private programDirOf(item: VoiceItemId): string { return join(this.whisperDir, item === 'program-cuda' ? `${WHISPER_RELEASE_TAG}-cuda` : WHISPER_RELEASE_TAG); }

  /** Removes the `.partial` files of an earlier run. The owner calls it one time, right after it creates the object (no job runs then). */
  async initialize(): Promise<void> {
    await this.cleanPartials();
  }

  /**
   * `selectedModel` is the local model of the settings. Only the program and that model get the background SHA-256 check.
   * Another model with the right size shows `present` (by size) and its hash is checked when it is used (`path`, `verify`).
   */
  async status(selectedModel?: string): Promise<Record<VoiceItemId, VoiceItemState>> {
    const result = {} as Record<VoiceItemId, VoiceItemState>;
    for (const item of VOICE_ITEM_IDS) result[item] = await this.statusOf(item, isProgramItem(item) || item === selectedModel);
    return result;
  }

  /** Never waits for a SHA-256 check: a file with the right size that is not verified yet is `checking`, and its check runs in the background. */
  private async statusOf(item: VoiceItemId, check: boolean): Promise<VoiceItemState> {
    const live = this.states.get(item);
    if (live && (live.status === 'downloading' || live.status.startsWith('failed:'))) return { ...live };
    const pin = pinOf(item);
    const presence = await this.presence(item);
    const after = this.states.get(item);
    if (presence === 'absent') {
      if (after?.status.startsWith('failed:')) return { ...after };
      return { status: 'absent', receivedBytes: 0, totalBytes: pin.size };
    }
    if (presence === 'verified') return { status: 'present', receivedBytes: pin.size, totalBytes: pin.size };
    if (!check) return { status: 'present', receivedBytes: pin.size, totalBytes: pin.size };
    if (!this.checks.has(item)) {
      // A failed check sets `failed:voice_download_hash_mismatch` (markMismatch); the next status call returns it.
      const job = this.path(item).catch(() => null).finally(() => { this.checks.delete(item); });
      this.checks.set(item, job);
    }
    return { status: 'checking', receivedBytes: 0, totalBytes: pin.size };
  }

  /** Size check only (no hashing): `absent`, `verified` (the SHA-256 passed in this run) or `unverified`. */
  private async presence(item: VoiceItemId): Promise<'absent' | 'verified' | 'unverified'> {
    if (!isProgramItem(item)) return this.filePresence(join(this.modelsDir, pinOf(item).fileName), pinOf(item).size);
    const marker = await this.readMarker(item);
    if (marker === null) return 'absent';
    let result: 'verified' | 'unverified' = 'verified';
    for (const file of marker.files) {
      const one = await this.filePresence(join(this.programDirOf(item), ...file.p.split('/')), file.size);
      if (one === 'absent') return 'absent';
      if (one === 'unverified') result = 'unverified';
    }
    return result;
  }

  private async filePresence(path: string, size: number): Promise<'absent' | 'verified' | 'unverified'> {
    let info;
    try { info = await stat(path); } catch { return 'absent'; }
    if (!info.isFile() || info.size !== size) return 'absent';
    return this.verified.has(`${path}|${info.size}|${info.mtimeMs}`) ? 'verified' : 'unverified';
  }

  /** Adds a file whose SHA-256 passed to the verified cache. */
  private async markVerified(path: string): Promise<void> {
    try {
      const info = await stat(path);
      this.verified.add(`${path}|${info.size}|${info.mtimeMs}`);
    } catch { /* the next check hashes the file */ }
  }

  /** The marker of the installed program folder, or null when it is missing or not valid. */
  private async readMarker(item: VoiceItemId): Promise<Marker | null> {
    let marker: Marker;
    try { marker = JSON.parse(await readFile(join(this.programDirOf(item), INSTALLED_MARKER), 'utf8')) as Marker; } catch { return null; }
    if (marker.sha256 !== pinOf(item).sha256 || typeof marker.exe !== 'string' || !isSafeEntryName(marker.exe)
      || !Array.isArray(marker.files) || !marker.files.some((file) => file.p === marker.exe)) return null;
    for (const file of marker.files) {
      if (typeof file.p !== 'string' || !isSafeEntryName(file.p) || typeof file.size !== 'number' || typeof file.sha256 !== 'string') return null;
    }
    return marker;
  }

  /**
   * Full path of the server program (for `program`) or the model file; null when absent or when a SHA-256 check fails
   * (the status then becomes failed:voice_download_hash_mismatch). A passed check is cached for the app run.
   */
  async path(item: VoiceItemId): Promise<string | null> {
    return isProgramItem(item) ? this.programPath(item) : this.modelPath(item);
  }

  /** Runs the SHA-256 check ahead of time. True when the item is present and valid. */
  async verify(item: VoiceItemId): Promise<boolean> {
    return (await this.path(item)) !== null;
  }

  /** null: file missing or size differs. false: SHA-256 differs. true: valid. */
  private async checkFile(path: string, size: number, sha256: string): Promise<boolean | null> {
    let info;
    try { info = await stat(path); } catch { return null; }
    if (!info.isFile() || info.size !== size) return null;
    const key = `${path}|${info.size}|${info.mtimeMs}`;
    if (this.verified.has(key)) return true;
    // One hash job for each file: a second check of the same file waits for the first.
    let job = this.hashing.get(key);
    if (!job) {
      job = hashFile(path).catch(() => null).finally(() => { this.hashing.delete(key); });
      this.hashing.set(key, job);
    }
    const digest = await job;
    if (digest === null) return null;
    if (digest !== sha256) return false;
    this.verified.add(key);
    return true;
  }

  private markMismatch(item: VoiceItemId): null {
    this.states.set(item, { status: HASH_MISMATCH, receivedBytes: 0, totalBytes: pinOf(item).size });
    return null;
  }

  private async modelPath(item: VoiceItemId): Promise<string | null> {
    const pin = pinOf(item);
    const file = join(this.modelsDir, pin.fileName);
    const result = await this.checkFile(file, pin.size, pin.sha256);
    if (result === null) return null;
    return result ? file : this.markMismatch(item);
  }

  private async programPath(item: VoiceItemId): Promise<string | null> {
    const marker = await this.readMarker(item);
    if (marker === null) return null;
    const directory = this.programDirOf(item);
    for (const file of marker.files) {
      const result = await this.checkFile(join(directory, ...file.p.split('/')), file.size, file.sha256);
      if (result === null) return null;
      if (!result) return this.markMismatch(item);
    }
    return join(directory, ...marker.exe.split('/'));
  }

  /** Starts nothing by itself. The caller decides when to download. Rejects with VoiceDownloadError. */
  download(item: VoiceItemId, signal: AbortSignal): Promise<void> {
    const running = this.active.get(item);
    if (running) return running;
    const pin = pinOf(item);
    this.setState(item, { status: 'downloading', receivedBytes: 0, totalBytes: pin.size }, true);
    const job = this.run(item, pin, signal).then(
      () => { this.states.delete(item); },
      (error: unknown) => {
        const code = error instanceof VoiceDownloadError ? error.code : 'voice_download_failed';
        this.setState(item, { status: `failed:${code}`, receivedBytes: 0, totalBytes: pin.size }, true);
        throw error instanceof VoiceDownloadError ? error : new VoiceDownloadError('voice_download_failed');
      },
    ).finally(() => { this.active.delete(item); });
    this.active.set(item, job);
    return job;
  }

  async remove(item: VoiceItemId): Promise<void> {
    if (this.active.has(item)) throw new VoiceDownloadError('voice_download_busy');
    const pin = pinOf(item);
    if (isProgramItem(item)) await rm(this.programDirOf(item), { recursive: true, force: true });
    else await rm(join(this.modelsDir, pin.fileName), { force: true });
    this.states.delete(item);
  }

  private setState(item: VoiceItemId, state: VoiceItemState, force: boolean): void {
    this.states.set(item, state);
    const now = Date.now();
    if (force || now - (this.lastProgressAt.get(item) ?? 0) >= PROGRESS_INTERVAL_MS) {
      this.lastProgressAt.set(item, now);
      this.options.onProgress?.(item, { ...state });
    }
  }

  /** Removes `.partial` files that an earlier run left. Only when no other job runs. Failures are ignored. */
  private async cleanPartials(): Promise<void> {
    let names: string[];
    try { names = await readdir(this.downloadsDir); } catch { return; }
    for (const name of names) {
      if (name.endsWith('.partial')) await rm(join(this.downloadsDir, name), { force: true }).catch(() => undefined);
    }
  }

  private async run(item: VoiceItemId, pin: VoicePin, signal: AbortSignal): Promise<void> {
    await mkdir(this.downloadsDir, { recursive: true });
    // At this point the job is in `active`: a size of 1 means that no other job runs, so no `.partial` file is in use.
    if (this.active.size <= 1) await this.cleanPartials();
    const partial = join(this.downloadsDir, `${pin.fileName}.${randomUUID()}.partial`);
    try {
      await this.fetchVerified(item, pin, partial, signal);
      if (isProgramItem(item)) await this.install(item, pin, partial, signal);
      else {
        await mkdir(this.modelsDir, { recursive: true });
        const target = join(this.modelsDir, pin.fileName);
        await rename(partial, target);
        // The streamed SHA-256 passed before the rename: the file needs no second check in this app run.
        await this.markVerified(target);
      }
    } finally {
      await rm(partial, { force: true }).catch(() => undefined);
    }
  }

  /** Follows redirects only to allowed HTTPS hosts. */
  private async open(url: string, signal: AbortSignal): Promise<IncomingMessage> {
    const get = this.options.get ?? httpsGet;
    let current = url;
    for (let hop = 0; hop <= (this.options.maxRedirects ?? 5); hop += 1) {
      let parsed: URL;
      try { parsed = new URL(current); } catch { throw new VoiceDownloadError('voice_download_refused'); }
      if (parsed.protocol !== 'https:' || !isAllowedVoiceHost(parsed.hostname)) throw new VoiceDownloadError('voice_download_refused');
      const response = await get(current, signal);
      const status = response.statusCode ?? 0;
      if (status >= 300 && status < 400 && response.headers.location) {
        response.resume();
        current = new URL(response.headers.location, current).toString();
        continue;
      }
      if (status !== 200) { response.destroy(); throw new VoiceDownloadError('voice_download_failed', `status ${status}`); }
      return response;
    }
    throw new VoiceDownloadError('voice_download_refused', 'too many redirects');
  }

  private async fetchVerified(item: VoiceItemId, pin: VoicePin, partial: string, signal: AbortSignal): Promise<void> {
    const idleMs = this.options.idleTimeoutMs ?? 60_000;
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    let idleHit = false;
    let response: IncomingMessage | undefined;
    let out: ReturnType<typeof createWriteStream> | undefined;
    let closed: Promise<void> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The idle timer also covers connect, redirects and a server that sends no headers.
    const arm = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { idleHit = true; controller.abort(); response?.destroy(); }, idleMs);
    };
    try {
      if (signal.aborted) throw new VoiceDownloadError('voice_download_cancelled');
      arm();
      response = await this.open(pin.url, controller.signal);
      controller.signal.addEventListener('abort', () => response?.destroy(), { once: true });
      const hash = createHash('sha256');
      let received = 0;
      const stream = createWriteStream(partial, { flags: 'wx' });
      out = stream;
      let writeError: Error | undefined;
      let failWaiters: (() => void) | undefined;
      closed = new Promise<void>((resolve) => { stream.once('close', resolve); });
      stream.on('error', (error) => { writeError = error; failWaiters?.(); });
      const finished = new Promise<void>((resolve) => { stream.once('finish', resolve); });
      arm();
      for await (const chunk of response as AsyncIterable<Buffer>) {
        arm();
        if (writeError) throw writeError;
        received += chunk.byteLength;
        if (received > pin.size) throw new VoiceDownloadError('voice_download_hash_mismatch', 'oversize');
        hash.update(chunk);
        if (!stream.write(chunk)) {
          await new Promise<void>((resolve) => { failWaiters = resolve; stream.once('drain', resolve); });
          failWaiters = undefined;
          if (writeError) throw writeError;
        }
        this.setState(item, { status: 'downloading', receivedBytes: received, totalBytes: pin.size }, false);
      }
      if (controller.signal.aborted) throw new Error('aborted');
      if (timer) clearTimeout(timer);
      stream.end();
      await Promise.race([finished, closed]);
      if (writeError) throw writeError;
      await closed;
      if (received !== pin.size || hash.digest('hex') !== pin.sha256) throw new VoiceDownloadError('voice_download_hash_mismatch');
    } catch (error) {
      response?.destroy();
      if (out) { out.destroy(); await closed; }
      await rm(partial, { force: true }).catch(() => undefined);
      if (error instanceof VoiceDownloadError) throw error;
      if (signal.aborted) throw new VoiceDownloadError('voice_download_cancelled');
      if (idleHit) throw new VoiceDownloadError('voice_download_timeout');
      throw new VoiceDownloadError('voice_download_failed', (error as NodeJS.ErrnoException | undefined)?.code);
    } finally {
      if (timer) clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
  }

  /** Extracts the verified zip with tar.exe into a versioned folder and checks the server program. */
  private async install(item: VoiceItemId, pin: VoicePin, zipPartial: string, signal: AbortSignal): Promise<void> {
    const programDir = this.programDirOf(item);
    const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? 'C:\\Windows';
    const tarExe = join(systemRoot, 'System32', 'tar.exe');
    const env = { SystemRoot: systemRoot, PATH: join(systemRoot, 'System32') };
    const zip = join(this.downloadsDir, pin.fileName);
    await rename(zipPartial, zip);
    const staging = `${programDir}.extract-${randomUUID()}`;
    let oldDir: string | undefined;
    try {
      await mkdir(this.whisperDir, { recursive: true });
      await this.removeOldFolders(basename(programDir));
      const names = (await execTar(tarExe, ['-tf', zip], env, signal)).split(/\r?\n/).filter((line) => line.length > 0);
      if (names.some((name) => !isSafeEntryName(name))) throw new VoiceDownloadError('voice_extract_failed', 'unsafe entry name');
      await mkdir(staging, { recursive: true });
      await execTar(tarExe, ['-xf', zip, '-C', staging], env, signal);
      await assertNoLinks(staging);
      const exeRelative = await findExecutable(staging, '', 0);
      if (exeRelative === null) throw new VoiceDownloadError('voice_extract_failed', 'server program missing');
      const files: MarkerFile[] = [];
      await listFiles(staging, '', files);
      const marker: Marker = { tag: WHISPER_RELEASE_TAG, sha256: pin.sha256, exe: exeRelative, files };
      await writeFile(join(staging, INSTALLED_MARKER), JSON.stringify(marker));
      // Move the old folder away first (a running program may hold files in it), then put the new one in place.
      if (await pathExists(programDir)) {
        oldDir = `${programDir}.old-${randomUUID()}`;
        await rename(programDir, oldDir);
      }
      try { await rename(staging, programDir); }
      catch (error) {
        if (oldDir) await rename(oldDir, programDir).catch(() => undefined);
        oldDir = undefined;
        throw error;
      }
      if (oldDir) await rm(oldDir, { recursive: true, force: true }).catch(() => undefined);
      // The marker holds the SHA-256 that this code computed from the extracted files, and the zip passed its streamed SHA-256.
      for (const file of files) await this.markVerified(join(programDir, ...file.p.split('/')));
    } catch (error) {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
      if (error instanceof VoiceDownloadError) throw error;
      if (signal.aborted) throw new VoiceDownloadError('voice_download_cancelled');
      throw new VoiceDownloadError('voice_extract_failed', (error as NodeJS.ErrnoException | undefined)?.code);
    } finally {
      await rm(zip, { force: true }).catch(() => undefined);
    }
  }

  /** Removes folders left by an earlier install whose old folder could not be deleted. Failures are ignored. */
  private async removeOldFolders(folderName: string): Promise<void> {
    let names: string[];
    try { names = await readdir(this.whisperDir); } catch { return; }
    for (const name of names) {
      // Only the leftovers of this program variant (`<folder>.old-…`, `<folder>.extract-…`): the other variant may install at the same time.
      if (name.startsWith(`${folderName}.`) && (name.includes('.old-') || name.includes('.extract-'))) await rm(join(this.whisperDir, name), { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

async function pathExists(path: string): Promise<boolean> {
  try { await stat(path); return true; } catch { return false; }
}

async function assertNoLinks(directory: string): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    const info = await lstat(path);
    if (info.isSymbolicLink()) throw new VoiceDownloadError('voice_extract_failed', 'reparse point');
    if (info.isDirectory()) await assertNoLinks(path);
  }
}

/** Size and SHA-256 of every extracted file (relative paths with `/`). */
async function listFiles(directory: string, prefix: string, out: MarkerFile[]): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await listFiles(path, `${prefix}${entry.name}/`, out);
    else if (entry.isFile()) out.push({ p: `${prefix}${entry.name}`, size: (await stat(path)).size, sha256: await hashFile(path) });
  }
}

/** Relative path (with `/`) of the server program, searched to depth 3. */
async function findExecutable(directory: string, prefix: string, depth: number): Promise<string | null> {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isFile() && entry.name.toLowerCase() === WHISPER_SERVER_EXE_NAME) return `${prefix}${entry.name}`;
  }
  if (depth >= 3) return null;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = await findExecutable(join(directory, entry.name), `${prefix}${entry.name}/`, depth + 1);
    if (found) return found;
  }
  return null;
}
