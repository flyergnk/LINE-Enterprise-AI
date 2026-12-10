-- Hermes provider（PLAN.md「Hermes provider 接入計畫」階段①；範本為 176_agy_provider.sql 的 AGY 做法）。
-- 十二張表的 provider CHECK 加入值 'hermes'。約束名稱沿用 PostgreSQL 建立欄位 CHECK 時命名的形式（<table>_<column>_check）；
-- 176 之後沒有 migration 再改過這些約束名，177～179 只改過審計觸發函數。
-- 帳號來源（agent_account_sources）維持只有 claude 與 codex：Hermes 沒有帳號來源（改用專用本機 profile，不需要登入），
-- 因此 contracts 的 AgentCliProviderSchema 也不加 hermes。
-- 審計觸發函數的 diagnostic provider 白名單同樣加入 'hermes'。不改任何資料列。
ALTER TABLE agent_chat_settings DROP CONSTRAINT agent_chat_settings_default_provider_check;
ALTER TABLE agent_chat_settings ADD CONSTRAINT agent_chat_settings_default_provider_check
  CHECK (default_provider IS NULL OR default_provider IN ('codex', 'claude', 'agy', 'hermes'));
ALTER TABLE agent_jobs DROP CONSTRAINT agent_jobs_provider_check;
ALTER TABLE agent_jobs ADD CONSTRAINT agent_jobs_provider_check CHECK (provider IN ('codex', 'claude', 'agy', 'hermes'));
ALTER TABLE agent_schedules DROP CONSTRAINT agent_schedules_provider_check;
ALTER TABLE agent_schedules ADD CONSTRAINT agent_schedules_provider_check CHECK (provider IN ('codex', 'claude', 'agy', 'hermes'));
ALTER TABLE agent_session_routes DROP CONSTRAINT agent_session_routes_previous_provider_check;
ALTER TABLE agent_session_routes ADD CONSTRAINT agent_session_routes_previous_provider_check
  CHECK (previous_provider IS NULL OR previous_provider IN ('claude', 'codex', 'agy', 'hermes'));
ALTER TABLE agent_session_routes DROP CONSTRAINT agent_session_routes_provider_check;
ALTER TABLE agent_session_routes ADD CONSTRAINT agent_session_routes_provider_check CHECK (provider IN ('claude', 'codex', 'agy', 'hermes'));
ALTER TABLE agent_sessions DROP CONSTRAINT agent_sessions_provider_check;
ALTER TABLE agent_sessions ADD CONSTRAINT agent_sessions_provider_check CHECK (provider IN ('codex', 'claude', 'agy', 'hermes'));
ALTER TABLE agent_task_sessions DROP CONSTRAINT agent_task_sessions_provider_check;
ALTER TABLE agent_task_sessions ADD CONSTRAINT agent_task_sessions_provider_check CHECK (provider IN ('codex', 'claude', 'agy', 'hermes'));
ALTER TABLE agent_tasks DROP CONSTRAINT agent_tasks_provider_check;
ALTER TABLE agent_tasks ADD CONSTRAINT agent_tasks_provider_check CHECK (provider IN ('codex', 'claude', 'agy', 'hermes'));
ALTER TABLE conversation_messages DROP CONSTRAINT conversation_messages_provider_override_check;
ALTER TABLE conversation_messages ADD CONSTRAINT conversation_messages_provider_override_check CHECK (provider_override IN ('codex', 'claude', 'agy', 'hermes'));
ALTER TABLE conversations DROP CONSTRAINT conversations_default_provider_check;
ALTER TABLE conversations ADD CONSTRAINT conversations_default_provider_check CHECK (default_provider IN ('codex', 'claude', 'agy', 'hermes'));
ALTER TABLE message_routes DROP CONSTRAINT message_routes_provider_check;
ALTER TABLE message_routes ADD CONSTRAINT message_routes_provider_check CHECK (provider IN ('codex', 'claude', 'agy', 'hermes'));
ALTER TABLE provider_quota_state DROP CONSTRAINT provider_quota_state_provider_check;
ALTER TABLE provider_quota_state ADD CONSTRAINT provider_quota_state_provider_check CHECK (provider IN ('claude', 'codex', 'agy', 'hermes'));

-- 審計觸發函數：diagnostic provider 白名單。讀取目前函數定義、改一行、以同名與相同觸發綁定重新建立函數。
-- 找不到該行時 check 會失敗。177～179 只改過 reason code／action 白名單，provider 這一行仍是 176 後的狀態。
DO $$
DECLARE
  definition text;
  changed text;
BEGIN
  SELECT pg_get_functiondef('validate_operational_audit_insert()'::regprocedure) INTO definition;
  changed := replace(definition, $old$->>'provider' NOT IN ('codex','claude','agy'), true)$old$, $new$->>'provider' NOT IN ('codex','claude','agy','hermes'), true)$new$);
  IF changed = definition THEN
    RAISE EXCEPTION 'diagnostic provider whitelist line not found';
  END IF;
  EXECUTE changed;
END
$$;