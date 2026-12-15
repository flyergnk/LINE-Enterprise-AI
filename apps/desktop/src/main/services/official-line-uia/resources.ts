// Verification of dist/line-uia/v1 before each LineUia.exe spawn. The rules are the same as verifyJsExternalReaderResources:
// real folder (no symlink), exact file list, valid manifest, regular files, size and SHA-256 equal to the manifest, x64 PE header.
import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';

const FILES = ['LineUia.exe', 'uia-whitelist.json'] as const;
const MAX_BYTES: Readonly<Record<typeof FILES[number], number>> = { 'LineUia.exe': 16 * 1024 * 1024, 'uia-whitelist.json': 1024 * 1024 };
const MANIFEST_MAX_BYTES = 16 * 1024;
const FAILURE = 'uia_client_resource_invalid';

export type LineUiaResources = Readonly<{
  exePath: string;
  exeSha256: string;
  whitelistPath: string;
}>;

function invalid(): Error {
  return Object.assign(new Error(FAILURE), { code: FAILURE });
}

/** Throws an Error with code 'uia_client_resource_invalid' when any check fails. */
export async function verifyLineUiaResources(resourceRoot: string): Promise<LineUiaResources> {
  const rootInfo = await lstat(resourceRoot).catch(() => null);
  if (!rootInfo?.isDirectory() || rootInfo.isSymbolicLink()) throw invalid();
  const root = await realpath(resourceRoot);
  const names = (await readdir(root)).sort();
  if (JSON.stringify(names) !== JSON.stringify([...FILES, 'manifest.json'].sort())) throw invalid();
  const manifestBytes = await readBounded(path.join(root, 'manifest.json'), MANIFEST_MAX_BYTES);
  let manifest: unknown;
  try { manifest = JSON.parse(manifestBytes.toString('utf8')); } catch { throw invalid(); }
  if (!isManifest(manifest)) throw invalid();
  const contents = new Map<string, Buffer>();
  for (const name of FILES) {
    const current = await readBounded(path.join(root, name), MAX_BYTES[name]);
    const expected = manifest.files[name];
    if (current.byteLength !== expected.bytes || createHash('sha256').update(current).digest('hex') !== expected.sha256) throw invalid();
    contents.set(name, current);
  }
  if (!isX64Pe(contents.get('LineUia.exe') as Buffer)) throw invalid();
  return {
    exePath: path.join(root, 'LineUia.exe'),
    exeSha256: manifest.files['LineUia.exe'].sha256,
    whitelistPath: path.join(root, 'uia-whitelist.json'),
  };
}

async function readBounded(filename: string, maxBytes: number): Promise<Buffer> {
  const info = await lstat(filename).catch(() => null);
  if (!info?.isFile() || info.isSymbolicLink() || info.size < 1 || info.size > maxBytes) throw invalid();
  const bytes = await readFile(filename);
  if (bytes.byteLength !== info.size) throw invalid();
  return bytes;
}

function isManifest(value: unknown): value is { schemaVersion: 1; candidateVersion: 'v1'; capability: 'official_line_uia'; files: Record<typeof FILES[number], { bytes: number; sha256: string }> } {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const manifest = value as Record<string, unknown>;
  if (Object.keys(manifest).sort().join(',') !== 'candidateVersion,capability,files,schemaVersion' ||
      manifest.schemaVersion !== 1 || manifest.candidateVersion !== 'v1' || manifest.capability !== 'official_line_uia' ||
      manifest.files === null || typeof manifest.files !== 'object' || Array.isArray(manifest.files)) return false;
  const files = manifest.files as Record<string, unknown>;
  if (Object.keys(files).sort().join(',') !== [...FILES].sort().join(',')) return false;
  return FILES.every((name) => {
    const item = files[name];
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return false;
    const record = item as Record<string, unknown>;
    return Object.keys(record).sort().join(',') === 'bytes,sha256' && Number.isSafeInteger(record.bytes) &&
      (record.bytes as number) > 0 && typeof record.sha256 === 'string' && /^[0-9a-f]{64}$/.test(record.sha256);
  });
}

function isX64Pe(bytes: Buffer): boolean {
  if (bytes.byteLength < 0x40 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) return false;
  const offset = bytes.readUInt32LE(0x3c);
  return offset + 6 <= bytes.byteLength && bytes[offset] === 0x50 && bytes[offset + 1] === 0x45 &&
    bytes[offset + 2] === 0 && bytes[offset + 3] === 0 && bytes.readUInt16LE(offset + 4) === 0x8664;
}
