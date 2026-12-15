// F9 通話狀態追蹤的假資料（nextCallState、suppressLeftCall、pickCallChat）。
// Target change: the fixtures come from LineBridge call-tools-data.ts. The call tool and permission cases stay in the later steps.
// RINGING, ACTIVE and NONE use CallState of this module (LineBridge used CallStateView of the MCP module).
import type { CallState } from '../call-types.js';

export const RINGING: CallState = { phase: 'ringing', callId: 'call-1', chatId: 'uA', title: 'Fake A', chatType: 'direct', media: 'voice', camera: false };
export const ACTIVE: CallState = { ...RINGING, phase: 'active' };
export const NONE: CallState = { phase: 'none', callId: null, chatId: null, title: null, chatType: null, media: null, camera: null };

export const NEXT_CALL_CASES = [
  { name: 'a new ringing call gets the new id', prev: 'none', newId: 'call-1',
    observed: { phase: 'ringing', title: 'Fake A', media: 'voice', camera: false }, chat: { chatType: 'direct', chatId: 'uA' }, expected: RINGING },
  { name: 'ringing to active keeps the id', prev: 'ringing', newId: 'call-9',
    observed: { phase: 'active', title: 'Fake A', media: 'voice', camera: false }, chat: { chatType: 'direct', chatId: 'uA' }, expected: ACTIVE },
  { name: 'another caller is another call', prev: 'ringing', newId: 'call-2',
    observed: { phase: 'ringing', title: 'Fake B', media: 'video', camera: false }, chat: null,
    expected: { phase: 'ringing', callId: 'call-2', chatId: null, title: 'Fake B', chatType: null, media: 'video', camera: false } },
  { name: 'the call ends', prev: 'active', newId: 'call-9', observed: { phase: 'none' }, chat: null, expected: NONE },
  { name: 'an answered 1:1 voice call without a name keeps the caller', prev: 'ringing', newId: 'call-9',
    observed: { phase: 'active', title: null, media: 'voice', camera: false }, chat: null, expected: ACTIVE },
  { name: 'a ringing call whose name could not be read has no chat', prev: 'none', newId: 'call-3',
    observed: { phase: 'ringing', title: null, media: 'voice', camera: false }, chat: null,
    expected: { phase: 'ringing', callId: 'call-3', chatId: null, title: null, chatType: null, media: 'voice', camera: false } },
  { name: 'an answered video call keeps the chat matched while ringing', prev: 'ringing', newId: 'call-9',
    observed: { phase: 'active', title: 'Fake A', media: 'video', camera: null }, chat: null,
    expected: { ...ACTIVE, media: 'video', camera: null } },
  { name: 'a name read later fills in the same call', prev: 'unnamed', newId: 'call-9',
    observed: { phase: 'ringing', title: 'Fake A', media: 'voice', camera: false }, chat: { chatType: 'direct', chatId: 'uA' },
    expected: { ...RINGING, callId: 'call-3' } },
  { name: 'a ringing call matched later keeps the id and fills in the chat', prev: 'ringingUnmatched', newId: 'call-9',
    observed: { phase: 'ringing', title: 'Fake A', media: 'voice', camera: false }, chat: { chatType: 'direct', chatId: 'uA' },
    expected: RINGING },
] as const;

/** 自己離開、群組通話還在進行：同名的 ringing 不是新的來電。 */
const VOICE_RING = { phase: 'ringing', title: 'Fake G', media: 'voice', camera: false } as const;
export const SUPPRESS_LEFT_CASES = [
  { name: 'active to ringing with the same name is our own leave', prev: 'activeG', observed: VOICE_RING, left: null,
    expected: { observed: { phase: 'none' }, left: 'Fake G' } },
  { name: 'the same group keeps ringing after we left', prev: 'none', observed: VOICE_RING, left: 'Fake G',
    expected: { observed: { phase: 'none' }, left: 'Fake G' } },
  { name: 'the group call ends', prev: 'none', observed: { phase: 'none' }, left: 'Fake G', expected: { observed: { phase: 'none' }, left: null } },
  { name: 'another group rings', prev: 'none', observed: { ...VOICE_RING, title: 'Fake H' }, left: 'Fake G',
    expected: { observed: { ...VOICE_RING, title: 'Fake H' }, left: null } },
  { name: 'a ringing call with no leave passes through', prev: 'none', observed: VOICE_RING, left: null,
    expected: { observed: VOICE_RING, left: null } },
] as const;

/** 同名聊天室：選最近（10 分鐘內）有通話事件、而且比其他都新的那一個。 */
const NOW = 1_800_000_000_000;
export const PICK_CALL_CHAT_CASES = [
  { name: 'a single candidate is the chat', candidates: [{ chatType: 'group', chatId: 'cA', lastCallAt: null }],
    expected: { chatType: 'group', chatId: 'cA' } },
  { name: 'the one with the newest recent call event', candidates: [{ chatType: 'group', chatId: 'cA', lastCallAt: NOW - 600_000 },
    { chatType: 'group', chatId: 'cB', lastCallAt: NOW - 5_000 }], expected: { chatType: 'group', chatId: 'cB' } },
  { name: 'call events too old do not count', candidates: [{ chatType: 'group', chatId: 'cA', lastCallAt: NOW - 700_000 },
    { chatType: 'group', chatId: 'cB', lastCallAt: null }], expected: null },
  { name: 'a tie is ambiguous', candidates: [{ chatType: 'group', chatId: 'cA', lastCallAt: NOW - 5_000 },
    { chatType: 'group', chatId: 'cB', lastCallAt: NOW - 5_000 }], expected: null },
  { name: 'no candidates', candidates: [], expected: null },
] as const;
export const PICK_NOW = NOW;
export const PICK_WINDOW_MS = 600_000;
