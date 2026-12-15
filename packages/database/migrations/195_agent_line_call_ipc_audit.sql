-- Agent account call (docs/architecture/agent-line-call.md): audit whitelist for the settings page requests.
-- The diagnostic ipcAction values agentLineCallGetSettings, agentLineCallSetEnabled, agentLineCallSetDefaultAnswer and agentLineCallSetChatAnswer
-- join the list of the audit trigger.
-- This migration reads the live definition and adds only the entries that are missing. No table, column or data changes.
DO $$
DECLARE
  definition text := pg_get_functiondef('validate_operational_audit_insert()'::regprocedure);
  updated text := definition;
  action text;
BEGIN
  FOREACH action IN ARRAY ARRAY['agentLineCallGetSettings', 'agentLineCallSetEnabled', 'agentLineCallSetDefaultAnswer', 'agentLineCallSetChatAnswer'] LOOP
    IF position('''' || action || '''' IN updated) = 0 THEN
      -- Migration 193 put its name after officialLineControlListenVoice; the anchor is that entry, which is in the live list.
      updated := replace(updated, '''officialLineControlListenVoice'',', '''officialLineControlListenVoice'',''' || action || ''',');
      IF position('''' || action || '''' IN updated) = 0 THEN
        RAISE EXCEPTION 'ipcAction list of the audit trigger not found';
      END IF;
    END IF;
  END LOOP;
  IF updated <> definition THEN
    EXECUTE updated;
  END IF;
END;
$$;
