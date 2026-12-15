-- Audit trigger: the audit action agent_call joins the action whitelist of the audit trigger. Each stage of an incoming Agent account call
-- (worker observed, worker gate drop, Main received, decision, answer result) is written as one observed row with this action. The stage
-- and the code are in the bounded diagnostic detail. The migration reads the live definition and adds only the entry that is missing.
-- No table, column or data changes.
DO $$
DECLARE
  definition text := pg_get_functiondef('validate_operational_audit_insert()'::regprocedure);
  updated text := definition;
BEGIN
  IF position('''agent_call''' IN updated) = 0 THEN
    updated := replace(updated, '''official_line_setting_change'',', '''official_line_setting_change'',''agent_call'',');
    IF position('''agent_call''' IN updated) = 0 THEN
      RAISE EXCEPTION 'action list of the audit trigger not found';
    END IF;
    EXECUTE updated;
  END IF;
END;
$$;
