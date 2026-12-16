// Environment check: finds the tools that the app needs, and starts a fixed install action for a missing tool.
// The renderer sends only an install id. This module maps the id to a fixed action. Command text and URLs never come from the renderer.

import { execFile, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { statSync } from 'node:fs';
import { access } from 'node:fs/promises';
import nodePath from 'node:path';
import { CHROME_EXTENSION_STORE_URL } from '@line-agent/contracts';
import { gitBashPath, isSupportedNodeVersion } from '@line-agent/agent-bridge';
import type { EnvironmentCheckResult, EnvironmentItemId, EnvironmentItemStatus } from '../../environment-check-protocol.js';
import { refreshProcessPath } from './fresh-path.js';
import { BUILT_IN_VIRTUAL_CABLE_PACK, prepareVirtualCableSetup, spawnVirtualCableSetup } from './virtual-cable-setup.js';
import { readToolsManifest } from './tools-manifest.js';
import type { ManifestFetch, ToolsManifest, VirtualCablePack } from './tools-manifest.js';

type Item = EnvironmentCheckResult['items'][number];
type Probe = { status: EnvironmentItemStatus; version?: string | null };

export const CHROME_DOWNLOAD_URL = 'https://www.google.com/chrome/';
export const LINE_DESKTOP_DOWNLOAD_URL = 'https://line.me/download';
export const NODEJS_DOWNLOAD_URL = 'https://nodejs.org/';
export const GIT_DOWNLOAD_URL = 'https://git-scm.com/download/win';
/** The install page of AGY (Antigravity CLI). The install action opens it; the app runs no AGY installer. */
export const AGY_INSTALL_URL = 'https://antigravity.google/docs/install';
/** The download page of VB-CABLE (virtual audio cable). The install action opens it when the package download or a check fails. */
export const VIRTUAL_CABLE_DOWNLOAD_URL = 'https://vb-audio.com/Cable/';
/** A playback device name of a virtual audio cable (VB-CABLE). */
export const VIRTUAL_CABLE_DEVICE_PATTERN = /CABLE Input|VB-Audio/i;

/** PowerShell snippet. It sets $env:Path from the registry (machine, then user). It only reads the registry. */
const FRESH_PATH_SCRIPT = "$m=(Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment' -Name Path).Path; "
  + "$u=(Get-ItemProperty 'HKCU:\\Environment' -Name Path -ErrorAction SilentlyContinue).Path; "
  + "$env:Path=[Environment]::ExpandEnvironmentVariables($m + ';' + $u)";

/** The fixed scripts. Each one prints one zh-TW line first. The text has no double quote, so the argument needs no escape. */
export const INSTALL_SCRIPTS = {
  nodejs: "Write-Host '正在安裝 Node.js LTS（winget），完成後請關閉此視窗。'; winget install --id OpenJS.NodeJS.LTS -e",
  git: "Write-Host '正在安裝 Git for Windows（winget），完成後請關閉此視窗。'; winget install --id Git.Git -e",
  claude: "Write-Host '正在安裝 Claude CLI，完成後請關閉此視窗。'; irm https://claude.ai/install.ps1 | iex",
  codex: `Write-Host '正在安裝 Codex CLI（npm.cmd install -g @openai/codex），完成後請關閉此視窗。'; ${FRESH_PATH_SCRIPT}; npm.cmd install -g @openai/codex`,
} as const;

/** The fixed winget script with the checked version. The version has only digits and dots (checked by the manifest reader). */
export function versionedInstallScript(id: 'nodejs' | 'git', version: string): string {
  return `${INSTALL_SCRIPTS[id]} --version ${version}`;
}

export interface EnvironmentCheckDeps {
  /** Reads the tools manifest at the time of an install click. Missing: the built-in values apply. */
  fetchManifest?: ManifestFetch;
  /** Receives a reason code when the manifest read or an item check fails. It shows no error. */
  onManifestDiagnostic?: (reason: string) => void;
  /** Environment for child processes. PATH is read at each call, after the fresh PATH was set. */
  env?: NodeJS.ProcessEnv;
  refreshPath?: () => Promise<unknown>;
  chrome(): Promise<Probe>;
  lineExtension(): Promise<Probe>;
  lineDesktop(): Promise<Probe>;
  /** Runs `<file> <args>` with the env of this service. Resolves the first output line, or null when the file is not found. Rejects for other errors. */
  runVersion?: (file: string, args: string[], env: NodeJS.ProcessEnv) => Promise<string | null>;
  providerStatus(provider: 'claude' | 'codex'): Promise<{ status: 'authenticated' | 'logged_out' | 'not_installed' | 'error' }>;
  /** Install state of AGY from the executable resolver. It starts no AGY process and does not read the AGY login. */
  agyInstall(): Promise<{ installed: boolean; version?: string | null }>;
  /** Names of the active playback devices (the list of the voice settings). null: the list could not be read. Missing: the item is `unknown`. */
  playbackDeviceNames?: () => Promise<string[] | null>;
  /** The route of the call voice service. Missing: the item counts for the attention mark. */
  voiceRoute?: () => Promise<'off' | 'openai' | 'local'>;
  openExternal(url: string): Promise<void>;
  /** Returns true when the path is an existing file. The default reads the file system. */
  isFile?: (path: string) => boolean;
  /** Starts a visible PowerShell window. The returned process ends when that window closes. */
  spawnVisible?: (script: string) => ChildProcess;
  /** Folder for the VB-CABLE package. Default: %LOCALAPPDATA%\LineAgentAssistant\voice\vbcable. */
  virtualCableRoot?: string;
  /** Downloads, checks, and extracts the VB-CABLE package. Returns the setup path, or null when a step fails. */
  prepareVirtualCable?: (root: string, pack: VirtualCablePack) => Promise<string | null>;
  /** Checks the setup hash again (same hash as the prepare step) and starts the setup in administrator mode. The returned process ends when the setup ends. null: the check failed. */
  spawnVirtualCableSetup?: (setupPath: string, setupSha256: string) => Promise<ChildProcess | null>;
  /** Called when a visible install window closes. */
  onChange(): void;
}

function runVersion(file: string, args: string[], env: NodeJS.ProcessEnv): Promise<string | null> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { env, windowsHide: true, timeout: 8000 }, (error, stdout) => {
      if (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') resolve(null);
        else reject(error);
        return;
      }
      resolve(stdout.trim().split(/\r?\n/)[0] ?? '');
    });
  });
}

