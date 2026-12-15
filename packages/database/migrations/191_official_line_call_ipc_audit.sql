-- Official LINE call (docs/architecture/official-line-call.md): audit whitelist for the call settings of the official LINE settings page.
-- The diagnostic ipcAction values of the ten officialLineControl* call requests join the list of the audit trigger.
-- The audit action official_line_setting_change is in the list already (migration 189).
-- This migration reads the live definition and adds only the entries that are missing. No table, column or data changes.
DO $$
DECLARE
  definition text := pg_get_functiondef('validate_operational_audit_insert()'::regprocedure);
  updated text := definition;
  ipc_actions text := '''officialLineControlGetCallSettings'',''officialLineControlSetCallEnabled'',''officialLineControlListCallAnswers'','
    || '''officialLineControlPreviewCallAnswer'',''officialLineControlApplyCallAnswer'',''officialLineControlPreviewDefaultCallAnswer'','
    || '''officialLineControlApplyDefaultCallAnswer'',''officialLineControlListCaptureDevices'',''officialLineControlApplyCaptureDevice'','
    || '''officialLineControlTestCaptureDevice'',';
BEGIN
  IF position('''officialLineControlGetCallSettings''' IN updated) = 0 THEN
    -- Migration 189 put its names directly after setAgentMcpServerChats; the last of them is officialLineControlListSends.
    updated := replace(updated, '''officialLineControlListSends'',', '''officialLineControlListSends'',' || ipc_actions);
    IF position('''officialLineControlGetCallSettings''' IN updated) = 0 THEN
      RAISE EXCEPTION 'ipcAction list of the audit trigger not found';
    END IF;
  END IF;
  IF updated <> definition THEN
    EXECUTE updated;
  END IF;
END;
$$;
