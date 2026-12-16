// Assembly of the official LINE call feature (port of createCallWiring of LineBridge, src/main/index.ts).
// This file is an assembly point: it is the only place that joins the call module, the UIA module, the permission module and the database.
// The feature is off until the app setting `official_line_call_enabled` is true. While it is off, no watcher, no stream server and no
// LineMedia.exe process exist, and `tools` is undefined (the MCP service then lists no call tool).
// Port differences (decided by root):
// - the on/off switch (`apply`), and the capture device and the call data come from PostgreSQL through async reads;
// - the level is the effective level (stored level or default level), never the raw null of the store;
// - the audit has failure events only, so only failures are logged (bounded slugs, codes and booleans; never a title, chat id, token, hello,
//   audio or image). The info lines of LineBridge (state, media start and stop, stream listening) are not logged;
// - `call_incoming` is not sent to an Agent: the target has no Agent event queue yet (external-agent-events.md gap).
// LineBridge does not serialize the call read and the call action with the find, send and delete flows (no lock, no queue), so no UIA lock is used here.
import path from 'node:path';
import type { Pool } from 'pg';
import { OfficialLineCallRepository, type OfficialLineControlRepository } from '@line-agent/database';
import {
  CALL_CONFIG, CallStreamServer, CallWatcher, callVisible, createCallTools, createMediaClient, decideCallAction, NO_CALL, pickCallChat,
  type CallState, type CallStatePort, type MediaStream, type OfficialLineCallTools,
} from './services/official-line-call/index.js';
import { effectiveLevel } from './services/official-line-control/index.js';
import { createCallControl, createUiaClient } from './services/official-line-uia/index.js';
import { VoiceService, type CallAgentDeps, type OpenAiVoiceKey, type VoiceServiceDeps } from './services/official-line-call-voice/index.js';

/**
 * The audit detail of a failure slug: `slug` with the safe error detail (for example `code:57P01`) when the result is a bounded slug.
 * When the full text is not a bounded slug, trailing parts are dropped one by one, down to `official_line_call:<code>`, so the code part
 * is never lost. Undefined when nothing fits.
 */
export function callFailureDetail(slug: string, errorDetail: string | undefined, pattern: RegExp): string | undefined {
  const parts = slug.split(':');
  // The code part is never dropped: `official_line_call:<code>`, `official_line_call:media:<code>`, `official_line_call:action:<action>:<code>`.
  const keep = parts[1] === 'action' ? 4 : parts[1] === 'media' || parts[1] === 'voice' || parts[1] === 'agent' ? 3 : 2;
  const prefixes: string[] = [];
  for (let count = parts.length; count >= Math.min(keep, parts.length); count -= 1) prefixes.push(parts.slice(0, count).join(':'));
  // First the slug and its shorter prefixes with the error detail; the error detail is dropped only when no such form fits.
  if (errorDetail) {
    for (const prefix of prefixes) {
      const candidate = `${prefix}:${errorDetail}`;
      if (pattern.test(candidate)) return candidate;
    }
  }
  return prefixes.find((prefix) => pattern.test(prefix));
}

/** The built `dist/line-media/v1` folder; in a packaged app it is in `app.asar.unpacked`. The same rule as the LineUia folder. */
export function resolveOfficialLineMediaResourceRoot(appPath: string, packaged: boolean): string {
  const root = packaged ? appPath.replace(/app\.asar(?:\\|\/)?$/, 'app.asar.unpacked') : appPath;
  return path.join(root, 'dist', 'line-media', 'v1');
}

export interface OfficialLineCallWiringDeps {
  pool: Pool;
  /** The folder `dist/line-uia/v1` (the same folder as the official LINE control module). */
  uiaResourceRoot: string;
  /** The folder `dist/line-media/v1`. */
  mediaResourceRoot: string;
  /** The store of the official LINE control (levels, Primary Admin account). */
  store: Pick<OfficialLineControlRepository, 'findPrimaryAdminAccountId' | 'getLevel' | 'getDefaultLevel'>;
  /** The same check that the official LINE send flow uses. */
  isAccountVerified(accountId: string): Promise<boolean>;
  /** A bounded machine slug of a failure (codes only). `error` is the error that caused it; the receiver reads only its safe code. */
  onFailure(slug: string, error?: unknown): void;
  isClosing(): boolean;
  /**
   * The parts of the built-in call voice service. Absent: no voice service (the route is then never used).
   * The voice settings come from the call repository of the wiring.
   */
  voice?: {
    key: Pick<OpenAiVoiceKey, 'read'>;
    downloads: VoiceServiceDeps['downloads'];
    /** The global Agent persona description. */
    persona(): Promise<string>;
    agent: CallAgentDeps;
  };
}