/**
 * Arguments of the hidden parent PowerShell. The parent uses Start-Process to open a new visible console.
 * The inner script is passed as base64 UTF-16LE (-EncodedCommand), so the script text needs no quoting.
 * -Wait keeps the parent alive until the visible window closes.
 */
export function visiblePowerShellArguments(script: string): string[] {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const command = `Start-Process powershell.exe -ArgumentList '-NoProfile','-NoExit','-EncodedCommand','${encoded}' -Wait`;
  return ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', command];
}

/** A hidden powershell.exe that opens the visible install window. The 'exit' event of the returned process means the window closed. */
export function spawnVisiblePowerShell(script: string): ChildProcess {
  return spawn('powershell.exe', visiblePowerShellArguments(script), { stdio: 'ignore', windowsHide: true });
}

export class EnvironmentCheckService {
  private readonly running = new Map<EnvironmentItemId, ChildProcess>();
  /** Items whose package download and checks run now. */
  private readonly preparing = new Set<EnvironmentItemId>();
  constructor(private readonly deps: EnvironmentCheckDeps) {}

  async check(): Promise<EnvironmentCheckResult> {
    await (this.deps.refreshPath ?? refreshProcessPath)().catch(() => undefined);
    const guarded = async (probe: () => Promise<Probe>): Promise<Probe> => { try { return await probe(); } catch { return { status: 'unknown' }; } };
    const [chrome, lineExtension, lineDesktop, virtualCable, nodejs, git, claude, codex, agy, route] = await Promise.all([
      guarded(() => this.deps.chrome()), guarded(() => this.deps.lineExtension()), guarded(() => this.deps.lineDesktop()),
      guarded(() => this.virtualCableProbe()),
      guarded(() => this.nodeProbe()), guarded(() => this.gitProbe()), guarded(() => this.providerProbe('claude')), guarded(() => this.providerProbe('codex')),
      guarded(() => this.agyProbe()),
      this.readRoute(),
    ]);
    const item = (id: EnvironmentItemId, probe: Probe): Item => ({ id, status: probe.status, version: probe.version?.slice(0, 64) || null });
    // The virtual cable is needed only when the call voice service is on. An unreadable route counts as on.
    const inactiveItems: EnvironmentItemId[] = route === 'off' ? ['virtualCable'] : [];
    return { items: [item('chrome', chrome), item('lineExtension', lineExtension), item('lineDesktop', lineDesktop), item('virtualCable', virtualCable),
      item('nodejs', nodejs), item('git', git), item('claude', claude), item('codex', codex), item('agy', agy)], inactiveItems };
  }

