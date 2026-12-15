// F9 通話狀態追蹤：斷言輸入 → 輸出。
// Target: these cases come from LineBridge call-tools.test.ts (nextCallState, suppressLeftCall, pickCallChat). The call tool and permission cases stay in the later steps.
import { describe, expect, it } from 'vitest';
import { nextCallState, NO_CALL, pickCallChat, suppressLeftCall, type CallState, type ObservedCall, type ResolvedChat } from './index.js';
import { ACTIVE, NEXT_CALL_CASES, PICK_CALL_CHAT_CASES, PICK_NOW, PICK_WINDOW_MS, RINGING, SUPPRESS_LEFT_CASES } from './test-fixtures/call-watcher-data.js';

describe('nextCallState', () => {
  const prevOf: Record<string, CallState> = { none: NO_CALL, ringing: RINGING as CallState, active: ACTIVE as CallState,
    unnamed: { ...NO_CALL, phase: 'ringing', callId: 'call-3', media: 'voice', camera: false },
    ringingUnmatched: { ...(RINGING as CallState), chatId: null, chatType: null } };
  it.each(NEXT_CALL_CASES)('$name', ({ prev, observed, chat, newId, expected }) => {
    expect(nextCallState(prevOf[prev] ?? NO_CALL, observed as ObservedCall, chat as ResolvedChat, newId)).toEqual(expected);
  });
});

describe('suppressLeftCall', () => {
  const prevOf: Record<string, CallState> = { none: NO_CALL,
    activeG: { phase: 'active', callId: 'call-g', chatId: null, title: 'Fake G', chatType: null, media: 'voice', camera: false } };
  it.each(SUPPRESS_LEFT_CASES)('$name', ({ prev, observed, left, expected }) => {
    expect(suppressLeftCall(prevOf[prev] ?? NO_CALL, observed as ObservedCall, left)).toEqual(expected);
  });
});

describe('pickCallChat', () => {
  it.each(PICK_CALL_CHAT_CASES)('$name', ({ candidates, expected }) => {
    expect(pickCallChat(candidates as Parameters<typeof pickCallChat>[0], PICK_NOW, PICK_WINDOW_MS)).toEqual(expected);
  });
});
