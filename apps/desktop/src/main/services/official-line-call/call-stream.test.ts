// F9 通話串流：純函式（hello、frame、取樣率轉換、升級檢查）與實際 WebSocket 連線（隨機 port，假資料）。
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  acceptUpgrade, CallStreamServer, encodeVideoFrame, parseHello, resamplePcm16, splitFrames, type CallStreamLog,
} from './index.js';
import {
  ACCEPT_UPGRADE_CASES, EXPECTED_AUDIO_FRAME_LENGTH, EXPECTED_PCM_16K, EXPECTED_VIDEO_FRAME, FAKE_AUDIO_20MS_16K, FAKE_CALL_ID, FAKE_JPEG,
  FAKE_NOT_JPEG, FAKE_PCM_48K, PARSE_HELLO_CASES, SPLIT_CASES,
} from './test-fixtures/call-stream-data.js';

describe('parseHello', () => {
  it.each(PARSE_HELLO_CASES)('$name', ({ text, expected }) => {
    expect(parseHello(text)).toEqual(expected);
  });
});

describe('acceptUpgrade', () => {
  it.each(ACCEPT_UPGRADE_CASES)('$name', ({ headers, expected }) => {
    expect(acceptUpgrade(headers, '127.0.0.1:38572')).toEqual(expected);
  });
});

describe('audio and video frames', () => {
  it('resamples 48000 Hz to 16000 Hz', () => {
    expect([...resamplePcm16(FAKE_PCM_48K, 48000, 16000)]).toEqual([...EXPECTED_PCM_16K]);
  });
  it.each(SPLIT_CASES)('$name', ({ pending, incoming, frameBytes, expected }) => {
    const result = splitFrames(Uint8Array.from(pending), Uint8Array.from(incoming), frameBytes);
    expect({ frames: result.frames.map((f) => [...f]), rest: [...result.rest] }).toEqual(expected);
  });
  it('encodes a JPEG and refuses other data', () => {
    expect({ jpeg: [...(encodeVideoFrame(FAKE_JPEG) ?? [])], other: encodeVideoFrame(FAKE_NOT_JPEG) })
      .toEqual({ jpeg: EXPECTED_VIDEO_FRAME, other: null });
  });
});

const servers: CallStreamServer[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((server) => server.shutdown())); });

async function startServer(active = true): Promise<{ server: CallStreamServer; logs: CallStreamLog[] }> {
  const logs: CallStreamLog[] = [];
  const server = new CallStreamServer({ port: 0, isActive: () => active, onLog: (entry) => logs.push(entry), helloTimeoutMs: 300 });
  servers.push(server);
  await server.start();
  return { server, logs };
}

/** 連線、送 hello，收集文字與 binary 訊息直到關閉或收到 count 則。 */
function connect(url: string, hello: string | null, count: number, headers: Record<string, string> = {}):
  Promise<{ texts: unknown[]; binaries: number[][]; closeCode: number | null; error: boolean }> {
  return new Promise((resolve) => {
    const texts: unknown[] = [];
    const binaries: number[][] = [];
    const socket = new WebSocket(url, { headers });
    const done = (closeCode: number | null, error = false): void => resolve({ texts, binaries, closeCode, error });
    socket.on('open', () => { if (hello !== null) socket.send(hello); });
    socket.on('message', (data, isBinary) => {
      if (isBinary) binaries.push([...(data as Buffer)]);
      else texts.push(JSON.parse((data as Buffer).toString('utf8')));
      if (texts.length + binaries.length >= count) { socket.close(); }
    });
    socket.on('close', (code) => done(code));
    socket.on('error', () => done(null, true));
  });
}

describe('CallStreamServer', () => {
  it('sends ready, then audio and video to a client with a valid token', async () => {
    const { server, logs } = await startServer();
    const token = server.tokens.issue(FAKE_CALL_ID);
    const received = connect(server.url(), JSON.stringify({ type: 'hello', token, video: { fps: 5 } }), 3);
    await new Promise((resolve) => setTimeout(resolve, 200));
    server.pushAudio(FAKE_CALL_ID, FAKE_AUDIO_20MS_16K, 16000);
    server.pushVideo(FAKE_CALL_ID, FAKE_JPEG);
    const result = await received;
    expect({ ready: result.texts[0], audioLength: result.binaries[0]?.length, audioKind: result.binaries[0]?.[0], video: result.binaries[1],
      connected: logs[0] }).toEqual({
      ready: { type: 'ready', audio: { sampleRate: 16000 }, video: { fps: 5 } },
      audioLength: EXPECTED_AUDIO_FRAME_LENGTH, audioKind: 1, video: EXPECTED_VIDEO_FRAME,
      connected: { callId: FAKE_CALL_ID, action: 'stream_connect', result: 'ok' },
    });
  });

  it('closes a client with a wrong token', async () => {
    const { server, logs } = await startServer();
    server.tokens.issue(FAKE_CALL_ID);
    const result = await connect(server.url(), JSON.stringify({ type: 'hello', token: 'y'.repeat(43) }), 1);
    expect({ closeCode: result.closeCode, log: logs[0] }).toEqual({ closeCode: 1008, log: { callId: null, action: 'stream_connect', result: 'stream_token_invalid' } });
  });

  it('closes a client that sends no hello', async () => {
    const { server, logs } = await startServer();
    const result = await connect(server.url(), null, 1);
    expect({ closeCode: result.closeCode, log: logs[0] }).toEqual({ closeCode: 1008, log: { callId: null, action: 'stream_connect', result: 'stream_hello_timeout' } });
  });

  it('refuses a call that is not active', async () => {
    const { server, logs } = await startServer(false);
    const token = server.tokens.issue(FAKE_CALL_ID);
    const result = await connect(server.url(), JSON.stringify({ type: 'hello', token }), 1);
    expect({ closeCode: result.closeCode, log: logs[0] }).toEqual({ closeCode: 1008, log: { callId: FAKE_CALL_ID, action: 'stream_connect', result: 'call_not_active' } });
  });

  it('refuses an upgrade with an Origin header', async () => {
    const { server } = await startServer();
    const result = await connect(server.url(), null, 1, { Origin: 'http://evil.test' });
    expect(result.error).toEqual(true);
  });

  it('sends end and closes at the end of the call', async () => {
    const { server } = await startServer();
    const token = server.tokens.issue(FAKE_CALL_ID);
    const received = connect(server.url(), JSON.stringify({ type: 'hello', token }), 3);
    await new Promise((resolve) => setTimeout(resolve, 200));
    server.endCall(FAKE_CALL_ID);
    const result = await received;
    expect({ texts: result.texts, closeCode: result.closeCode, tokenAfter: server.tokens.verify(token) }).toEqual({
      texts: [{ type: 'ready', audio: { sampleRate: 16000 }, video: null }, { type: 'end' }], closeCode: 1000, tokenAfter: null,
    });
  });
});
