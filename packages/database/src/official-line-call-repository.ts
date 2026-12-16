import type { Pool } from 'pg';
import { CLAUDE_MODEL_ALIASES, type ChatType } from '@line-agent/contracts';
import { PEER_CONTACT_JOIN } from './name-resolution.js';
import {
  CALL_AGENT_MODEL_KEY, AGENT_LINE_CALL_ENABLED_KEY, AGENT_LINE_CALL_GREETING_KEY, OFFICIAL_LINE_CALL_CAPTURE_DEVICE_KEY, OFFICIAL_LINE_CALL_ENABLED_KEY, OFFICIAL_LINE_CALL_VOICE_ANSWER_DELAY_KEY, OFFICIAL_LINE_CALL_VOICE_LOCAL_MODEL_KEY,
  OFFICIAL_LINE_CALL_VOICE_OPENAI_MODEL_KEY, OFFICIAL_LINE_CALL_VOICE_OUTPUT_DEVICE_KEY, OFFICIAL_LINE_CALL_VOICE_ROUTE_KEY,
  OFFICIAL_LINE_CALL_VOICE_TTS_VOICE_KEY, OFFICIAL_LINE_CALL_VOICE_WHISPER_BACKEND_KEY, OFFICIAL_LINE_DEFAULT_CALL_ANSWER_KEY,
} from './settings-repository.js';

export const AGENT_CALL_GREETING_MAX_CHARS = 200;
export const DEFAULT_AGENT_CALL_GREETING = '您好，我是助理，請說。';

/** Replaces each control character and line break with a space, collapses spaces, trims and cuts to 200 characters. */
export function cleanAgentCallGreeting(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f-\u009f]|\p{Zl}|\p{Zp}/gu, ' ').replace(/ {2,}/g, ' ').trim().slice(0, AGENT_CALL_GREETING_MAX_CHARS).trim();
}

/**
 * Persistence of official LINE call (port of the LineBridge CallRepository): the call answer of each chat, the default call answer and the
 * call log. A chat is identified by account_id + chat_type + chat_id. The log stores no audio, no image, no message text and no chat title.
 * Time values that cross this interface are milliseconds since the Unix epoch (numbers); the database stores timestamptz.
 * Only the desktop UI changes the call answer. The MCP tools have no tool that changes it.
 */

export const OFFICIAL_LINE_CALL_LOG_ACTIONS = ['get_state', 'answer', 'decline', 'hang_up', 'set_camera', 'open_stream', 'stream_connect', 'stream_close'] as const;
export type OfficialLineCallLogAction = typeof OFFICIAL_LINE_CALL_LOG_ACTIONS[number];

export interface OfficialLineCallLogRecord {
  accountId: string | null;
  callId: string | null;
  chatType: string | null;
  chatId: string | null;
  action: OfficialLineCallLogAction;
  /** 'ok' or an error code. No content. */
  result: string;
  /** The MCP principal of the caller. Null when there is none. */
  principalId?: string | null;
  /** The route of the call: the official LINE client (default) or the linejs call of an Agent account. */
  channel?: OfficialLineCallLogChannel;
}
export const OFFICIAL_LINE_CALL_LOG_CHANNELS = ['official_ui', 'linejs'] as const;
export type OfficialLineCallLogChannel = typeof OFFICIAL_LINE_CALL_LOG_CHANNELS[number];

export interface OfficialLineCallLogRow extends OfficialLineCallLogRecord {
  id: number;
  /** Milliseconds since the Unix epoch. */
  at: number;
  principalId: string | null;
}

interface CallLogDbRow {
  id: string | number;
  at_ms: string | number;
  account_id: string | null;
  call_id: string | null;
  chat_type: string | null;
  chat_id: string | null;
  action: string;
  result: string;
  principal_id: string | null;
}

export class OfficialLineCallRepository {
  constructor(private readonly pool: Pool) {}

  /** The call answer of one chat: true = can answer, false = cannot answer, null = no row (the default applies). */
  async getCallAnswer(accountId: string, chatType: string, chatId: string): Promise<boolean | null> {
    const result = await this.pool.query<{ allowed: boolean }>(
      'SELECT allowed FROM official_line_call_answer WHERE account_id = $1 AND chat_type = $2 AND chat_id = $3', [accountId, chatType, chatId]);
    const row = result.rows[0];
    return row ? row.allowed === true : null;
  }

