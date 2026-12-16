// Pure functions of the desktop settings page of the official LINE control (port of LineBridge `dashboard-ipc.ts` and `dashboard-model.ts`).
// They read no store and show no UI. The service (ui-service.ts) combines them with the repository and the approval broker.
import { effectiveLevel } from '../permissions/policy.js';
import type { OfficialLineChatType, OfficialLineLevel } from '../types.js';

/** One item of a pending card. A file item has the full path (the user must see which file is sent). */
export type PendingItemView = { kind: 'text'; text: string } | { kind: 'file'; path: string }
  | { kind: 'delete'; senderName: string | null; text: string } | { kind: 'unknown' };

/**
 * The items of a pending request (the `items` of the approval row) -> the items of the card. A value that is not an array gives one
 * `unknown` item. The shapes are the items of `official_line_send` (`text`, `file`) and the delete item `{ type: 'delete', messageId,
 * senderName, text }`; the message id is not shown. A shape that is not known gives `unknown`.
 * Port of LineBridge `pendingItemsView`.
 */
export function pendingItemsView(items: unknown): PendingItemView[] {
  if (!Array.isArray(items)) return [{ kind: 'unknown' }];
  return items.map((item: unknown): PendingItemView => {
    const record = typeof item === 'object' && item !== null ? item as Record<string, unknown> : null;
    if (record?.['type'] === 'text' && typeof record['text'] === 'string') return { kind: 'text', text: record['text'] };
    if (record?.['type'] === 'file' && typeof record['path'] === 'string') return { kind: 'file', path: record['path'] };
    if (record?.['type'] === 'delete' && typeof record['text'] === 'string'
      && (record['senderName'] === null || typeof record['senderName'] === 'string')) {
      return { kind: 'delete', senderName: record['senderName'], text: record['text'] };
    }
    return { kind: 'unknown' };
  });
}

/** A chat row as the page shows it. */
export interface UiChatRow {
  chatType: OfficialLineChatType;
  chatId: string;
  title: string;
  unreadCount: number;
  latestMessageAt: string | null;
  level: OfficialLineLevel;
  levelIsDefault: boolean;
  isAgentChat: boolean;
}

/** A stored chat (own level or null) -> the row of the page, with the default level applied. */
export function toUiChat(chat: { chatType: OfficialLineChatType; chatId: string; title: string; unreadCount: number; latestMessageAt: string | null;
  level: OfficialLineLevel | null; isAgentChat: boolean }, defaultLevel: OfficialLineLevel): UiChatRow {
  return { chatType: chat.chatType, chatId: chat.chatId, title: chat.title, unreadCount: chat.unreadCount, latestMessageAt: chat.latestMessageAt,
    level: effectiveLevel(chat.level, defaultLevel), levelIsDefault: chat.level === null, isAgentChat: chat.isAgentChat };
}

/**
 * The number of chats that a default level change reaches: chats with no level of their own that are not Agent chats
 * (an Agent chat is refused by every tool whatever its level is). LineBridge counts every chat with no level.
 */
export function countDefaultFollowers(chats: ReadonlyArray<{ level: OfficialLineLevel | null; isAgentChat: boolean }>): number {
  return chats.filter((chat) => chat.level === null && !chat.isAgentChat).length;
}

/** The kinds of setting change that write an operational audit row. */
export type SettingChange =
  | { kind: 'chat_level'; from: OfficialLineLevel | 'default'; to: OfficialLineLevel | 'default' }
  | { kind: 'default_level'; from: OfficialLineLevel; to: OfficialLineLevel }
  | { kind: 'send_stopped'; to: boolean }
  | { kind: 'call_enabled'; to: boolean }
  /** The capture device: only whether it is set or cleared (never the device id). */
  | { kind: 'capture_device'; to: 'set' | 'cleared' }
  | { kind: 'default_call_answer'; from: 'on' | 'off'; to: 'on' | 'off' }
  | { kind: 'chat_call_answer'; from: 'on' | 'off' | 'default'; to: 'on' | 'off' | 'default' }
  /** The call voice service. A device id, a voice name, a delay value and the key never enter the code; only the short names below. */
  | { kind: 'voice_route'; from: 'off' | 'openai' | 'local'; to: 'off' | 'openai' | 'local' }
  | { kind: 'voice_answer_delay' }
  | { kind: 'voice_output_device' }
  | { kind: 'voice_openai_model'; from: 'mini' | 'full'; to: 'mini' | 'full' }
  | { kind: 'voice_local_model'; from: 'small' | 'medium' | 'turbo'; to: 'small' | 'medium' | 'turbo' }
  | { kind: 'voice_tts_voice' }
  | { kind: 'voice_whisper_backend'; from: 'gpu' | 'cpu'; to: 'gpu' | 'cpu' }
  | { kind: 'voice_call_model'; from: 'default' | 'fable' | 'opus' | 'sonnet' | 'haiku'; to: 'default' | 'fable' | 'opus' | 'sonnet' | 'haiku' }
  | { kind: 'voice_key'; to: 'saved' | 'cleared' }
  /** `{ fail }` holds a short reason (`timeout`, `refused`, `hash`, `extract` or `other`); the other events have none. */
  | { kind: 'voice_download'; item: 'program' | 'cuda' | 'small' | 'medium' | 'turbo';
    event: 'started' | 'done' | 'cancelled' | 'removed' | { fail: string } };

/**
 * Pure function: the audit code of a setting change. It has letters, digits, `_` and `-` only, so the audit identity rule accepts it
 * (no word `token`, `password`, `secret`, `oauth`, `qr` or `pin`; fewer than 40 characters).
 * Examples: `chat_level-read-to-auto`, `default_level-read-to-hidden`, `send_stopped-on`, `call_enabled-on`, `capture_device-set`,
 * `default_call_answer-off-to-on`, `chat_call_answer-default-to-on`. It holds levels and switch states only (no chat id, no chat title, no device id).
 */
export function settingChangeCode(change: SettingChange): string {
  if (change.kind === 'send_stopped' || change.kind === 'call_enabled') return `${change.kind}-${change.to ? 'on' : 'off'}`;
  if (change.kind === 'capture_device' || change.kind === 'voice_key') return `${change.kind}-${change.to}`;
  if (change.kind === 'voice_answer_delay' || change.kind === 'voice_output_device' || change.kind === 'voice_tts_voice') return `${change.kind}-set`;
  if (change.kind === 'voice_download') {
    return typeof change.event === 'string' ? `${change.kind}-${change.item}-${change.event}` : `${change.kind}-${change.item}-fail-${change.event.fail}`;
  }
  return `${change.kind}-${change.from}-to-${change.to}`;
}

/** The ISO time of a filter value -> milliseconds since the epoch; null when it is not a time. */
export function filterTimeMs(value: string | undefined): number | null {
  if (value === undefined) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}
