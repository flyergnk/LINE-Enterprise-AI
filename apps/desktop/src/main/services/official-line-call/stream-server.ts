// F9〈通話串流接口〉：本機 WebSocket 127.0.0.1:38572/call-stream（LineBridge 新寫，用 ws 套件）。
// 只有通話 → agent 一個方向：聲音（PCM16LE 20 ms）與影像（JPEG）。agent 送來的 binary frame 一律丟棄。
// 連線檢查：有 Origin 拒絕、Host 必須相符、token 在第一個 text frame（hello），3 秒內沒送或不對就關閉；
// 同一通電話同時一條連線，新連線通過驗證時關閉舊的。不存、不記錄聲音或影像。
import type { IncomingMessage } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { resamplePcm16, splitFrames } from './audio-resample.js';
import { audioFrameBytes, encodeAudioFrame, encodeControl, encodeVideoFrame, parseHello, parseUplinkFrame, type StreamControl, type StreamHello } from './stream-frame.js';
import { StreamTokens } from './stream-token.js';

export const CALL_STREAM_HOST = '127.0.0.1';
export const CALL_STREAM_PATH = '/call-stream';
const HELLO_TIMEOUT_MS = 3_000;
const MAX_INCOMING_BYTES = 64 * 1024;
/** 送出緩衝超過這個量時丟掉新的 frame（即時串流寧可掉 frame 也不累積延遲）。 */
const MAX_BUFFERED_BYTES = 1024 * 1024;

export type CallStreamLog = { callId: string | null; action: 'stream_connect' | 'stream_close'; result: string };

export interface CallStreamServerOptions {
  port: number;
  /** 這通電話是不是 active（只有 active 才接受連線）。 */
  isActive(callId: string): boolean;
  onLog?(entry: CallStreamLog): void;
  /** 這通電話的連線通過驗證（hello）或已關閉（null）：開始／停止擷取聲音與影像。 */
  onSession?(callId: string, hello: StreamHello | null): void;
  helloTimeoutMs?: number;
  /** Agent account calls only: PCM16LE mono from the client at `sampleRate` (the hello rate). Absent: no uplink is accepted. */
  onUplink?(callId: string, pcm: Uint8Array, sampleRate: number): void;
}

interface Session {
  /** True for a call of an Agent account (own token source): the only source that may send audio to the server. */
  agent: boolean;
  socket: WebSocket;
  callId: string;
  hello: StreamHello;
  pendingAudio: Uint8Array;
  lastVideoAt: number;
}

/** 純函式：升級請求的檢查（F4 同一套防瀏覽器做法）。 */
export function acceptUpgrade(headers: { origin?: string | undefined; host?: string | undefined }, expectedHost: string): boolean {
  if (headers.origin !== undefined) return false;
  return headers.host === expectedHost;
}

export class CallStreamServer {
  readonly tokens = new StreamTokens();
  /** Tokens of Agent account calls. A hello with one of these tokens opens an Agent call session (audio from the client is accepted). */
  readonly agentTokens = new StreamTokens();
  private server: WebSocketServer | null = null;
  private port: number | null = null;
  private readonly sessions = new Map<string, Session>();

  constructor(private readonly options: CallStreamServerOptions) {}

  async start(): Promise<number> {
    if (this.server) return this.port ?? this.options.port;
    const server = new WebSocketServer({
      host: CALL_STREAM_HOST,
      port: this.options.port,
      path: CALL_STREAM_PATH,
      maxPayload: MAX_INCOMING_BYTES,
      perMessageDeflate: false,
      verifyClient: (info: { req: IncomingMessage }) => acceptUpgrade({ origin: info.req.headers.origin, host: info.req.headers.host },
        `${CALL_STREAM_HOST}:${this.port ?? this.options.port}`),
    });
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    const address = server.address();
    this.port = typeof address === 'object' && address ? address.port : this.options.port;
    server.on('connection', (socket) => this.accept(socket));
    return this.port;
  }

  url(): string {
    return `ws://${CALL_STREAM_HOST}:${this.port ?? this.options.port}${CALL_STREAM_PATH}`;
  }

  /** 這通電話有沒有通過驗證的連線。 */
  isConnected(callId: string): boolean {
    return this.sessions.has(callId);
  }

  /** 錄到的聲音（PCM16LE 單聲道，sourceRate）：轉成連線選的取樣率，切成 20 ms 送出。 */
  pushAudio(callId: string, pcm: Uint8Array, sourceRate: number): void {
    const session = this.sessions.get(callId);
    if (!session) return;
    const rate = session.hello.sampleRate;
    const { frames, rest } = splitFrames(session.pendingAudio, resamplePcm16(pcm, sourceRate, rate), audioFrameBytes(rate));
    session.pendingAudio = rest;
    for (const frame of frames) {
      const encoded = encodeAudioFrame(frame, rate);
      if (encoded) this.sendBinary(session, encoded);
    }
  }

