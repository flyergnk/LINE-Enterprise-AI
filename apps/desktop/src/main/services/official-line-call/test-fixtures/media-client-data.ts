// F9 media-client 的假資料：LineMedia.exe 的 stdout（frame 與一行 JSON）。裝置名稱、聲音、影像都是假的。

const frame = (kind: number, payload: number[]): number[] => {
  const length = payload.length;
  return [kind, length & 0xff, (length >> 8) & 0xff, (length >> 16) & 0xff, (length >>> 24) & 0xff, ...payload];
};
// 取樣率 48000 = 0x0000BB80（LE：80 BB 00 00），兩個取樣。
const AUDIO = frame(0x01, [0x80, 0xbb, 0x00, 0x00, 0x01, 0x00, 0xff, 0x7f]);
const VIDEO = frame(0x02, [0xff, 0xd8, 0xff, 0xd9]);
const ERROR = frame(0x7f, [...Buffer.from('media_device_unavailable')]);

export const PARSE_FRAME_CASES = [
  {
    name: 'audio, video and error frames',
    input: [...AUDIO, ...VIDEO, ...ERROR],
    expected: { frames: [
      { kind: 'audio', sampleRate: 48000, pcm: [0x01, 0x00, 0xff, 0x7f] },
      { kind: 'video', jpeg: [0xff, 0xd8, 0xff, 0xd9] },
      { kind: 'error', code: 'media_device_unavailable' },
    ], rest: [], invalid: false },
  },
  {
    name: 'an incomplete frame stays for the next chunk',
    input: [...AUDIO, ...VIDEO.slice(0, 7)],
    expected: { frames: [{ kind: 'audio', sampleRate: 48000, pcm: [0x01, 0x00, 0xff, 0x7f] }], rest: VIDEO.slice(0, 7), invalid: false },
  },
  {
    name: 'a short header waits',
    input: [0x02, 0x04],
    expected: { frames: [], rest: [0x02, 0x04], invalid: false },
  },
  {
    name: 'an unknown kind is invalid',
    input: frame(0x09, [0x00]),
    expected: { frames: [], rest: [], invalid: true },
  },
  {
    name: 'a length above the limit is invalid',
    input: [0x02, 0xff, 0xff, 0xff, 0x7f],
    expected: { frames: [], rest: [], invalid: true },
  },
  {
    name: 'an audio frame with an odd byte count is invalid',
    input: frame(0x01, [0x80, 0xbb, 0x00, 0x00, 0x01]),
    expected: { frames: [], rest: [], invalid: true },
  },
  {
    name: 'an error code outside the code format becomes media_failed',
    input: frame(0x7f, [...Buffer.from('Bad Code!')]),
    expected: { frames: [{ kind: 'error', code: 'media_failed' }], rest: [], invalid: false },
  },
];

export const DEVICE_LIST_CASES = [
  {
    name: 'a device list',
    text: '{"ok":true,"devices":[{"id":"{0.0.0.00000000}.{fake-a}","name":"Fake Cable Input","isDefault":false},'
      + '{"id":"{0.0.0.00000000}.{fake-b}","name":"Fake Speaker","isDefault":true}]}\n',
    expected: [
      { id: '{0.0.0.00000000}.{fake-a}', name: 'Fake Cable Input', isDefault: false },
      { id: '{0.0.0.00000000}.{fake-b}', name: 'Fake Speaker', isDefault: true },
    ],
  },
  { name: 'no devices', text: '{"ok":true,"devices":[]}', expected: [] },
  { name: 'a failure', text: '{"ok":false,"code":"media_failed"}', expected: null },
  { name: 'an empty id', text: '{"ok":true,"devices":[{"id":"","name":"x","isDefault":false}]}', expected: null },
  { name: 'not JSON', text: 'garbage', expected: null },
  { name: 'empty output', text: '', expected: null },
];

export const LEVEL_CASES = [
  { name: 'a peak', text: '{"ok":true,"peak":0.25,"sampleRate":48000}', expected: { ok: true, peak: 0.25 } },
  { name: 'silence', text: '{"ok":true,"peak":0,"sampleRate":48000}', expected: { ok: true, peak: 0 } },
  { name: 'device unavailable', text: '{"ok":false,"code":"media_device_unavailable"}', expected: { ok: false, code: 'media_device_unavailable' } },
  { name: 'a peak out of range', text: '{"ok":true,"peak":2}', expected: { ok: false, code: 'media_failed' } },
  { name: 'not JSON', text: '', expected: { ok: false, code: 'media_failed' } },
];
