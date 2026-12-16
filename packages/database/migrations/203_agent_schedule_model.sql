-- Agent schedule model (docs/architecture/agent-schedules.md, agent-cli-bridge.md).
-- agent_schedules.model: NULL = the default model of the provider. Claude takes an alias; Codex and AGY take a model ID.
-- A system message schedule (task type message) never has a model.
ALTER TABLE agent_schedules ADD COLUMN IF NOT EXISTS model text NULL;
ALTER TABLE agent_schedules DROP CONSTRAINT IF EXISTS agent_schedules_model_check;
ALTER TABLE agent_schedules ADD CONSTRAINT agent_schedules_model_check CHECK (
  model IS NULL OR (
    task->>'type' <> 'message'
    AND char_length(model) BETWEEN 1 AND 128
    AND (
      (provider = 'claude' AND model IN ('fable', 'opus', 'sonnet', 'haiku'))
      OR (provider IN ('codex', 'agy') AND model ~ '^[A-Za-z0-9._:/-]+$' AND lower(model) NOT IN ('fable', 'opus', 'sonnet', 'haiku'))
    )
  )
);

-- The Claude alias list gains fable. The CHECK of the chat Claude model is looked up by its definition (the name was made by the server),
-- dropped and made again. The Codex model CHECK refuses the new alias too.
DO $$
DECLARE
  target record;
  found record;
BEGIN
  FOR target IN
    SELECT c.relname AS table_name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema() AND c.relkind = 'r' AND c.relname IN ('agent_chat_settings', 'conversations')
      AND EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = current_schema() AND table_name = c.relname AND column_name = 'claude_model')
  LOOP
    FOR found IN
      SELECT con.conname FROM pg_constraint con
      WHERE con.conrelid = format('%I', target.table_name)::regclass AND con.contype = 'c'
        AND pg_get_constraintdef(con.oid) LIKE '%claude_model%'
    LOOP
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', target.table_name, found.conname);
    END LOOP;
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (claude_model IS NULL OR claude_model IN (''fable'', ''opus'', ''sonnet'', ''haiku''))',
      target.table_name, target.table_name || '_claude_model_check');

    FOR found IN
      SELECT con.conname FROM pg_constraint con
      WHERE con.conrelid = format('%I', target.table_name)::regclass AND con.contype = 'c'
        AND pg_get_constraintdef(con.oid) LIKE '%codex_model%'
    LOOP
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', target.table_name, found.conname);
    END LOOP;
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (codex_model IS NULL OR (char_length(codex_model) BETWEEN 1 AND 128 AND codex_model ~ ''^[A-Za-z0-9._:/-]+$'' AND lower(codex_model) NOT IN (''fable'', ''opus'', ''sonnet'', ''haiku'')))',
      target.table_name, target.table_name || '_codex_model_check');
  END LOOP;
END;
$$;

-- The diagnostic ipcAction values of the model requests join the list of the audit trigger.
-- This part reads the live definition and adds only the entries that are missing.
DO $$
DECLARE
  definition text := pg_get_functiondef('validate_operational_audit_insert()'::regprocedure);
  updated text := definition;
BEGIN
  IF position('''agentProviderModels''' IN updated) = 0 THEN
    -- Migration 202 put agentScheduleReorder after agentScheduleRunNow; the anchor is the entry that migration added, which is in the live list.
    updated := replace(updated, '''agentScheduleReorder'',', '''agentScheduleReorder'',''agentProviderModels'',''getProviderDefaultModels'',''setProviderDefaultModels'',');
    IF position('''agentProviderModels''' IN updated) = 0 THEN
      RAISE EXCEPTION 'ipcAction list of the audit trigger not found';
    END IF;
    EXECUTE updated;
  END IF;
END;
$$;
