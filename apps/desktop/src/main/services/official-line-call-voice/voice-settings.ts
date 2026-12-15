// Settings types and the OpenAI key item of the call voice service.
// The values are stored by OfficialLineCallRepository (app_settings, keys outside the app setting list).
// The key is stored by SecretStore as a named secret (DPAPI). It is never logged and never returned except to the OpenAI route.
import type { SecretStore } from '../secret-store.js';

export {
  DEFAULT_VOICE_SETTINGS, VOICE_ANSWER_DELAY_MAX_MS, VOICE_LOCAL_MODELS, VOICE_OPENAI_MODELS, VOICE_ROUTES,
  type OfficialLineCallVoiceSettings as VoiceSettings, type VoiceSettingName,
} from '@line-agent/database';

/** The principal that the voice service uses when it calls the call tools. It is written to the call log. */
export const VOICE_PRINCIPAL_ID = 'internal:voice';

/** Name of the named secret. The file is `named-openai-voice.bin` in the secrets folder. */
export const OPENAI_KEY_SECRET_NAME = 'openai-voice';

/** 20..512 printable ASCII characters, no space. */
export function isValidOpenAiKey(value: unknown): value is string {
  return typeof value === 'string' && /^[\x21-\x7e]{20,512}$/.test(value);
}

export class OpenAiVoiceKey {
  constructor(private readonly secrets: Pick<SecretStore, 'loadNamed' | 'saveNamed' | 'clearNamed'>) {}

  /** Saves the key. Returns false (and saves nothing) when the key is not valid. */
  async save(key: string): Promise<boolean> {
    if (!isValidOpenAiKey(key)) return false;
    await this.secrets.saveNamed(OPENAI_KEY_SECRET_NAME, key);
    return true;
  }

  /** The key, or null when none is saved or the stored value is not valid. Give it only to the OpenAI route. */
  async read(): Promise<string | null> {
    const key = await this.secrets.loadNamed(OPENAI_KEY_SECRET_NAME);
    return isValidOpenAiKey(key) ? key : null;
  }

  async remove(): Promise<void> {
    await this.secrets.clearNamed(OPENAI_KEY_SECRET_NAME);
  }

  async has(): Promise<boolean> {
    return (await this.read()) !== null;
  }
}