  /** Starts the fixed action of the id. Returns false when an install window of the same id is still open. */
  async install(id: EnvironmentItemId): Promise<boolean> {
    if (id === 'chrome') { await this.deps.openExternal(CHROME_DOWNLOAD_URL); return true; }
    if (id === 'lineDesktop') { await this.deps.openExternal(LINE_DESKTOP_DOWNLOAD_URL); return true; }
    // The same fixed Web Store page that the openChromeExtensionStore action opens.
    if (id === 'lineExtension') { await this.deps.openExternal(CHROME_EXTENSION_STORE_URL); return true; }
    if (id === 'agy') { await this.deps.openExternal(AGY_INSTALL_URL); return true; }
    if (id === 'virtualCable') return this.installVirtualCable();
    if (this.running.has(id) || this.preparing.has(id)) return false;
    let script: string = INSTALL_SCRIPTS[id as keyof typeof INSTALL_SCRIPTS];
    if (id === 'nodejs' || id === 'git') {
      this.preparing.add(id);
      try {
        const plan = (await this.readManifest())[id];
        if (!await this.wingetAvailable()) {
          await this.deps.openExternal(plan?.downloadUrl ?? (id === 'nodejs' ? NODEJS_DOWNLOAD_URL : GIT_DOWNLOAD_URL));
          return true;
        }
        if (plan) script = versionedInstallScript(id, plan.version);
      } finally {
        this.preparing.delete(id);
      }
    }
    const child = (this.deps.spawnVisible ?? spawnVisiblePowerShell)(script);
    this.running.set(id, child);
    let done = false;
    const finish = () => { if (done) return; done = true; this.running.delete(id); this.deps.onChange(); };
    child.once('exit', finish);
    child.once('error', finish);
    return true;
  }

  /**
   * Downloads and checks the official VB-CABLE package, then starts its setup in administrator mode.
   * Returns false while a download or a setup of this item runs. A failed manifest pack is followed by one try of the built-in pack.
   * When all packs fail, the VB-CABLE web page opens.
   * A refused UAC prompt only ends the run.
   */
  private async installVirtualCable(): Promise<boolean> {
    const id: EnvironmentItemId = 'virtualCable';
    if (this.running.has(id) || this.preparing.has(id)) return false;
    this.preparing.add(id);
    let child: ChildProcess | null = null;
    try {
      const root = this.deps.virtualCableRoot ?? (process.env.LOCALAPPDATA ? nodePath.join(process.env.LOCALAPPDATA, 'LineAgentAssistant', 'voice', 'vbcable') : null);
      const manifestPack = (await this.readManifest()).vbcable;
      // A manifest pack that differs from the built-in pack is tried first. If it fails, the built-in pack is tried once.
      const packs = manifestPack && manifestPack.url + manifestPack.sha256 + manifestPack.setupSha256 + manifestPack.size
        !== BUILT_IN_VIRTUAL_CABLE_PACK.url + BUILT_IN_VIRTUAL_CABLE_PACK.sha256 + BUILT_IN_VIRTUAL_CABLE_PACK.setupSha256 + BUILT_IN_VIRTUAL_CABLE_PACK.size
        ? [manifestPack, BUILT_IN_VIRTUAL_CABLE_PACK] : [BUILT_IN_VIRTUAL_CABLE_PACK];
      for (const pack of packs) {
        const setup = root ? await (this.deps.prepareVirtualCable ?? prepareVirtualCableSetup)(root, pack).catch(() => null) : null;
        // The setup hash is checked again before the start, with the same hash as the prepare step. A mismatch (null) or a spawn error counts as a failed step.
        if (setup !== null) child = await (this.deps.spawnVirtualCableSetup ?? spawnVirtualCableSetup)(setup, pack.setupSha256).catch(() => null);
        if (child !== null) { this.running.set(id, child); break; }
        if (!root) break;
      }
    } finally {
      this.preparing.delete(id);
    }
    if (child === null) { await this.deps.openExternal(VIRTUAL_CABLE_DOWNLOAD_URL); return true; }
    let done = false;
    const finish = () => { if (done) return; done = true; this.running.delete(id); this.deps.onChange(); };
    child.once('exit', finish);
    child.once('error', finish);
    return true;
  }

