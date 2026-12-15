import { z } from 'zod';

/**
 * Agent account call settings, desktop settings page (docs/architecture/agent-line-call.md). These schemas are for the renderer IPC only.
 * No MCP tool changes the switch. The answer rule is the permission `call.answer` of the Agent permission whitelist, not a setting of this page.
 * Every write result holds the state that Main read again after the write.
 */

const AgentCallAccountIdSchema = z.string().min(1).max(512);

export const AgentLineCallSettingsSchema = z.strictObject({
  /** The stored value of `agent_line_call_enabled`. */
  enabled: z.boolean(),
  /** The greeting that the Agent says after the route is ready (the stored value, or the default text). An empty string means no greeting. */
  greeting: z.string().max(200),
  /** True while the call service of the Agent account runs. */
  running: z.boolean(),
  /** True while a start or stop of the call service has not ended. */
  starting: z.boolean(),
  /** The bounded code of the last failed start or stop of the call service; null when there is none. */
  applyError: z.string().regex(/^[a-z0-9_:]{1,100}$/).nullable(),
});
export type AgentLineCallSettingsDto = z.infer<typeof AgentLineCallSettingsSchema>;

export const AgentLineCallGetSettingsRequestSchema = z.strictObject({ accountId: AgentCallAccountIdSchema });
export const AgentLineCallGetSettingsResultSchema = AgentLineCallSettingsSchema;

export const AgentLineCallSetEnabledRequestSchema = z.strictObject({ accountId: AgentCallAccountIdSchema, enabled: z.boolean() });
export const AgentLineCallSetEnabledResultSchema = AgentLineCallSettingsSchema;

export const AgentLineCallSetGreetingRequestSchema = z.strictObject({ accountId: AgentCallAccountIdSchema, greeting: z.string().max(200) });
export const AgentLineCallSetGreetingResultSchema = AgentLineCallSettingsSchema;
