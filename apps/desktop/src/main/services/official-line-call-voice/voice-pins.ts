/**
 * Pinned downloads for the local speech recognition route.
 * Each value comes from the page named in the comment next to it.
 * A file that does not match its size and SHA-256 is never used.
 */

export type VoiceModelId = 'small' | 'medium' | 'large-v3-turbo';
export type VoiceItemId = 'program' | 'program-cuda' | VoiceModelId;

export type VoicePin = Readonly<{
  id: VoiceItemId;
  kind: 'program' | 'model';
  url: string;
  size: number;
  sha256: string;
  /** File name on disk (the zip name for the program). */
  fileName: string;
}>;

/**
 * https://github.com/ggml-org/whisper.cpp/releases/tag/b5907 (release with Windows binaries; tag v1.9.6 has no assets).
 * b5907 is a GitHub prerelease.
 */
export const WHISPER_RELEASE_TAG = 'b5907';

/**
 * The GPU program: the CUDA 12.4 build of the same release. Values from https://api.github.com/repos/ggml-org/whisper.cpp/releases/tags/b5907
 * (asset whisper-bin-win-cuda-12.4.0-x64.zip: size and digest). It needs an NVIDIA driver of 551.61 or newer on Windows
 * (https://docs.nvidia.com/cuda/cuda-toolkit-release-notes/index.html, table of the minimum driver versions, CUDA 12.4 GA).
 */
export const WHISPER_CUDA_PROGRAM_PIN: VoicePin = Object.freeze({
  id: 'program-cuda',
  kind: 'program',
  url: 'https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-win-cuda-12.4.0-x64.zip',
  size: 735_571_214,
  sha256: '34f872ce724ca1ff0a4afca481853e5ee74250f8cb22153e499f953562846039',
  fileName: 'whisper-bin-win-cuda-12.4.0-x64.zip',
});

/** The lowest NVIDIA driver version for CUDA 12.4 GA on Windows. */
export const CUDA_MIN_DRIVER_WINDOWS = '551.61';

/** Name of the server program inside the zip. Open point: the zip list was not read (no download allowed); the code searches for this name. */
export const WHISPER_SERVER_EXE_NAME = 'whisper-server.exe';

export const WHISPER_PROGRAM_PIN: VoicePin = Object.freeze({
  id: 'program',
  kind: 'program',
  // https://github.com/ggml-org/whisper.cpp/releases/tag/b5907 (asset whisper-bin-x64.zip)
  url: 'https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip',
  // https://api.github.com/repos/ggml-org/whisper.cpp/releases/tags/b5907 (assets[].size)
  size: 9_168_428,
  // https://api.github.com/repos/ggml-org/whisper.cpp/releases/tags/b5907 (assets[].digest)
  sha256: 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b',
  fileName: 'whisper-bin-x64.zip',
});

const MODEL_BASE = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/';

/**
 * Model size and SHA-256 (LFS object id) from
 * https://huggingface.co/api/models/ggerganov/whisper.cpp/tree/main (fields size, lfs.oid), the same values as the
 * X-Linked-Size and X-Linked-ETag headers of https://huggingface.co/ggerganov/whisper.cpp/resolve/main/<file>.
 */
export const WHISPER_MODEL_PINS: Readonly<Record<VoiceModelId, VoicePin>> = Object.freeze({
  small: Object.freeze({
    id: 'small', kind: 'model', url: `${MODEL_BASE}ggml-small.bin`, size: 487_601_967,
    sha256: '1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b', fileName: 'ggml-small.bin',
  }) as VoicePin,
  medium: Object.freeze({
    id: 'medium', kind: 'model', url: `${MODEL_BASE}ggml-medium.bin`, size: 1_533_763_059,
    sha256: '6c14d5adee5f86394037b4e4e8b59f1673b6cee10e3cf0b11bbdbee79c156208', fileName: 'ggml-medium.bin',
  }) as VoicePin,
  'large-v3-turbo': Object.freeze({
    id: 'large-v3-turbo', kind: 'model', url: `${MODEL_BASE}ggml-large-v3-turbo.bin`, size: 1_624_555_275,
    sha256: '1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69', fileName: 'ggml-large-v3-turbo.bin',
  }) as VoicePin,
});

export const VOICE_ITEM_IDS: readonly VoiceItemId[] = Object.freeze(['program', 'program-cuda', 'small', 'medium', 'large-v3-turbo']);

export function pinOf(item: VoiceItemId): VoicePin {
  if (item === 'program') return WHISPER_PROGRAM_PIN;
  if (item === 'program-cuda') return WHISPER_CUDA_PROGRAM_PIN;
  return WHISPER_MODEL_PINS[item];
}

/** Redirects are followed only when the target host matches one of these (HTTPS only). */
export const VOICE_ALLOWED_HOST_SUFFIXES: readonly string[] = Object.freeze([
  'github.com',
  'githubusercontent.com',
  'huggingface.co',
  'hf.co',
]);

export function isAllowedVoiceHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return VOICE_ALLOWED_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

/** Recognition settings fixed by the manual test (whisper_worker.py). */
export const WHISPER_LANGUAGE = 'zh';
export const WHISPER_PROMPT = '以下是繁體中文的對話。';
export const WHISPER_BEAM_SIZE = 5;