  /** The checked manifest items. Never throws. Failures only go to the diagnostic callback. No fetch: an empty manifest. */
  private async readManifest(): Promise<ToolsManifest> {
    if (!this.deps.fetchManifest) return {};
    try {
      const { manifest, reasons } = await readToolsManifest(this.deps.fetchManifest);
      for (const reason of reasons) this.deps.onManifestDiagnostic?.(reason);
      return manifest;
    } catch { return {}; }
  }

  private get env(): NodeJS.ProcessEnv { return this.deps.env ?? process.env; }

  private async wingetAvailable(): Promise<boolean> {
    await (this.deps.refreshPath ?? refreshProcessPath)().catch(() => undefined);
    try { return (await (this.deps.runVersion ?? runVersion)('winget.exe', ['--version'], this.env)) !== null; } catch { return false; }
  }

  private async nodeProbe(): Promise<Probe> {
    const line = await (this.deps.runVersion ?? runVersion)('node.exe', ['--version'], this.env);
    if (line === null) return { status: 'missing' };
    if (!/^v\d+\.\d+\.\d+\s*$/.test(line)) return { status: 'unknown' };
    // The CLI resolver accepts Node.js major version 24 or higher. An older Node.js counts as missing.
    return { status: isSupportedNodeVersion(line) ? 'ok' : 'missing', version: line };
  }

  /** Git Bash is found by the same function and fixed paths as the Claude child. No PATH value is needed, so a recheck finds a new install. */
  private async gitProbe(): Promise<Probe> {
    const isFile = this.deps.isFile ?? ((candidate: string) => { try { return statSync(candidate).isFile(); } catch { return false; } });
    const bash = gitBashPath(this.env, isFile);
    if (!bash) return { status: 'missing' };
    // bash.exe is at <root>\bin. git.exe is at <root>\cmd. A failed version call does not change the status.
    const gitExe = nodePath.win32.join(nodePath.win32.dirname(nodePath.win32.dirname(bash)), 'cmd', 'git.exe');
    try {
      const line = await (this.deps.runVersion ?? runVersion)(gitExe, ['--version'], this.env);
      return { status: 'ok', version: line?.replace(/^git version\s+/i, '') || null };
    } catch { return { status: 'ok', version: null }; }
  }

  /** AGY is installed when the resolver finds `agy.exe`. The AGY login is only known in a run, so it is not part of this item. */
  private async agyProbe(): Promise<Probe> {
    const { installed, version } = await this.deps.agyInstall();
    return installed ? { status: 'ok', version: version && version !== 'unknown' ? version : null } : { status: 'missing' };
  }

  /** The voice route, or null when it is not known after 3 s or the read fails. The timer is cleared when the read ends. */
  private async readRoute(): Promise<'off' | 'openai' | 'local' | null> {
    if (!this.deps.voiceRoute) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 3000); });
    try { return await Promise.race([this.deps.voiceRoute().catch(() => null), limit]); }
    finally { if (timer) clearTimeout(timer); }
  }

  /** ok when an active playback device is a virtual audio cable. A failed device list gives `unknown`. */
  private async virtualCableProbe(): Promise<Probe> {
    if (!this.deps.playbackDeviceNames) return { status: 'unknown' };
    const names = await this.deps.playbackDeviceNames();
    if (names === null) return { status: 'unknown' };
    return { status: names.some((name) => VIRTUAL_CABLE_DEVICE_PATTERN.test(name)) ? 'ok' : 'missing' };
  }

  private async providerProbe(provider: 'claude' | 'codex'): Promise<Probe> {
    const { status } = await this.deps.providerStatus(provider);
    if (status === 'not_installed') return { status: 'missing' };
    return { status: status === 'error' ? 'unknown' : 'ok' };
  }
}

async function exists(file: string): Promise<boolean> {
  try { await access(file); return true; } catch { return false; }
}

/**
 * Desktop LINE for the external monitor. The native reader reads `%LOCALAPPDATA%\LINE\bin\current\LINE.exe`.
 * The repository has no TypeScript detection of the install, so this checks that same path and the launcher beside it. Read only.
 */
export async function probeDesktopLine(env: { LOCALAPPDATA?: string | undefined } = process.env): Promise<Probe> {
  if (!env.LOCALAPPDATA) return { status: 'unknown' };
  const root = nodePath.win32.join(env.LOCALAPPDATA, 'LINE', 'bin');
  const candidates = [nodePath.win32.join(root, 'current', 'LINE.exe'), nodePath.win32.join(root, 'LineLauncher.exe')];
  for (const candidate of candidates) if (await exists(candidate)) return { status: 'ok' };
  return { status: 'missing' };
}
