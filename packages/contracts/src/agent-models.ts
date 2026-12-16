import { z } from 'zod';
import { AgentProviderSchema, type AgentProvider } from './agent.js';

/**
 * Claude model aliases. One list for the chat `/model` command, the schedule model, the provider default model and the model list service.
 * The Claude CLI resolves an alias to the latest model of that class.
 */
export const CLAUDE_MODEL_ALIASES = ['fable', 'opus', 'sonnet', 'haiku'] as const;
export const ClaudeModelAliasSchema = z.enum(CLAUDE_MODEL_ALIASES);
export type ClaudeModelAlias = z.infer<typeof ClaudeModelAliasSchema>;
export const isClaudeModelAlias = (value: string): value is ClaudeModelAlias => (CLAUDE_MODEL_ALIASES as readonly string[]).includes(value);

/** A Codex or AGY model ID: 1 to 128 characters of letters, digits and `. _ : / -`. A Claude alias is not a model ID. */
export const PROVIDER_MODEL_ID_MAX_LENGTH = 128;
export const PROVIDER_MODEL_ID_PATTERN = /^[A-Za-z0-9._:/-]+$/;
export function isValidProviderModelId(value: string): boolean {
  const model = value.trim();
  if (model.length < 1 || model.length > PROVIDER_MODEL_ID_MAX_LENGTH) return false;
  if (isClaudeModelAlias(model.toLowerCase())) return false;
  return PROVIDER_MODEL_ID_PATTERN.test(model);
}

/** True when `model` is valid for `provider`: a Claude alias for claude, a model ID for codex and agy. */
export function isValidModelForProvider(provider: AgentProvider, model: string): boolean {
  return provider === 'claude' ? isClaudeModelAlias(model) : isValidProviderModelId(model);
}

/** A model value of one provider as a nullable field: null is the default. The provider decides the format. */
export function providerModelError(provider: AgentProvider, model: string | null | undefined): string | null {
  if (model === null || model === undefined) return null;
  if (isValidModelForProvider(provider, model)) return null;
  return provider === 'claude' ? 'The Claude model must be fable, opus, sonnet or haiku' : 'The model ID is not valid';
}

/** The default model of each provider (app setting `provider_default_models`). null = the CLI default. */
export const PROVIDER_DEFAULT_MODELS_SETTING_KEY = 'provider_default_models';
const NullableModelSchema = <T extends z.ZodType<string>>(schema: T) => schema.nullable();
export const ProviderDefaultModelsSchema = z.strictObject({
  claude: NullableModelSchema(ClaudeModelAliasSchema),
  codex: NullableModelSchema(z.string().refine(isValidProviderModelId, 'The model ID is not valid')),
  agy: NullableModelSchema(z.string().refine(isValidProviderModelId, 'The model ID is not valid')),
});
export type ProviderDefaultModels = z.infer<typeof ProviderDefaultModelsSchema>;
export const EMPTY_PROVIDER_DEFAULT_MODELS: ProviderDefaultModels = { claude: null, codex: null, agy: null };

/** One entry of a provider model list: `id` goes to the CLI, `name` is the label. */
export const ProviderModelOptionSchema = z.strictObject({ id: z.string().min(1).max(PROVIDER_MODEL_ID_MAX_LENGTH), name: z.string().min(1).max(200) });
export type ProviderModelOption = z.infer<typeof ProviderModelOptionSchema>;
export const ProviderModelsRequestSchema = z.strictObject({ provider: AgentProviderSchema, refresh: z.boolean() });
export const ProviderModelsResultSchema = z.strictObject({ provider: AgentProviderSchema, models: z.array(ProviderModelOptionSchema).max(500) });
export type ProviderModelsResult = z.infer<typeof ProviderModelsResultSchema>;

/** Error codes of the model list service. */
export const PROVIDER_MODEL_LIST_ERROR_CODES = ['model_list_unavailable', 'model_list_timeout', 'model_list_bad_output'] as const;
export type ProviderModelListErrorCode = (typeof PROVIDER_MODEL_LIST_ERROR_CODES)[number];

/**
 * The model of one run, per turn and by the provider that really runs the turn:
 * the job's own model (schedule model, chat `/model`), then the provider default, then nothing (CLI default).
 * `jobModel` must be the model of the provider that was planned; a failover to another provider passes `jobModelProvider` so that it is dropped.
 */
export function resolveRunModel(input: {
  runProvider: AgentProvider; jobModel: string | null | undefined; jobModelProvider: AgentProvider | null | undefined;
  defaults: ProviderDefaultModels | null | undefined;
}): string | undefined {
  if (input.jobModel && (input.jobModelProvider === undefined || input.jobModelProvider === null || input.jobModelProvider === input.runProvider)) return input.jobModel;
  return input.defaults?.[input.runProvider] ?? undefined;
}
