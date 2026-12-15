-- Audit trigger: the audit action mcp_busy joins the action whitelist of the audit trigger. A lock timeout of an MCP call that stays after the
-- server-side retries is an expected busy result and is written as one observed row with this action, not as runtime_error.
-- The migration reads the live definition and adds only the entry that is missing. No table, column or data changes.
DO $$
DECLARE
  definition text := pg_get_functiondef('validate_operational_audit_insert()'::regprocedure);
  updated text := definition;
BEGIN
  IF position('''mcp_busy''' IN updated) = 0 THEN
    updated := replace(updated, '''official_line_setting_change'',', '''official_line_setting_change'',''mcp_busy'',');
    IF position('''mcp_busy''' IN updated) = 0 THEN
      RAISE EXCEPTION 'action list of the audit trigger not found';
    END IF;
    EXECUTE updated;
  END IF;
END;
$$;
