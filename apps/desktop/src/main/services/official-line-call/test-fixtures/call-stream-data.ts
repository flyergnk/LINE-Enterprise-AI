// F9 通話串流的假資料：PCM、JPEG、hello、升級標頭。
export const FAKE_TOKEN_TEXT = 'x'.repeat(43);

export const PARSE_HELLO_CASES: { name: string; text: string; expected: unknown }[] = [
  { name: 'defaults: 16000 Hz and no video', text: `{"type":"hello","token":"${FAKE_TOKEN_TEXT}"}`,
    expected: { token: FAKE_TOKEN_TEXT, sampleRate: 16000, videoFps: null } },
  { name: 'audio 24000 and video 10 fps', text: `{"type":"hello","token":"${FAKE_TOKEN_TEXT}","audio":{"sampleRate":24000},"video":{"fps":10}}`,
    expected: { token: FAKE_TOKEN_TEXT, sampleRate: 24000, videoFps: 10 } },
  { name: 'video without fps uses 5', text: `{"type":"hello","token":"${FAKE_TOKEN_TEXT}","video":{}}`,
    expected: { token: FAKE_TOKEN_TEXT, sampleRate: 16000, videoFps: 5 } },
  { name: 'unsupported sample rate', text: `{"type":"hello","token":"${FAKE_TOKEN_TEXT}","audio":{"sampleRate":44100}}`, expected: null },
  { name: 'fps out of range', text: `{"type":"hello","token":"${FAKE_TOKEN_TEXT}","video":{"fps":30}}`, expected: null },
  { name: 'unknown field', text: `{"type":"hello","token":"${FAKE_TOKEN_TEXT}","send":true}`, expected: null },
  { name: 'short token', text: '{"type":"hello","token":"abc"}', expected: null },
  { name: 'not JSON', text: 'hello', expected: null },
];

export const ACCEPT_UPGRADE_CASES: { name: string; headers: { origin?: string; host?: string }; expected: boolean }[] = [
  { name: 'local client without Origin', headers: { host: '127.0.0.1:38572' }, expected: true },
  { name: 'browser with Origin', headers: { origin: 'http://evil.test', host: '127.0.0.1:38572' }, expected: false },
  { name: 'wrong Host (DNS rebinding)', headers: { host: 'evil.test:38572' }, expected: false },
  { name: 'no Host', headers: {}, expected: false },
];

/** 4 個 48000 Hz 的 sample → 16000 Hz：每 3 個取 1 個位置（線性內插）。 */
export const FAKE_PCM_48K = Uint8Array.from([0x00, 0x00, 0x30, 0x00, 0x60, 0x00, 0x90, 0x00, 0xc0, 0x00, 0xf0, 0x00]);
export const EXPECTED_PCM_16K = Uint8Array.from([0x00, 0x00, 0x90, 0x00]);

export const SPLIT_CASES: { name: string; pending: number[]; incoming: number[]; frameBytes: number; expected: { frames: number[][]; rest: number[] } }[] = [
  { name: 'keeps the rest for the next call', pending: [1], incoming: [2, 3, 4, 5], frameBytes: 2, expected: { frames: [[1, 2], [3, 4]], rest: [5] } },
  { name: 'nothing complete yet', pending: [], incoming: [1], frameBytes: 2, expected: { frames: [], rest: [1] } },
];

export const FAKE_JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
export const EXPECTED_VIDEO_FRAME = [0x02, 0xff, 0xd8, 0xff, 0xd9];
export const FAKE_NOT_JPEG = Uint8Array.from([0x89, 0x50]);

/** 16000 Hz 的 20 ms = 320 samples = 640 bytes。來源也用 16000，送出時不轉換。 */
export const FAKE_AUDIO_20MS_16K = new Uint8Array(640).fill(7);
export const EXPECTED_AUDIO_FRAME_LENGTH = 641;

export const FAKE_CALL_ID = 'call-fake-1';
