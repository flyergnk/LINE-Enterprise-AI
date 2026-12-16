// VB-CABLE setup package: download, check, extract, and start of the official setup.
// The package values (URL, size, hashes) are built in, or come from the checked tools manifest. The signer subject is fixed in code.
// The renderer sends no URL, path, or command.

import { execFile, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { VirtualCablePack } from './tools-manifest.js';

export const VBCABLE_PACK_URL = 'https://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack46.zip';
export const VBCABLE_PACK_SIZE = 1324680;
export const VBCABLE_PACK_SHA256 = 'bc44e8974191a5a2427d6c979e2dab08dbb09925f3f435dfa2f0ba3e45b6eb90';
export const VBCABLE_SETUP_NAME = 'VBCABLE_Setup_x64.exe';
/** SHA-256 of VBCABLE_Setup_x64.exe in the package. It is checked after the extraction and again before the start. */
export const VBCABLE_SETUP_SHA256 = '734c35dfa6d98f48782a451633ceb471166ec70d60482fd89a1123d0ee3c4f41';
/** The package values that apply when the tools manifest gives no valid VB-CABLE item. */
export const BUILT_IN_VIRTUAL_CABLE_PACK: VirtualCablePack = {
  url: VBCABLE_PACK_URL, size: VBCABLE_PACK_SIZE, sha256: VBCABLE_PACK_SHA256, setupSha256: VBCABLE_SETUP_SHA256,
};
/** The exact subject of the signer certificate of the setup. It is fixed in code. The manifest never gives it. */
const VBCABLE_SIGNER_SUBJECT = 'CN=BUREL VINCENT Entrepreneur individuel, O=BUREL VINCENT Entrepreneur individuel, STREET=21 avenue des Marguerites, L=Eymet, S=Dordogne, C=FR, OID.1.3.6.1.4.1.311.60.2.1.3=FR, SERIALNUMBER=423 734 177, OID.2.5.4.15=Private Organization';
const DOWNLOAD_TIMEOUT_MS = 60_000;

/** Runs in a hidden PowerShell. The setup path (VBC_SETUP) and the expected subject (VBC_SIGNER) are in environment variables, never in the script text. */
const SIGNATURE_SCRIPT = "$s = Get-AuthenticodeSignature -LiteralPath $env:VBC_SETUP; "
  + "if ($s.Status -eq 'Valid' -and $s.SignerCertificate -and ($s.SignerCertificate.Subject -ceq $env:VBC_SIGNER)) { exit 0 } else { exit 1 }";
/** Runs in a hidden parent PowerShell. It opens the setup in administrator mode (UAC) and waits for it to end. */
const RUN_AS_SCRIPT = '$p = $env:VBC_SETUP; Start-Process -FilePath $p -WorkingDirectory (Split-Path -Parent $p) -Verb RunAs -Wait';

function encodedArguments(script: string): string[] {
  return ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
}

/** A zip entry name is safe when it is one plain file name: no separator, no `..`, no drive, no NUL. */
export function isFlatEntryName(name: string): boolean {
  if (!name || name.includes('\0') || name.includes('/') || name.includes('\\') || name.includes(':')) return false;
  return name !== '.' && name !== '..';
}

function systemEnvironment(): { tarExe: string; powershell: string; env: Record<string, string> } {
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? 'C:\\Windows';
  return {
    tarExe: join(systemRoot, 'System32', 'tar.exe'),
    powershell: join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    env: { SystemRoot: systemRoot, PATH: join(systemRoot, 'System32') },
  };
}

function execFileText(file: string, args: string[], env: Record<string, string>): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { env, windowsHide: true, timeout: 120_000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
      if (error) reject(error); else resolve(String(stdout));
    });
  });
}

/** HTTPS download without redirect following. Stops at the pinned size. Returns null when a check fails. */
async function downloadPack(pack: VirtualCablePack): Promise<Buffer | null> {
  const response = await fetch(pack.url, { redirect: 'error', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (response.status !== 200 || !response.body) return null;
  const chunks: Buffer[] = [];
  let received = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    received += chunk.byteLength;
    if (received > pack.size) return null;
    chunks.push(Buffer.from(chunk));
  }
  if (received !== pack.size) return null;
  const data = Buffer.concat(chunks);
  return createHash('sha256').update(data).digest('hex') === pack.sha256.toLowerCase() ? data : null;
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** Removes the `pack46*` folders of earlier runs. It never removes `keep`. Errors are ignored. */
async function removeOldPacks(root: string, keep: string): Promise<void> {
  try {
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.startsWith('pack46') && entry.name !== keep) {
        await rm(join(root, entry.name), { recursive: true, force: true }).catch(() => undefined);
      }
    }
  } catch { /* best effort */ }
}

/**
 * Downloads and checks the official package, extracts it to a new folder `<root>\pack46-<uuid>`, and checks the hash and the signature of the x64 setup.
 * Older `pack46*` folders are removed after a successful extraction. Returns the path of the setup, or null when any step fails. The temp zip is always removed.
 */
export async function prepareVirtualCableSetup(root: string, pack: VirtualCablePack = BUILT_IN_VIRTUAL_CABLE_PACK): Promise<string | null> {
  const zip = join(root, `VBCABLE_Driver_Pack46.${randomUUID()}.zip`);
  const staging = join(root, `pack46.extract-${randomUUID()}`);
  const targetName = `pack46-${randomUUID()}`;
  const target = join(root, targetName);
  try {
    await mkdir(root, { recursive: true });
    const data = await downloadPack(pack);
    if (data === null) return null;
    await writeFile(zip, data);
    const { tarExe, powershell, env } = systemEnvironment();
    const names = (await execFileText(tarExe, ['-tf', zip], env)).split(/\r?\n/).filter((line) => line.length > 0);
    if (!names.includes(VBCABLE_SETUP_NAME) || names.some((name) => !isFlatEntryName(name))) return null;
    await mkdir(staging, { recursive: true });
    await execFileText(tarExe, ['-xf', zip, '-C', staging], env);
    await rename(staging, target);
    const setup = join(target, VBCABLE_SETUP_NAME);
    if (await hashFile(setup) !== pack.setupSha256.toLowerCase()) return null;
    const signed = await new Promise<boolean>((resolve) => {
      execFile(powershell, encodedArguments(SIGNATURE_SCRIPT), { env: { ...env, VBC_SETUP: setup, VBC_SIGNER: VBCABLE_SIGNER_SUBJECT }, windowsHide: true, timeout: 60_000 }, (error) => resolve(!error));
    });
    if (!signed) return null;
    await removeOldPacks(root, targetName);
    return setup;
  } catch {
    return null;
  } finally {
    await rm(zip, { force: true }).catch(() => undefined);
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Checks the SHA-256 of the setup again, then starts it in administrator mode with a hidden PowerShell.
 * Returns null when the hash does not match. The 'exit' event of the process means the setup ended or UAC was refused.
 * The parent gets the full environment, so the elevated setup runs with the normal user environment.
 */
export async function spawnVirtualCableSetup(setupPath: string, setupSha256: string = VBCABLE_SETUP_SHA256): Promise<ChildProcess | null> {
  if (await hashFile(setupPath).catch(() => null) !== setupSha256.toLowerCase()) return null;
  const { powershell, env } = systemEnvironment();
  return spawn(powershell, encodedArguments(RUN_AS_SCRIPT), { stdio: 'ignore', windowsHide: true, env: { ...process.env, ...env, VBC_SETUP: setupPath } });
}
