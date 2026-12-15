-- Friend whitelist scope (docs/features/friend-whitelist-scope/3-architecture.md): audit whitelist for the desktop add-user request.
-- The diagnostic ipcAction value grantAgentWhitelistUser joins the list of the audit trigger.
-- This migration reads the live definition and adds only the entry that is missing. No table, column or data changes.
DO $$
DECLARE
  definition text := pg_get_functiondef('validate_operational_audit_insert()'::regprocedure);
  updated text := definition;
BEGIN
  IF position('''grantAgentWhitelistUser''' IN updated) = 0 THEN
    -- Migration 192 put its names after officialLineControlTestCaptureDevice; the last of them is officialLineControlListenVoice.
    updated := replace(updated, '''officialLineControlListenVoice'',', '''officialLineControlListenVoice'',''grantAgentWhitelistUser'',');
    IF position('''grantAgentWhitelistUser''' IN updated) = 0 THEN
      RAISE EXCEPTION 'ipcAction list of the audit trigger not found';
    END IF;
  END IF;
  IF updated <> definition THEN
    EXECUTE updated;
  END IF;
END;
$$;