  /** 擷取到的通話視窗畫面：連線有要影像、而且距上一張已經過 1/fps 秒才送。 */
  pushVideo(callId: string, jpeg: Uint8Array, now = Date.now()): void {
    const session = this.sessions.get(callId);
    if (!session || session.hello.videoFps === null) return;
    if (now - session.lastVideoAt < 1000 / session.hello.videoFps) return;
    const encoded = encodeVideoFrame(jpeg);
    if (!encoded) return;
    session.lastVideoAt = now;
    this.sendBinary(session, encoded);
  }

  sendControl(callId: string, message: StreamControl): void {
    const session = this.sessions.get(callId);
    if (session && session.socket.readyState === session.socket.OPEN) session.socket.send(encodeControl(message));
  }

  /** 通話結束：送 end、關閉連線、token 失效。 */
  endCall(callId: string): void {
    this.sendControl(callId, { type: 'end' });
    const session = this.sessions.get(callId);
    session?.socket.close(1000, 'call_ended');
    this.sessions.delete(callId);
    this.tokens.revoke(callId);
    this.agentTokens.revoke(callId);
    if (!session) return;
    this.options.onLog?.({ callId, action: 'stream_close', result: 'call_ended' });
    this.options.onSession?.(callId, null);
  }

  async shutdown(): Promise<void> {
    for (const callId of [...this.sessions.keys()]) this.endCall(callId);
    this.tokens.revokeAll();
    this.agentTokens.revokeAll();
    const server = this.server;
    this.server = null;
    if (!server) return;
    for (const client of server.clients) client.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private sendBinary(session: Session, frame: Buffer): void {
    if (session.socket.readyState !== session.socket.OPEN || session.socket.bufferedAmount > MAX_BUFFERED_BYTES) return;
    session.socket.send(frame, { binary: true });
  }

  private accept(socket: WebSocket): void {
    let session: Session | null = null;
    const timer = setTimeout(() => {
      this.options.onLog?.({ callId: null, action: 'stream_connect', result: 'stream_hello_timeout' });
      socket.close(1008, 'hello_timeout');
    }, this.options.helloTimeoutMs ?? HELLO_TIMEOUT_MS);
    timer.unref();
    socket.on('message', (data, isBinary) => {
      if (session) {
        // After the hello the client may send audio on an Agent call only. Every other client message is dropped (one direction).
        if (session.agent && isBinary && this.options.onUplink && this.sessions.get(session.callId) === session) {
          const pcm = parseUplinkFrame(Buffer.isBuffer(data) ? data : Buffer.alloc(0), session.hello.sampleRate);
          if (pcm) this.options.onUplink(session.callId, pcm, session.hello.sampleRate);
        }
        return;
      }
      clearTimeout(timer);
      const hello = isBinary ? null : parseHello(Buffer.isBuffer(data) ? data.toString('utf8') : '');
      const officialCallId = hello ? this.tokens.verify(hello.token) : null;
      const agentCallId = hello && !officialCallId ? this.agentTokens.verify(hello.token) : null;
      const agent = agentCallId !== null;
      const callId = officialCallId ?? agentCallId;
      if (!hello || !callId || !this.options.isActive(callId)) {
        const result = !hello ? 'stream_hello_invalid' : !callId ? 'stream_token_invalid' : 'call_not_active';
        this.options.onLog?.({ callId, action: 'stream_connect', result });
        socket.close(1008, result);
        return;
      }
      const previous = this.sessions.get(callId);
      if (previous) previous.socket.close(1000, 'replaced');
      session = { agent, socket, callId, hello, pendingAudio: new Uint8Array(0), lastVideoAt: 0 };
      this.sessions.set(callId, session);
      this.options.onLog?.({ callId, action: 'stream_connect', result: 'ok' });
      socket.send(encodeControl({ type: 'ready', audio: { sampleRate: hello.sampleRate },
        video: hello.videoFps === null ? null : { fps: hello.videoFps } }));
      this.options.onSession?.(callId, hello);
    });
    socket.on('close', () => {
      clearTimeout(timer);
      if (session && this.sessions.get(session.callId) === session) {
        this.sessions.delete(session.callId);
        this.options.onLog?.({ callId: session.callId, action: 'stream_close', result: 'ok' });
        this.options.onSession?.(session.callId, null);
      }
    });
    socket.on('error', () => socket.terminate());
  }
}