  /** Whether the chat can be answered: the answer of the chat, or defaultOn when the chat has no row. */
  async isCallAnswer(accountId: string, chatType: string, chatId: string, defaultOn: boolean): Promise<boolean> {
    return (await this.getCallAnswer(accountId, chatType, chatId)) ?? defaultOn;
  }

  /** Sets the call answer of one chat (desktop UI only). null removes the row, so the chat uses the default again. */
  async setCallAnswer(accountId: string, chatType: string, chatId: string, on: boolean | null): Promise<void> {
    if (on === null) {
      await this.pool.query(
        'DELETE FROM official_line_call_answer WHERE account_id = $1 AND chat_type = $2 AND chat_id = $3', [accountId, chatType, chatId]);
      return;
    }
    await this.pool.query(
      `INSERT INTO official_line_call_answer (account_id, chat_type, chat_id, allowed) VALUES ($1, $2, $3, $4)
       ON CONFLICT (account_id, chat_type, chat_id) DO UPDATE SET allowed = EXCLUDED.allowed, updated_at = now()`,
      [accountId, chatType, chatId, on]);
  }

  /** The chats of one account that have their own call answer (for the list of the UI). */
  async listCallAnswer(accountId: string): Promise<{ chatType: string; chatId: string; on: boolean }[]> {
    const result = await this.pool.query<{ chat_type: string; chat_id: string; allowed: boolean }>(
      'SELECT chat_type, chat_id, allowed FROM official_line_call_answer WHERE account_id = $1 ORDER BY chat_type, chat_id', [accountId]);
    return result.rows.map((row) => ({ chatType: row.chat_type, chatId: row.chat_id, on: row.allowed === true }));
  }

  /** The default call answer. A missing row means false. Only the stored value true means true. */
  async getDefaultCallAnswer(): Promise<boolean> {
    const result = await this.pool.query<{ value: unknown }>('SELECT value FROM app_settings WHERE key = $1', [OFFICIAL_LINE_DEFAULT_CALL_ANSWER_KEY]);
    return result.rows[0]?.value === true;
  }

  async setDefaultCallAnswer(on: boolean): Promise<void> {
    await this.pool.query(
      'INSERT INTO app_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()',
      [OFFICIAL_LINE_DEFAULT_CALL_ANSWER_KEY, JSON.stringify(on)]);
  }

  /** Whether the call feature is on. A missing row means false. Only the stored value true means true. */
  async isCallEnabled(): Promise<boolean> {
    const result = await this.pool.query<{ value: unknown }>('SELECT value FROM app_settings WHERE key = $1', [OFFICIAL_LINE_CALL_ENABLED_KEY]);
    return result.rows[0]?.value === true;
  }

  async setCallEnabled(on: boolean): Promise<void> {
    await this.pool.query(
      'INSERT INTO app_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()',
      [OFFICIAL_LINE_CALL_ENABLED_KEY, JSON.stringify(on === true)]);
  }

  /** The id of the capture device. null when no row exists or the stored value is not a non-empty string. */
  async getCaptureDevice(): Promise<string | null> {
    const result = await this.pool.query<{ value: unknown }>('SELECT value FROM app_settings WHERE key = $1', [OFFICIAL_LINE_CALL_CAPTURE_DEVICE_KEY]);
    const value = result.rows[0]?.value;
    return typeof value === 'string' && value.length > 0 ? value : null;
  }

  /** Sets the capture device. null removes the row. */
  async setCaptureDevice(id: string | null): Promise<void> {
    if (id === null || id.length === 0) {
      await this.pool.query('DELETE FROM app_settings WHERE key = $1', [OFFICIAL_LINE_CALL_CAPTURE_DEVICE_KEY]);
      return;
    }
    await this.pool.query(
      'INSERT INTO app_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()',
      [OFFICIAL_LINE_CALL_CAPTURE_DEVICE_KEY, JSON.stringify(id)]);
  }