export interface OfficialLineCallWiring {
  /** The call service while the feature is on; undefined while it is off. */
  readonly tools: OfficialLineCallTools | undefined;
  /** Reads the setting once and starts the feature when it is on. */
  initialize(): Promise<void>;
  /** Starts (true) or stops (false) the feature. Calls are serialized. The settings page calls it after it writes the setting. */
  apply(on: boolean): Promise<void>;
  /** Stops the feature (app quit). */
  shutdown(): Promise<void>;
  /** Starts the background SHA-256 check of the local model when the feature and the voice service run. The settings page calls it after a change of the route or of the model. */
  verifyVoiceModel(): void;
  /** Read-only: true while the feature runs and a call is not `none` (a call of a hidden chat counts too). It writes no call log and no audit. */
  callActive(): boolean;
  /** Runs the voice precondition check now. null: the check passes, the route is off, the check failed, or the call service does not run. */
  checkVoiceReady(): Promise<string | null>;
}

interface Running {
  callActive(): boolean;
  checkVoiceReady(): Promise<string | null>;
  tools: OfficialLineCallTools;
  verifyVoiceModel(): void;
  stop(): Promise<void>;
}

export function createOfficialLineCallWiring(deps: OfficialLineCallWiringDeps): OfficialLineCallWiring {
  const calls = new OfficialLineCallRepository(deps.pool);
  let running: Running | null = null;
  let chain: Promise<void> = Promise.resolve();
  /** After `shutdown` the feature never starts again. */
  let closed = false;
  /** The call log writes that have not ended. `stop` waits for them, so no write runs after the pool closes. */
  const pendingWrites = new Set<Promise<void>>();

  const writeLog = (record: { callId: string | null; chatType: string | null; chatId: string | null;
    action: Parameters<OfficialLineCallRepository['appendLog']>[0]['action']; result: string; principalId?: string | null }): void => {
    const write = (async (): Promise<void> => {
      try {
        const accountId = await deps.store.findPrimaryAdminAccountId();
        await calls.appendLog({ accountId, callId: record.callId, chatType: record.chatType, chatId: record.chatId, action: record.action,
          result: record.result, principalId: record.principalId ?? null });
      } catch (error) { deps.onFailure('official_line_call:call_log_write_failed', error); }
    })();
    pendingWrites.add(write);
    void write.finally(() => { pendingWrites.delete(write); });
  };

  const start = (): Running => {
    const reader = createCallControl(createUiaClient({ resourceRoot: deps.uiaResourceRoot, timeoutMs: CALL_CONFIG.readTimeoutMs }));
    const actor = createCallControl(createUiaClient({ resourceRoot: deps.uiaResourceRoot, timeoutMs: CALL_CONFIG.actionTimeoutMs }));
    const media = createMediaClient({ resourceRoot: deps.mediaResourceRoot });
    const statePort: CallStatePort = {
      read: async (signal) => {
        const read = await reader.read(signal);
        if (!read.ok) return { ok: false, code: read.code };
        const c = read.call;
        return { ok: true, call: c.phase === 'none' ? { phase: 'none' }
          : { phase: c.phase, title: c.title, media: c.media, camera: c.camera, kind: c.kind } };
      },
    };

    /** Aborted first when the feature stops: a pending action must not act in LINE after the stop. */
    const stopController = new AbortController();
    let stopping = false;
    /** true while the chat lookup of the watcher fails: the failure is written once, when it starts. */
    let lookupFailing = false;
    /** true while the read of the Primary Admin account fails: the failure is written once, when it starts. */
    let accountReadFailing = false;
    // A failed read gives null (fail closed) and is reported once.
    const primaryAccountId = (): Promise<string | null> => deps.store.findPrimaryAdminAccountId().then((id) => {
      accountReadFailing = false;
      return id;
    }, (error: unknown) => {
      if (!accountReadFailing) deps.onFailure('official_line_call:account_read_failed', error);
      accountReadFailing = true;
      return null;
    });

    /**
     * The facts of a chat for the permission decision. null: the chat is not known (the state has no chat).
     * A known chat without a Primary Admin account (for example a paused account) is treated as hidden.
     */
    const chatOf = async (state: { chatType: string | null; chatId: string | null }, accountId: string | null):
      Promise<{ level: ReturnType<typeof effectiveLevel>; callAnswer: boolean } | null> => {
      if (!state.chatType || !state.chatId) return null;
      if (!accountId) return { level: 'hidden', callAnswer: false };
      const level = effectiveLevel(await deps.store.getLevel(accountId, state.chatType, state.chatId), await deps.store.getDefaultLevel());
      const callAnswer = await calls.isCallAnswer(accountId, state.chatType, state.chatId, await calls.getDefaultCallAnswer());
      return { level, callAnswer };
    };

    // One call at a time and one connection: one capture process. Audio and video are only passed on; never stored or logged.
    let capture: { callId: string; handle: MediaStream } | null = null;
    let lastCall: CallState | null = null;
    let sessionSeq = 0;
    /** The built-in call voice service. It is set after the call tools exist; the watcher can report a change before that. */
    let voice: VoiceService | null = null;
    const stopCapture = (callId: string | null): void => {
      if (!capture || (callId !== null && capture.callId !== callId)) return;
      capture.handle.stop();
      capture = null;
    };
    const stream: CallStreamServer = new CallStreamServer({
      port: CALL_CONFIG.streamPort,
      isActive: (callId) => watcher.current.callId === callId && watcher.current.phase === 'active',
      onSession: (callId, hello) => {
        stopCapture(null);
        const seq = ++sessionSeq;
        if (!hello) return;
        void (async () => {
          const deviceId = await calls.getCaptureDevice().catch(() => null);
          // The connection can close, or a new one can start, while the setting is read.
          if (seq !== sessionSeq) return;
          // A null device is a valid capture without audio (video only): no failure row.
          capture = { callId, handle: media.startStream({
            deviceId, fps: hello.videoFps ?? 0, processName: CALL_CONFIG.mediaProcessName,
            windowClasses: CALL_CONFIG.mediaWindowClasses,
            onFrame: (frame) => {
              if (frame.kind === 'audio') stream.pushAudio(callId, frame.pcm, frame.sampleRate);
              else if (frame.kind === 'video') stream.pushVideo(callId, frame.jpeg);
              else deps.onFailure(`official_line_call:media:${frame.code}`);
            },
          }) };
        })();
      },
      onLog: (entry) => {
        // The stream_close of a hang up is logged after the state is none: use the chat of the last call.
        const state = watcher.current.callId === entry.callId ? watcher.current : lastCall;
        const known = state?.callId === entry.callId;
        writeLog({ callId: entry.callId, chatType: known ? state.chatType : null, chatId: known ? state.chatId : null,
          action: entry.action, result: entry.result });
      },
    });
    const watcher = new CallWatcher({
      port: statePort,
      intervalMs: CALL_CONFIG.watchIntervalMs,
      // A direct call finds only direct chats, a group call only group and room chats. The name must be exactly equal. When more chats have the
      // name, the chat with the newest call event in the time window is taken (the database has it after the call-started line is synced).
      resolveChat: async (title, kind) => {
        try {
          const accountId = await deps.store.findPrimaryAdminAccountId();
          if (!accountId) return null;
          const same = await calls.listTargetsByExactName(accountId, title, kind);
          const candidates = await Promise.all(same.map(async (t) => ({ ...t,
            lastCallAt: same.length > 1 ? await calls.latestCallEventAt(accountId, t.chatType, t.chatId, CALL_CONFIG.callEventWindowMs) : null })));
          lookupFailing = false;
          return pickCallChat(candidates, Date.now(), CALL_CONFIG.callEventWindowMs);
        } catch (error) {
          if (!lookupFailing) deps.onFailure('official_line_call:chat_lookup_failed', error);
          lookupFailing = true;
          return null;
        }
      },
      onChange: (next, prev) => {
        if (prev.callId) lastCall = prev;
        if (prev.callId && prev.callId !== next.callId) stream.endCall(prev.callId);
        if (next.callId && prev.callId === next.callId && prev.camera !== next.camera && next.camera !== null) {
          stream.sendControl(next.callId, { type: 'camera', state: next.camera ? 'on' : 'off' });
        }
        // Gap: the event `call_incoming` for an Agent is not sent here. The target has no Agent event queue yet (external-agent-events.md).
        voice?.onCallChange(next, prev);
      },
      // `watcher.stop()` aborts the read in flight: that is not a failure of the watch.
      onError: (code) => { if (!stopping) deps.onFailure(`official_line_call:${code}`); },
    });
    watcher.start();
    void stream.start().catch((error: unknown) => { deps.onFailure('official_line_call:stream_unavailable', error); });

    const hiddenAsNone = async (state: CallState): Promise<CallState> => callVisible(await chatOf(state, await primaryAccountId())) ? state : NO_CALL;
    const tools = createCallTools({
      current: async () => {
        // After the stop the state cannot be read: the guard refuses before authorize and act.
        if (stopController.signal.aborted) return { state: NO_CALL, error: 'call_watch_unavailable' };
        // The state and its error are read together, before the first await.
        const state = watcher.current;
        const error = watcher.error;
        return { state: await hiddenAsNone(state), error };
      },
      authorize: async (action, state) => {
        const accountId = await primaryAccountId();
        // A failed check of the account fails closed for answer, stream and camera; decline and hang up do not need it.
        const verified = accountId ? await deps.isAccountVerified(accountId).catch(() => false) : false;
        const decision = decideCallAction({ action, chat: await chatOf(state, accountId), accountVerified: verified, agent: 'registered' });
        return decision.allowed ? null : decision.code;
      },
      act: async (action, _options, signal) => {
        const done = await actor.act(action, AbortSignal.any([signal, stopController.signal]));
        // Only codes are logged. After the action the state is read once more, and the answer waits for it.
        // An action that the stop aborted is not a failure of LINE: no row.
        // An action that the caller cancelled (the signal of the call tool) is no failure of LINE either.
        if (!done.ok && !stopController.signal.aborted && !signal.aborted) deps.onFailure(`official_line_call:action:${action}:${done.code}${done.cause ? `:${done.cause}` : ''}`);
        if (!stopController.signal.aborted) await watcher.refresh().catch(() => undefined);
        return done.ok ? { ok: true } : { ok: false, code: done.code };
      },
      openStream: (callId) => ({ url: stream.url(), token: stream.tokens.issue(callId) }),
      log: (entry) => {
        writeLog({ callId: entry.state.callId, chatType: entry.state.chatType, chatId: entry.state.chatId, action: entry.action,
          result: entry.result, principalId: entry.principalId });
      },
    });
    if (deps.voice) {
      voice = new VoiceService({
        tools, media, settings: calls, key: deps.voice.key, downloads: deps.voice.downloads, persona: deps.voice.persona,
        accountId: primaryAccountId, agent: deps.voice.agent, currentState: () => watcher.current, onFailure: deps.onFailure,
      });
    }
    return {
      tools,
      verifyVoiceModel: () => { voice?.verifyLocalModel(); },
      callActive: () => watcher.current.phase !== 'none',
      checkVoiceReady: () => voice?.checkReady() ?? Promise.resolve(null),
      stop: async () => {
        // The voice service stops first and its sessions end before the stream server and the capture stop.
        const stoppingVoice = voice;
        voice = null;
        await stoppingVoice?.stop().catch(() => undefined);
        stopController.abort();
        stopping = true;
        watcher.stop();
        await stream.shutdown().catch(() => undefined);
        sessionSeq += 1;
        stopCapture(null);
        // The log writes that the stop started (stream_close rows) end before the caller closes the database.
        while (pendingWrites.size > 0) await Promise.allSettled([...pendingWrites]);
      },
    };
  };

  /**
   * One chained step. `target` gives the wanted state when the step runs (not when it was queued), so two writes that queue their steps in the
   * opposite order of their database writes still end in the stored state.
   */
  const run = (target: () => Promise<boolean>): Promise<void> => {
    chain = chain.then(async () => {
      const on = await target();
      if (on && !running && !closed && !deps.isClosing()) running = start();
      else if (!on && running) {
        const current = running;
        running = null;
        await current.stop();
      }
    }).catch((error: unknown) => { deps.onFailure('official_line_call:apply_failed', error); });
    return chain;
  };

  /** The stored value of the enable setting. When the read fails, `fallback` is used and the failure is reported. */
  const stored = (fallback: boolean) => async (): Promise<boolean> =>
    calls.isCallEnabled().catch((error: unknown) => { deps.onFailure('official_line_call:setting_read_failed', error); return fallback; });

  return {
    get tools() { return running?.tools; },
    initialize: () => run(stored(false)),
    // The argument is the value that the caller wrote; the step reads the stored value when it runs and uses the argument only if that read fails.
    apply: (on) => run(stored(on)),
    shutdown: () => { closed = true; return run(async () => false); },
    verifyVoiceModel: () => { running?.verifyVoiceModel(); },
    callActive: () => running?.callActive() ?? false,
    checkVoiceReady: () => running?.checkVoiceReady() ?? Promise.resolve(null),
  };
}
