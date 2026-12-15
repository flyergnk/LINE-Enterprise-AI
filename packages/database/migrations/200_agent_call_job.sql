-- Agent account call job (docs/architecture/agent-line-call.md): schema additions only. No existing row changes.
-- agent_jobs.source_type gains 'call'. A call job is the permission and tool anchor of one Agent account voice call. It belongs to the Agent
-- account and to the direct chat of the caller (account_id, chat_type, chat_id), names its call by source_request_id (`call:<callId>`), has no
-- source message and no creation epoch, and is created in status 'running'. The queue never claims it.
ALTER TABLE agent_jobs DROP CONSTRAINT agent_jobs_source_type_check;
ALTER TABLE agent_jobs ADD CONSTRAINT agent_jobs_source_type_check CHECK (source_type IN ('line', 'ui', 'schedule', 'task', 'worker', 'call'));

ALTER TABLE agent_jobs DROP CONSTRAINT agent_jobs_source_shape_check;
ALTER TABLE agent_jobs ADD CONSTRAINT agent_jobs_source_shape_check CHECK (
  (source_type = 'line' AND source_message_id IS NOT NULL AND source_request_id IS NULL)
  OR (source_type IN ('ui', 'schedule', 'task', 'worker', 'call') AND source_message_id IS NULL AND source_request_id IS NOT NULL));

ALTER TABLE agent_jobs DROP CONSTRAINT agent_jobs_epoch_shape_check;
ALTER TABLE agent_jobs ADD CONSTRAINT agent_jobs_epoch_shape_check CHECK (
  (source_type = 'line' AND creation_epoch IS NOT NULL AND creation_epoch >= 0)
  OR (source_type IN ('ui', 'schedule', 'task', 'worker', 'call') AND creation_epoch IS NULL));

ALTER TABLE agent_jobs DROP CONSTRAINT agent_jobs_ui_account_less_check;
ALTER TABLE agent_jobs ADD CONSTRAINT agent_jobs_ui_account_less_check CHECK (
  (source_type IN ('ui', 'schedule', 'task', 'worker') AND account_id IS NULL AND chat_type IS NULL AND chat_id IS NULL)
  OR (source_type IN ('line', 'call') AND account_id IS NOT NULL AND chat_type IS NOT NULL AND chat_id IS NOT NULL));

-- A call job belongs to a 1:1 call: its chat is a direct chat.
ALTER TABLE agent_jobs ADD CONSTRAINT agent_jobs_call_direct_check CHECK (source_type <> 'call' OR chat_type = 'direct');

-- One call job for each call (the idempotency key of the open).
CREATE UNIQUE INDEX agent_jobs_call_source_idx ON agent_jobs (source_request_id) WHERE source_type = 'call';

-- A running call job must not block the text jobs of the same chat: the index of one running job for each chat leaves out call jobs.
DROP INDEX agent_jobs_one_running_chat_idx;
CREATE UNIQUE INDEX agent_jobs_one_running_chat_idx ON agent_jobs (account_id, chat_type, chat_id) WHERE status = 'running' AND source_type <> 'call';
