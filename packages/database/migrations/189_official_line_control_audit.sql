-- Official LINE control (docs/architecture/official-line-control.md): audit whitelist for the settings page.
-- The audit action official_line_setting_change (a change of a chat level, of the default level or of the stop switch) and the diagnostic
-- ipcAction values of the eleven officialLineControl* requests join the lists of the audit trigger.
-- This migration reads the live definition and adds only the entries that are missing. No table, column or data changes.
DO $$
DECLARE
  definition text := pg_get_functiondef('validate_operational_audit_insert()'::regprocedure);
  updated text := definition;
  ipc_actions text := '''officialLineControlGetState'',''officialLineControlCheckEnvironment'',''officialLineControlListChats'','
    || '''officialLineControlPreviewChatLevel'',''officialLineControlApplyChatLevel'',''officialLineControlPreviewDefaultLevel'','
    || '''officialLineControlApplyDefaultLevel'',''officialLineControlSetSendStopped'',''officialLineControlListPending'','
    || '''officialLineControlDecidePending'',''officialLineControlListSends'',';
BEGIN
  IF position('''official_line_setting_change''' IN updated) = 0 THEN
    updated := replace(updated, '''community_member_grant_change'',', '''community_member_grant_change'',''official_line_setting_change'',');
    IF position('''official_line_setting_change''' IN updated) = 0 THEN
      RAISE EXCEPTION 'action list of the audit trigger not found';
    END IF;
  END IF;
  IF position('''officialLineControlGetState''' IN updated) = 0 THEN
    updated := replace(updated, '''setAgentMcpServerChats'',', '''setAgentMcpServerChats'',' || ipc_actions);
    IF position('''officialLineControlGetState''' IN updated) = 0 THEN
      RAISE EXCEPTION 'ipcAction list of the audit trigger not found';
    END IF;
  END IF;
  IF updated <> definition THEN
    EXECUTE updated;
  END IF;
END;
$$;
