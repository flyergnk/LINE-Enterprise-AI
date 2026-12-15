// NVIDIA GPU check for the GPU (CUDA 12.4) speech program. It runs `nvidia-smi` on this computer; it makes no network request.
// The driver must be 551.61 or newer on Windows (CUDA 12.4 GA; NVIDIA CUDA Toolkit release notes, table of the minimum driver versions).
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { CUDA_MIN_DRIVER_WINDOWS } from './voice-pins.js';

export type GpuInfo = { nvidia: boolean; driverOk: boolean; name: string | null; driver: string | null };

const NONE: GpuInfo = Object.freeze({ nvidia: false, driverOk: false, name: null, driver: null });
const TIMEOUT_MS = 8_000;

/** Compares dotted numbers (`576.80` against `551.61`). A value that is not a dotted number is smaller than everything. */
export function driverAtLeast(driver: string, minimum: string = CUDA_MIN_DRIVER_WINDOWS): boolean {
  const parse = (value: string): number[] | null => (/^\d+(\.\d+)*$/.test(value.trim()) ? value.trim().split('.').map(Number) : null);
  const left = parse(driver);
  const right = parse(minimum);
  if (!left || !right) return false;
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return true;
}

/** Parses the first line of `nvidia-smi --query-gpu=name,driver_version --format=csv,noheader`. Pure function. */
export function parseNvidiaSmi(output: string): GpuInfo {
  const line = output.split(/\r?\n/).map((item) => item.trim()).find((item) => item.length > 0);
  if (!line) return NONE;
  const separator = line.lastIndexOf(',');
  if (separator <= 0) return NONE;
  const name = line.slice(0, separator).trim().slice(0, 128);
  const driver = line.slice(separator + 1).trim().slice(0, 32);
  if (!name || !/^\d+(\.\d+)*$/.test(driver)) return NONE;
  return { nvidia: true, driverOk: driverAtLeast(driver), name, driver };
}

function run(file: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(file, ['--query-gpu=name,driver_version', '--format=csv,noheader'], { timeout: TIMEOUT_MS, windowsHide: true, maxBuffer: 64 * 1024 },
      (error, stdout) => resolve(error ? null : String(stdout)));
  });
}

let cached: Promise<GpuInfo> | null = null;

/** The NVIDIA GPU of this computer. The result is kept for the app run. A computer without `nvidia-smi` gives `nvidia: false`. */
export function detectNvidiaGpu(): Promise<GpuInfo> {
  cached ??= (async () => {
    if (process.platform !== 'win32') return NONE;
    const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? 'C:\\Windows';
    const programFiles = process.env.ProgramFiles ?? 'C:\\Program Files';
    const candidates = [join(systemRoot, 'System32', 'nvidia-smi.exe'), join(programFiles, 'NVIDIA Corporation', 'NVSMI', 'nvidia-smi.exe')];
    for (const file of candidates) {
      const output = await run(file);
      if (output !== null) return parseNvidiaSmi(output);
    }
    return NONE;
  })();
  return cached;
}
