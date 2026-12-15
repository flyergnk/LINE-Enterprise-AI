// Types that join the worker gateway and the Agent account call module (docs/architecture/agent-line-call.md).
// They carry no audio data, no route and no credential.
import type { LineWorkerEvent } from '@line-agent/contracts';

/**
 * The Main end of the private port of one call (an Electron `MessagePortMain`, or a test double). It carries Opus packets (20 ms, 48 kHz,
 * mono) in both directions. A closed port ends the call.
 */
export interface CallMainPort {
  postMessage(packet: Uint8Array): void;
  on(event: 'message', listener: (event: { data: unknown }) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
  start(): void;
  close(): void;
}

/** One private channel for one call. `remote` goes to the worker in the transfer list; `local` stays in Main. */
export interface CallChannel { local: CallMainPort; remote: unknown }

/** The worker events of an Agent account call that the gateway passes on (the answer result is returned by `answerCall`). */
export type CallWorkerEvent = Extract<LineWorkerEvent, { type: 'callIncoming' | 'callCancelled' | 'callEnded' | 'callTrace' }>
  /** Made by the gateway of Main (not by the worker) when it refuses a worker call event. `code` is a fixed machine code. */
  | Readonly<{ type: 'callGatewayDrop'; accountId: string; callId: string; code: string }>;

export type CallAnswerOutcome = { ok: true; port: CallMainPort } | { ok: false; code: string };

/** The part of the worker gateway that the Agent account call module uses. */
export interface AgentCallGateway {
  onCallEvent(listener: (accountId: string, event: CallWorkerEvent) => void): () => void;
  /** Answers one incoming call. The result has the Main end of the call port, or the real code of the failure (`call_answer_failed:<cause>`). */
  answerCall(accountId: string, request: { callId: string; deviceId: string }, signal?: AbortSignal): Promise<CallAnswerOutcome>;
  hangUpCall(accountId: string, callId: string): void;
}