  /**
   * The chats of one account whose title, peer nickname or peer display name is equal to `name` (port of listTargetsByExactName of LineBridge).
   * More chats are listed rather than fewer: the name that the LINE call window shows can be any of the three names, and an extra chat only
   * makes the permission check stricter. `kind` is the filter of the LineBridge resolveChat: direct = only direct chats; group = group or room.
   * `conversations.title` is NOT NULL with default '' ; an empty name matches nothing.
   */
  async listTargetsByExactName(accountId: string, name: string, kind: 'direct' | 'group' | null): Promise<{ chatType: ChatType; chatId: string }[]> {
    if (name.length === 0) return [];
    const result = await this.pool.query<{ chat_type: string; chat_id: string }>(
      `SELECT c.chat_type, c.chat_id
         FROM conversations c ${PEER_CONTACT_JOIN}
        WHERE c.account_id = $1 AND c.chat_id <> '__local_agent_room__'
          AND (c.title = $2 OR peer_contact.nickname = $2 OR peer_contact.display_name = $2)
          AND ($3::text IS NULL OR ($3 = 'direct' AND c.chat_type = 'direct') OR ($3 = 'group' AND c.chat_type IN ('group', 'room')))
        ORDER BY c.chat_type ASC, c.chat_id ASC`,
      [accountId, name, kind]);
    return result.rows.map((row) => ({ chatType: row.chat_type as ChatType, chatId: row.chat_id }));
  }

  /**
   * The time (ms since the Unix epoch) of the newest call event of one chat, or null. A call event is a stored message of kind 'event' whose
   * content.nativeContentType is 6 (for example the line of a started group call). Only events newer than `windowMs` milliseconds count.
   */
  async latestCallEventAt(accountId: string, chatType: string, chatId: string, windowMs: number): Promise<number | null> {
    const result = await this.pool.query<{ at_ms: string | number | null }>(
      `SELECT floor(extract(epoch FROM max(m.occurred_at)) * 1000) AS at_ms
         FROM messages m
        WHERE m.account_id = $1 AND m.chat_type = $2 AND m.chat_id = $3 AND m.kind = 'event'
          AND m.content->>'nativeContentType' = '6'
          AND m.occurred_at >= now() - ($4::double precision * interval '1 millisecond')`,
      [accountId, chatType, chatId, windowMs]);
    const at = result.rows[0]?.at_ms;
    return at === null || at === undefined ? null : Number(at);
  }

