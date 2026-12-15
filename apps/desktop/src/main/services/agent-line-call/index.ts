// The only entry of the Agent account call module (docs/architecture/agent-line-call.md).
export { AGENT_CALL_RING_LIMIT_MS, AGENT_CALL_TRACE_LIMIT, AGENT_CALL_TRACE_WINDOW_MS, AgentCallService, type AgentCallServiceDeps, type AgentCallTrace, type LineCallTools } from './agent-call-service.js';
export { createAgentCallJobProvider, type AgentCallJobDeps } from './agent-call-job.js';
export type { AgentCallGateway, CallAnswerOutcome, CallChannel, CallMainPort, CallWorkerEvent } from './gateway-types.js';
export { createCodecFactoryLoader, OpusBridge, type LoadCodecFactory } from './opus-codec.js';
export { Uplink, UPLINK_MAX_QUEUE_MS } from './uplink.js';
