-- Audit trigger: the audit action mcp_cancelled joins the action whitelist of the audit trigger. An MCP request that the client cancelled after
-- the tool body started has an unknown outcome and is written as one observed row with this action, not as runtime_error. The code and the call
-- label are in the bounded diagnostic detail. The migration reads the live definition and adds only the entry that is missing.
-- No table, column or data changes.
DO $$
DECLARE
  definition text := pg_get_functiondef('validate_operational_audit_insert()'::regprocedure);
  updated text := definition;
BEGIN
  IF position('''mcp_cancelled''' IN updated) = 0 THEN
    updated := replace(updated, '''official_line_setting_change'',', '''official_line_setting_change'',''mcp_cancelled'',');
    IF position('''mcp_cancelled''' IN updated) = 0 THEN
      RAISE EXCEPTION 'action list of the audit trigger not found';
    END IF;
    EXECUTE updated;
  END IF;
END;
$$;
