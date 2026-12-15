-- Agent schedules (docs/architecture/agent-schedules.md): audit whitelist for the run-now request.
-- The diagnostic ipcAction value agentScheduleRunNow joins the list of the audit trigger.
-- This migration reads the live definition and adds only the entry that is missing. No table, column or data changes.
DO $$
DECLARE
  definition text := pg_get_functiondef('validate_operational_audit_insert()'::regprocedure);
  updated text := definition;
BEGIN
  IF position('''agentScheduleRunNow''' IN updated) = 0 THEN
    -- Migration 199 put its name after officialLineControlListenVoice; the anchor is the entry that migration added, which is in the live list.
    updated := replace(updated, '''agentLineCallSetGreeting'',', '''agentLineCallSetGreeting'',''agentScheduleRunNow'',');
    IF position('''agentScheduleRunNow''' IN updated) = 0 THEN
      RAISE EXCEPTION 'ipcAction list of the audit trigger not found';
    END IF;
    EXECUTE updated;
  END IF;
END;
$$;
