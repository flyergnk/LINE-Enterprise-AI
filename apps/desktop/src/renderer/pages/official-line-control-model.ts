// Pure functions of the official LINE control page (port of LineBridge `dashboard-model.ts` and `Records.tsx` helpers). No React, no API.
import type { OfficialLineCallAnswerListDto, OfficialLineChatDto, OfficialLineLevelDto, OfficialLineSendLogFilterDto } from '@line-agent/contracts';
import type { OfficialLineCopyKey } from '../../desktop-official-line-copy.js';

export const OFFICIAL_LINE_LEVEL_ORDER: readonly OfficialLineLevelDto[] = ['hidden', 'read', 'confirm', 'auto'];

export const LEVEL_TEXT: Record<OfficialLineLevelDto, OfficialLineCopyKey> = {
  hidden: 'levelHidden', read: 'levelRead', confirm: 'levelConfirm', auto: 'levelAuto',
};

/** The text that tells what a level lets the Agent do (shown in the change dialog). */
export const LEVEL_EFFECT_TEXT: Record<OfficialLineLevelDto, OfficialLineCopyKey> = {
  hidden: 'effectHidden', read: 'effectRead', confirm: 'effectConfirm', auto: 'effectAuto',
};

/** Two chats are the same chat when the type and the id are the same. */
export function chatKey(chat: { chatType: string; chatId: string }): string {
  return `${chat.chatType}\u0000${chat.chatId}`;
}

/** Chats whose title contains `query` (case ignored, white space around the query ignored). An empty query keeps every chat. The order does not change. */
export function filterChatsByName(chats: readonly OfficialLineChatDto[], query: string): OfficialLineChatDto[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [...chats];
  return chats.filter((chat) => chat.title.toLocaleLowerCase().includes(needle));
}

export const CHAT_KIND_FILTERS = ['all', 'direct', 'others'] as const;
export type ChatKindFilter = typeof CHAT_KIND_FILTERS[number];

/** Direct chats, or every chat that is not direct. The order does not change. */
export function filterChatsByKind(chats: readonly OfficialLineChatDto[], kind: ChatKindFilter): OfficialLineChatDto[] {
  if (kind === 'all') return [...chats];
  return chats.filter((chat) => (chat.chatType === 'direct') === (kind === 'direct'));
}

/** The list with the updated row in place of the old row of the same chat. The order does not change. */
export function replaceChat(chats: readonly OfficialLineChatDto[], updated: OfficialLineChatDto): OfficialLineChatDto[] {
  const key = chatKey(updated);
  return chats.map((chat) => (chatKey(chat) === key ? updated : chat));
}

/** The choice of the call answer select of one chat (port of LineBridge `CallAnswerSwitch`): `default` is no answer of its own. */
export type CallAnswerChoice = 'default' | 'on' | 'off';
export const callAnswerChoiceOf = (value: boolean | null): CallAnswerChoice => (value === null ? 'default' : value ? 'on' : 'off');
export const callAnswerValueOf = (choice: CallAnswerChoice): boolean | null => (choice === 'default' ? null : choice === 'on');

/** The chats that have their own call answer, by chat key. */
export function callAnswerSettings(list: OfficialLineCallAnswerListDto): Map<string, boolean> {
  return new Map(list.items.map((item) => [chatKey(item), item.on]));
}

/** Seconds that are left (rounded up, never below 0). */
export function remainingSeconds(expiresAt: number, now: number): number {
  return Math.max(0, Math.ceil((expiresAt - now) / 1000));
}

/** Seconds -> `m:ss`. */
export function countdownText(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, '0')}`;
}

/** The value of `<input type="date">` (local date YYYY-MM-DD) -> ISO time of 00:00 of that day; `dayOffset` 1 gives the next day (the end date is inclusive). */
export function localDayStart(value: string, dayOffset = 0): string | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return undefined;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + dayOffset).toISOString();
}

export interface SendLogFilterForm { fromDate: string; toDate: string; chat: string }
export const EMPTY_SEND_LOG_FILTER_FORM: SendLogFilterForm = { fromDate: '', toDate: '', chat: '' };

/** The form of the filter bar -> the request filter. An empty field is left out. */
export function sendLogFilterOf(form: SendLogFilterForm): OfficialLineSendLogFilterDto {
  const filter: OfficialLineSendLogFilterDto = {};
  const from = localDayStart(form.fromDate);
  const to = localDayStart(form.toDate, 1);
  if (from) filter.from = from;
  if (to) filter.to = to;
  if (form.chat.trim()) filter.chat = form.chat.trim();
  return filter;
}

export const SEND_STATUS_TEXT: Record<string, OfficialLineCopyKey> = {
  sent: 'statusSent', failed: 'statusFailed', unknown: 'statusUnknown', denied: 'statusDenied', rejected: 'statusRejected',
  expired: 'statusExpired', skipped: 'statusSkipped',
};
export const SEND_KIND_TEXT: Record<string, OfficialLineCopyKey> = { text: 'kindText', image: 'kindImage', file: 'kindFile', delete: 'kindDelete' };
export const SEND_ORIGIN_TEXT: Record<string, OfficialLineCopyKey> = {
  internal_job: 'originInternal', ui: 'originUi', external_client: 'originExternal', acp_bot: 'originAcp',
};

/** The text key of a decision failure; a code without a fixed text has none (the page shows the code). */
export const PENDING_ERROR_TEXT: Readonly<Record<string, OfficialLineCopyKey>> = {
  official_line_approval_not_pending: 'pendingNotFound',
  official_line_approval_expired: 'pendingExpired',
};
