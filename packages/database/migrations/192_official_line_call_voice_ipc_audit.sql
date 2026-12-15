-- Official LINE call voice service (docs/architecture/official-line-call-voice.md): audit whitelist for the voice settings of the official LINE settings page.
-- The diagnostic ipcAction values of the ten officialLineControl* voice requests join the list of the audit trigger.
-- The audit action official_line_setting_change is in the list already (migration 189).
-- This migration reads the live definition and adds only the entries that are missing. No table, column or data changes.
DO $$
DECLARE
  definition text := pg_get_functiondef('validate_operational_audit_insert()'::regprocedure);
  updated text := definition;
  ipc_actions text := '''officialLineControlGetVoiceSettings'',''officialLineControlSetVoiceSetting'',''officialLineControlSaveVoiceKey'','
    || '''officialLineControlClearVoiceKey'',''officialLineControlGetVoiceDownloads'',''officialLineControlStartVoiceDownload'','
    || '''officialLineControlCancelVoiceDownload'',''officialLineControlRemoveVoiceDownload'',''officialLineControlPlayVoiceTest'','
    || '''officialLineControlListenVoice'',';
BEGIN
  IF position('''officialLineControlGetVoiceSettings''' IN updated) = 0 THEN
    -- Migration 191 put its names directly after officialLineControlListSends; the last of them is officialLineControlTestCaptureDevice.
    updated := replace(updated, '''officialLineControlTestCaptureDevice'',', '''officialLineControlTestCaptureDevice'',' || ipc_actions);
    IF position('''officialLineControlGetVoiceSettings''' IN updated) = 0 THEN
      RAISE EXCEPTION 'ipcAction list of the audit trigger not found';
    END IF;
  END IF;
  IF updated <> definition THEN
    EXECUTE updated;
  END IF;
END;
$$;
