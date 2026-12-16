import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CLAUDE_MODEL_ALIASES, isValidProviderModelId, type AgentProvider, type ProviderModelListErrorCode, type ProviderModelOption } from '@line-agent/contracts';

/** Failure of the model list: a fixed code and a short cause text (never a secret, never raw output). */
export class ProviderModelListError extends Error {
  constructor(readonly code: ProviderModelListErrorCode, readonly cause_: string) {
    super(`${code}: ${cause_}`);
    this.name = 'ProviderModelListError';
  }
}

export type AgyModelsResult =
  | { ok: true; models: ProviderModelOption[] }
  | { ok: false; code: ProviderModelListErrorCode; cause: string };

export interface ProviderModelListOptions {
  /** Runs `agy models` (30 s limit). */
  agyModels: () => Promise<AgyModelsResult>;
  /** Path of the Codex model cache. Default: `~/.codex/models_cache.json`. The file is only read. */
  codexCachePath?: string;
}

/** The Claude list has no CLI call: the shared alias list, with the alias as the label. */
export const CLAUDE_MODEL_OPTIONS: readonly ProviderModelOption[] = CLAUDE_MODEL_ALIASES.map((alias) => ({ id: alias, name: alias }));

/**
 * Parses `models_cache.json` of the Codex CLI: the models with `visibility: "list"`, sorted by `priority`, as `slug` and `display_name`.
 * Throws model_list_bad_output when the file has no `models` array or no listed model.
 */
export function parseCodexModelsCache(text: string): ProviderModelOption[] {
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new ProviderModelListError('model_list_bad_output', 'models_cache.json is not JSON'); }
  const models = typeof value === 'object' && value !== null ? (value as { models?: unknown }).models : undefined;
  if (!Array.isArray(models)) throw new ProviderModelListError('model_list_bad_output', 'models_cache.json has no models array');
  const listed: Array<{ priority: number; option: ProviderModelOption }> = [];
  for (const item of models) {
    if (typeof item !== 'object' || item === null) continue;
    const entry = item as { slug?: unknown; display_name?: unknown; visibility?: unknown; priority?: unknown };
    if (entry.visibility !== 'list' || typeof entry.slug !== 'string' || !isValidProviderModelId(entry.slug)) continue;
    const name = typeof entry.display_name === 'string' && entry.display_name.trim() !== '' ? entry.display_name.trim().slice(0, 200) : entry.slug;
    listed.push({ priority: typeof entry.priority === 'number' ? entry.priority : Number.MAX_SAFE_INTEGER, option: { id: entry.slug, name } });
  }
  if (listed.length === 0) throw new ProviderModelListError('model_list_bad_output', 'models_cache.json lists no model');
  return listed.sort((a, b) => a.priority - b.priority).map((entry) => entry.option);
}

/**
 * The model lists of the providers (docs/architecture/agent-schedules.md). One list for each provider is cached for the run of the app;
 * `refresh` reads it again. A failed read is not cached. The service never writes a provider file.
 */
export class ProviderModelListService {
  private readonly cache = new Map<AgentProvider, ProviderModelOption[]>();
  private readonly pending = new Map<AgentProvider, Promise<ProviderModelOption[]>>();

  constructor(private readonly options: ProviderModelListOptions) {}

  async list(provider: AgentProvider, refresh: boolean): Promise<ProviderModelOption[]> {
    if (provider === 'claude') return [...CLAUDE_MODEL_OPTIONS];
    if (!refresh) {
      const cached = this.cache.get(provider);
      if (cached) return cached;
    }
    // One read at a time for each provider: a second call (for example a refresh while the first read runs) shares it.
    const running = this.pending.get(provider);
    if (running) return running;
    const read = (provider === 'codex' ? this.readCodex() : this.readAgy())
      .then((models) => { this.cache.set(provider, models); return models; })
      .finally(() => { this.pending.delete(provider); });
    this.pending.set(provider, read);
    return read;
  }

  private async readCodex(): Promise<ProviderModelOption[]> {
    const path = this.options.codexCachePath ?? join(homedir(), '.codex', 'models_cache.json');
    let text: string;
    try { text = await readFile(path, 'utf8'); }
    catch { throw new ProviderModelListError('model_list_unavailable', 'models_cache.json cannot be read'); }
    return parseCodexModelsCache(text);
  }

  private async readAgy(): Promise<ProviderModelOption[]> {
    const result = await this.options.agyModels();
    if (!result.ok) throw new ProviderModelListError(result.code, result.cause);
    return result.models;
  }
}
