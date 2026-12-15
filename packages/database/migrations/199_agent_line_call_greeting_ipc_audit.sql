-- Agent account call (docs/architecture/agent-line-call.md): audit whitelist for the greeting setting request.
-- The diagnostic ipcAction value agentLineCallSetGreeting joins the list of the audit trigger.
-- This migration reads the live definition and adds only the entry that is missing. No table, column or data changes.
DO $$
DECLARE
  definition text := pg_get_functiondef('validate_operational_audit_insert()'::regprocedure);
  updated text := definition;
BEGIN
  IF position('''agentLineCallSetGreeting''' IN updated) = 0 THEN
    -- Migration 195 put its names after officialLineControlListenVoice; the anchor is that entry, which is in the live list.
    updated := replace(updated, '''officialLineControlListenVoice'',', '''officialLineControlListenVoice'',''agentLineCallSetGreeting'',');
    IF position('''agentLineCallSetGreeting''' IN updated) = 0 THEN
      RAISE EXCEPTION 'ipcAction list of the audit trigger not found';
    END IF;
    EXECUTE updated;
  END IF;
END;
$$;