  async appendLog(record: OfficialLineCallLogRecord): Promise<void> {
    await this.pool.query(
      'INSERT INTO official_line_call_log (account_id, call_id, chat_type, chat_id, action, result, principal_id, channel) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [record.accountId, record.callId, record.chatType, record.chatId, record.action, record.result, record.principalId ?? null, record.channel ?? 'official_ui']);
  }

  // ---- Agent account call (docs/architecture/agent-line-call.md) ----

  /** Whether the Agent account call is on. A missing row means false. Only the stored value true means true. */
  async isAgentCallEnabled(): Promise<boolean> {
    const result = await this.pool.query<{ value: unknown }>('SELECT value FROM app_settings WHERE key = $1', [AGENT_LINE_CALL_ENABLED_KEY]);
    return result.rows[0]?.value === true;
  }

  async setAgentCallEnabled(on: boolean): Promise<void> {
    await this.pool.query(
      'INSERT INTO app_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()',
      [AGENT_LINE_CALL_ENABLED_KEY, JSON.stringify(on === true)]);
  }

  /** The greeting of the Agent account call. A missing row (or a stored value that is not a string) gives the default text; an empty string means no greeting. */
  async getAgentCallGreeting(): Promise<string> {
    const result = await this.pool.query<{ value: unknown }>('SELECT value FROM app_settings WHERE key = $1', [AGENT_LINE_CALL_GREETING_KEY]);
    const value = result.rows[0]?.value;
    return typeof value === 'string' ? cleanAgentCallGreeting(value) : DEFAULT_AGENT_CALL_GREETING;
  }

  /** Stores the greeting, trimmed and cut to 200 characters. An empty string is stored as it is (no greeting). */
  async setAgentCallGreeting(greeting: string): Promise<void> {
    await this.pool.query(
      'INSERT INTO app_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()',
      [AGENT_LINE_CALL_GREETING_KEY, JSON.stringify(cleanAgentCallGreeting(greeting))]);
  }

  /** Whether the account (an Agent account) has a stored direct chat with this peer MID. The direct chat id is the peer MID. */
  async hasDirectChat(accountId: string, peerMid: string): Promise<boolean> {
    const result = await this.pool.query(
      "SELECT 1 FROM conversations WHERE account_id = $1 AND chat_type = 'direct' AND chat_id = $2 LIMIT 1", [accountId, peerMid]);
    return (result.rowCount ?? 0) > 0;
  }

  /** The call device id of the account, or null when none was made yet. */
  async getCallDeviceId(accountId: string): Promise<string | null> {
    const result = await this.pool.query<{ call_device_id: string | null }>('SELECT call_device_id FROM line_accounts WHERE account_id = $1', [accountId]);
    return result.rows[0]?.call_device_id ?? null;
  }

  /**
   * Stores `candidate` as the call device id when the account has none, and gives the stored id (the old one when it exists).
   * Gives null when the account does not exist.
   */
  async ensureCallDeviceId(accountId: string, candidate: string): Promise<string | null> {
    await this.pool.query('UPDATE line_accounts SET call_device_id = $2 WHERE account_id = $1 AND call_device_id IS NULL', [accountId, candidate]);
    return this.getCallDeviceId(accountId);
  }

  /** The newest `limit` log rows of one account, newest first. */
  async listLog(accountId: string, limit: number): Promise<OfficialLineCallLogRow[]> {
    const result = await this.pool.query<CallLogDbRow>(
      `SELECT id, floor(extract(epoch FROM at) * 1000) AS at_ms, account_id, call_id, chat_type, chat_id, action, result, principal_id
         FROM official_line_call_log WHERE account_id = $1 ORDER BY id DESC LIMIT $2`, [accountId, limit]);
    return result.rows.flatMap((row) => (OFFICIAL_LINE_CALL_LOG_ACTIONS as readonly string[]).includes(row.action)
      ? [{ id: Number(row.id), at: Number(row.at_ms), accountId: row.account_id, callId: row.call_id, chatType: row.chat_type, chatId: row.chat_id,
          action: row.action as OfficialLineCallLogAction, result: row.result, principalId: row.principal_id }]
      : []);
  }

  /** The voice settings. Each value that is missing or not valid is the default. */
  async getVoiceSettings(): Promise<OfficialLineCallVoiceSettings> {
    const keys = Object.values(VOICE_KEYS);
    const result = await this.pool.query<{ key: string; value: unknown }>('SELECT key, value FROM app_settings WHERE key = ANY($1::text[])', [keys]);
    const stored = new Map(result.rows.map((row) => [row.key, row.value]));
    const pick = <K extends VoiceSettingName>(name: K): OfficialLineCallVoiceSettings[K] => {
      const value = stored.get(VOICE_KEYS[name]);
      return (isVoiceValue(name, value) ? value : DEFAULT_VOICE_SETTINGS[name]) as OfficialLineCallVoiceSettings[K];
    };
    return { route: pick('route'), answerDelayMs: pick('answerDelayMs'), outputDevice: pick('outputDevice'), openaiModel: pick('openaiModel'),
      localModel: pick('localModel'), ttsVoice: pick('ttsVoice'), whisperBackend: pick('whisperBackend'), callAgentModel: pick('callAgentModel') };
  }

  /** Writes one voice setting. A value that is not valid throws. `outputDevice` null and `callAgentModel` `default` remove the row. */
  async setVoiceSetting<K extends VoiceSettingName>(name: K, value: OfficialLineCallVoiceSettings[K]): Promise<void> {
    if ((name === 'outputDevice' && value === null) || (name === 'callAgentModel' && value === 'default')) {
      await this.pool.query('DELETE FROM app_settings WHERE key = $1', [VOICE_KEYS[name]]);
      return;
    }
    if (!isVoiceValue(name, value)) throw new Error(`Voice setting not valid: ${name}`);
    await this.pool.query(
      'INSERT INTO app_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()',
      [VOICE_KEYS[name], JSON.stringify(value)]);
  }
}

export const VOICE_ROUTES = ['off', 'openai', 'local'] as const;
export const VOICE_OPENAI_MODELS = ['gpt-realtime-2.1-mini', 'gpt-realtime-2.1'] as const;
export const VOICE_LOCAL_MODELS = ['small', 'medium', 'large-v3-turbo'] as const;
/** The computing of the local speech recognition: the GPU (NVIDIA CUDA) program or the CPU program. */
export const VOICE_WHISPER_BACKENDS = ['gpu', 'cpu'] as const;
export const VOICE_ANSWER_DELAY_MAX_MS = 30000;
/** The call Agent model: `default` (no row) means `haiku`; the others are the Claude aliases. */
export const VOICE_CALL_AGENT_MODELS = ['default', ...CLAUDE_MODEL_ALIASES] as const;

/** The voice settings of the call voice service. `outputDevice` null: not set. */
export interface OfficialLineCallVoiceSettings {
  route: typeof VOICE_ROUTES[number];
  answerDelayMs: number;
  outputDevice: string | null;
  openaiModel: typeof VOICE_OPENAI_MODELS[number];
  localModel: typeof VOICE_LOCAL_MODELS[number];
  /** A voice name, or `default`. */
  ttsVoice: string;
  /** `gpu` uses the CUDA program when it is installed; the CPU program otherwise. */
  whisperBackend: typeof VOICE_WHISPER_BACKENDS[number];
  /** The model of the call Agent turns (app setting `call_agent_model`). `default` is `haiku`. */
  callAgentModel: typeof VOICE_CALL_AGENT_MODELS[number];
}
export type VoiceSettingName = keyof OfficialLineCallVoiceSettings;

export const DEFAULT_VOICE_SETTINGS: OfficialLineCallVoiceSettings = Object.freeze({
  route: 'off', answerDelayMs: 5000, outputDevice: null, openaiModel: 'gpt-realtime-2.1-mini', localModel: 'small', ttsVoice: 'default', whisperBackend: 'gpu', callAgentModel: 'default',
});

const VOICE_KEYS: Record<VoiceSettingName, string> = {
  route: OFFICIAL_LINE_CALL_VOICE_ROUTE_KEY, answerDelayMs: OFFICIAL_LINE_CALL_VOICE_ANSWER_DELAY_KEY,
  outputDevice: OFFICIAL_LINE_CALL_VOICE_OUTPUT_DEVICE_KEY, openaiModel: OFFICIAL_LINE_CALL_VOICE_OPENAI_MODEL_KEY,
  localModel: OFFICIAL_LINE_CALL_VOICE_LOCAL_MODEL_KEY, ttsVoice: OFFICIAL_LINE_CALL_VOICE_TTS_VOICE_KEY,
  whisperBackend: OFFICIAL_LINE_CALL_VOICE_WHISPER_BACKEND_KEY, callAgentModel: CALL_AGENT_MODEL_KEY,
};

const VOICE_CONTROL_CHARS = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]');

function isVoiceValue(name: VoiceSettingName, value: unknown): boolean {
  switch (name) {
    case 'route': return (VOICE_ROUTES as readonly unknown[]).includes(value);
    case 'answerDelayMs': return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= VOICE_ANSWER_DELAY_MAX_MS;
    case 'openaiModel': return (VOICE_OPENAI_MODELS as readonly unknown[]).includes(value);
    case 'localModel': return (VOICE_LOCAL_MODELS as readonly unknown[]).includes(value);
    case 'whisperBackend': return (VOICE_WHISPER_BACKENDS as readonly unknown[]).includes(value);
    // `default` is accepted so that the write path can remove the row; a read gives `default` for a missing row.
    case 'callAgentModel': return (CLAUDE_MODEL_ALIASES as readonly unknown[]).includes(value) || value === 'default';
    // The same rule as isValidMediaName of the media client: 1 to 512 characters, no control characters.
    case 'outputDevice': case 'ttsVoice': return typeof value === 'string' && value.length >= 1 && value.length <= 512 && !VOICE_CONTROL_CHARS.test(value);
  }
}
