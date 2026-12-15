import { execFile } from 'node:child_process';
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const BRIDGE_SCRIPT_NAME = 'mcp-stdio-bridge.js';
export const BRIDGE_RUNTIME_EXE_NAME = 'linejs-mcp-bridge.exe';
/** Files next to the Electron executable that the copy needs in ELECTRON_RUN_AS_NODE mode. */
export const BRIDGE_RUNTIME_DATA_FILES = ['icudtl.dat', 'v8_context_snapshot.bin'] as const;

const RUNTIME_VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z.+-]*$/;
const RUNTIME_DIR_PREFIX = 'runtime-';

export interface BridgeLaunch { command: string; bridgePath: string }
export interface BridgeLaunchSource { ensure(): Promise<BridgeLaunch>; removeOldRuntimes(): Promise<void> }
export interface McpBridgeInstallOptions {
  /** <LOCALAPPDATA>\LineAgentAssistant\mcp-bridge */
  root: string;
  /** The executable of the running app. */
  sourceExecPath: string;
  /** The bridge script of the running app. */
  sourceBridgePath: string;
  /** process.versions.electron */
  runtimeVersion: string;
  /** Default: start the copy in ELECTRON_RUN_AS_NODE mode and expect exit code 0. */
  verifyRuntime?: (command: string) => Promise<void>;
}

function runtimeInvalid(message: string): Error {
  return Object.assign(new Error(message), { code: 'LOCAL_MCP_BRIDGE_RUNTIME_INVALID' });
}

function defaultVerifyRuntime(command: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(command, ['-e', 'process.exit(0)'],
      { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, timeout: 30_000 },
      (error) => { if (error) reject(runtimeInvalid('The MCP bridge runtime copy does not start.')); else resolve(); });
  });
}

async function isFile(target: string): Promise<boolean> {
  try { return (await stat(target)).isFile(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}

async function readOrNull(target: string): Promise<Buffer | null> {
  try { return await readFile(target); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}

export class McpBridgeInstall implements BridgeLaunchSource {
  private readonly runtimeDir: string;
  private readonly scriptTarget: string;
  private readonly exeTarget: string;
  private inFlight: Promise<BridgeLaunch> | null = null;

  constructor(private readonly options: McpBridgeInstallOptions) {
    if (!RUNTIME_VERSION_PATTERN.test(options.runtimeVersion)) throw runtimeInvalid('The MCP bridge runtime version is not valid.');
    this.runtimeDir = path.join(options.root, `${RUNTIME_DIR_PREFIX}${options.runtimeVersion}`);
    this.scriptTarget = path.join(options.root, BRIDGE_SCRIPT_NAME);
    this.exeTarget = path.join(this.runtimeDir, BRIDGE_RUNTIME_EXE_NAME);
  }

  launch(): BridgeLaunch { return { command: this.exeTarget, bridgePath: this.scriptTarget }; }

  ensure(): Promise<BridgeLaunch> {
    if (this.inFlight) return this.inFlight;
    const run = this.install().finally(() => { if (this.inFlight === run) this.inFlight = null; });
    this.inFlight = run;
    return run;
  }

  private async install(): Promise<BridgeLaunch> {
    await mkdir(this.options.root, { recursive: true });
    await mkdir(this.runtimeDir, { recursive: true });
    await this.copyScript();
    const sourceDir = path.dirname(this.options.sourceExecPath);
    for (const name of BRIDGE_RUNTIME_DATA_FILES) {
      const target = path.join(this.runtimeDir, name);
      if (await isFile(target)) continue;
      const temporary = `${target}.linejs-tmp`;
      await copyFile(path.join(sourceDir, name), temporary);
      await rename(temporary, target);
    }
    if (!await isFile(this.exeTarget)) {
      const temporary = path.join(this.runtimeDir, 'linejs-mcp-bridge.tmp.exe');
      try {
        await copyFile(this.options.sourceExecPath, temporary);
        await (this.options.verifyRuntime ?? defaultVerifyRuntime)(temporary);
        await rename(temporary, this.exeTarget);
      } catch (error) {
        await rm(temporary, { force: true }).catch(() => undefined);
        throw error;
      }
    }
    return this.launch();
  }

  private async copyScript(): Promise<void> {
    const source = await readFile(this.options.sourceBridgePath);
    const current = await readOrNull(this.scriptTarget);
    if (current && current.equals(source)) return;
    const temporary = `${this.scriptTarget}.linejs-tmp`;
    await writeFile(temporary, source);
    await rename(temporary, this.scriptTarget);
  }

  /** Removes the other runtime folders. Never rejects. Call it only after the config points to the current runtime. */
  async removeOldRuntimes(): Promise<void> {
    try {
      const entries = await readdir(this.options.root, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory() || !entry.name.startsWith(RUNTIME_DIR_PREFIX)) continue;
        const dir = path.join(this.options.root, entry.name);
        if (path.resolve(dir) === path.resolve(this.runtimeDir)) continue;
        try { await rm(path.join(dir, BRIDGE_RUNTIME_EXE_NAME), { force: true }); }
        catch { continue; } // A running bridge locks the exe: keep the whole folder.
        await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }
    } catch { /* Cleanup never fails the caller. */ }
  }
}
