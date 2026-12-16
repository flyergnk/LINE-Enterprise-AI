// Tools manifest: the install values of Node.js, Git and VB-CABLE from the official site.
// Each item is checked on its own. A bad item is dropped and a reason code is reported. The caller then uses the built-in values.
// A manifest value is never used before it passes its format check here.

import { TOOLS_MANIFEST_URL, UPDATE_USER_AGENT } from '../../update-check-protocol.js';

export const TOOLS_MANIFEST_TIMEOUT_MS = 10_000;
export const TOOLS_MANIFEST_MAX_BYTES = 16 * 1024;
const VBCABLE_MAX_SIZE = 50 * 1024 * 1024;

const VERSION_PATTERN = /^\d{1,6}(?:\.\d{1,6}){2,3}$/;
const VBCABLE_URL_PATTERN = /^https:\/\/download\.vb-audio\.com\/Download_CABLE\/VBCABLE_Driver_Pack\d{2,3}\.zip$/;
const SHA256_PATTERN = /^[0-9a-fA-F]{64}$/;
/** A URL path rest: plain segments only. */
const PATH_REST_PATTERN = /^[A-Za-z0-9._+-]+(?:\/[A-Za-z0-9._+-]+)*$/;
const GIT_RELEASES_PREFIX = 'https://github.com/git-for-windows/git/releases/';

/** Lowest version that a manifest may give. A lower version is a downgrade and makes the item invalid. The Node.js minimum is above the major 24 that the CLI resolver needs. */
export const MINIMUM_TOOL_VERSION = { nodejs: '26.15.0', git: '2.56.1.2' } as const;
/** Lowest VB-CABLE pack number that a manifest URL may give (the built-in pack is 46). */
export const MINIMUM_VBCABLE_PACK_NUMBER = 46;

/** Compares two dotted versions part by part. A missing part counts as 0. Returns a negative number when a is lower than b. */
export function compareVersions(a: string, b: string): number {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

export interface WingetToolPlan { version: string; downloadUrl: string }
export interface VirtualCablePack { url: string; size: number; sha256: string; setupSha256: string }
export interface ToolsManifest {
  nodejs?: WingetToolPlan;
  git?: WingetToolPlan;
  vbcable?: VirtualCablePack;
}
export interface ToolsManifestResult { manifest: ToolsManifest; reasons: string[] }

/** The fetch that the caller injects. Production: Electron net.fetch. */
export type ManifestFetch = (url: string, init: { method: 'GET'; headers: Record<string, string>; credentials: 'omit'; redirect: 'error'; signal: AbortSignal }) => Promise<Response>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validRest(url: string, prefix: string): boolean {
  if (!url.startsWith(prefix)) return false;
  const rest = url.slice(prefix.length);
  return PATH_REST_PATTERN.test(rest) && !rest.split('/').some((part) => part === '.' || part === '..');
}

/** Returns the plan, or a reason code: `<kind>_invalid` or `<kind>_below_minimum`. */
export function parseWingetToolPlan(value: unknown, kind: 'nodejs' | 'git'): WingetToolPlan | string {
  const invalid = `${kind}_invalid`;
  if (!isRecord(value)) return invalid;
  const { version, downloadUrl } = value;
  if (typeof version !== 'string' || !VERSION_PATTERN.test(version)) return invalid;
  if (typeof downloadUrl !== 'string') return invalid;
  const prefix = kind === 'nodejs' ? `https://nodejs.org/dist/v${version}/` : GIT_RELEASES_PREFIX;
  if (!validRest(downloadUrl, prefix)) return invalid;
  if (compareVersions(version, MINIMUM_TOOL_VERSION[kind]) < 0) return `${kind}_below_minimum`;
  return { version, downloadUrl };
}

/** Returns the pack, or a reason code: `vbcable_invalid` or `vbcable_below_minimum`. */
export function parseVirtualCablePack(value: unknown): VirtualCablePack | string {
  const invalid = 'vbcable_invalid';
  if (!isRecord(value)) return invalid;
  const { url, size, sha256, setupSha256 } = value;
  if (typeof url !== 'string' || !VBCABLE_URL_PATTERN.test(url)) return invalid;
  if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0 || size > VBCABLE_MAX_SIZE) return invalid;
  if (typeof sha256 !== 'string' || !SHA256_PATTERN.test(sha256)) return invalid;
  if (typeof setupSha256 !== 'string' || !SHA256_PATTERN.test(setupSha256)) return invalid;
  const packNumber = Number(/Pack(\d{2,3})\.zip$/.exec(url)?.[1]);
  if (!(packNumber >= MINIMUM_VBCABLE_PACK_NUMBER)) return 'vbcable_below_minimum';
  return { url, size, sha256: sha256.toLowerCase(), setupSha256: setupSha256.toLowerCase() };
}

async function readCapped(response: Response): Promise<string | null> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > TOOLS_MANIFEST_MAX_BYTES) return null;
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    return Buffer.byteLength(text, 'utf8') > TOOLS_MANIFEST_MAX_BYTES ? null : text;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > TOOLS_MANIFEST_MAX_BYTES) { await reader.cancel().catch(() => undefined); return null; }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Reads and validates the manifest. Never throws. A failed read gives an empty manifest and one reason code. */
export async function readToolsManifest(fetchManifest: ManifestFetch): Promise<ToolsManifestResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TOOLS_MANIFEST_TIMEOUT_MS);
  try {
    let text: string | null;
    try {
      const response = await fetchManifest(TOOLS_MANIFEST_URL, {
        method: 'GET', headers: { Accept: 'application/json', 'User-Agent': UPDATE_USER_AGENT },
        credentials: 'omit', redirect: 'error', signal: controller.signal,
      });
      if (response.redirected) return { manifest: {}, reasons: ['redirect_refused'] };
      if (response.status !== 200) return { manifest: {}, reasons: [`http_${response.status}`] };
      text = await readCapped(response);
    } catch {
      return { manifest: {}, reasons: [controller.signal.aborted ? 'timeout' : 'fetch_failed'] };
    }
    if (text === null) return { manifest: {}, reasons: ['too_large'] };
    let data: unknown;
    // One leading byte order mark (U+FEFF) is removed before the parse.
    try { data = JSON.parse(text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text); } catch { return { manifest: {}, reasons: ['bad_json'] }; }
    if (!isRecord(data) || data.schema !== 1) return { manifest: {}, reasons: ['bad_schema'] };
    const manifest: ToolsManifest = {};
    const reasons: string[] = [];
    const nodejs = parseWingetToolPlan(data.nodejs, 'nodejs');
    if (typeof nodejs === 'string') reasons.push(nodejs); else manifest.nodejs = nodejs;
    const git = parseWingetToolPlan(data.git, 'git');
    if (typeof git === 'string') reasons.push(git); else manifest.git = git;
    const vbcable = parseVirtualCablePack(data.vbcable);
    if (typeof vbcable === 'string') reasons.push(vbcable); else manifest.vbcable = vbcable;
    return { manifest, reasons };
  } finally {
    clearTimeout(timer);
  }
}
