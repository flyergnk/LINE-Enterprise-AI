-- Agent schedules (docs/architecture/agent-schedules.md): display order of the schedule list and the audit whitelist for the reorder request.
-- display_order is the position of a schedule in the list. Existing rows are numbered by created_at, then schedule_id.
ALTER TABLE agent_schedules ADD COLUMN IF NOT EXISTS display_order integer;

UPDATE agent_schedules s SET display_order = numbered.position
FROM (SELECT schedule_id, ROW_NUMBER() OVER (ORDER BY created_at ASC, schedule_id ASC) AS position FROM agent_schedules) numbered
WHERE s.schedule_id = numbered.schedule_id AND s.display_order IS NULL;

-- A row inserted without a position gets 0 and sorts first, then by created_at. The repository create() writes max+1.
ALTER TABLE agent_schedules ALTER COLUMN display_order SET DEFAULT 0;
ALTER TABLE agent_schedules ALTER COLUMN display_order SET NOT NULL;

-- The diagnostic ipcAction value agentScheduleReorder joins the list of the audit trigger.
-- This part reads the live definition and adds only the entry that is missing.
DO $$
DECLARE
  definition text := pg_get_functiondef('validate_operational_audit_insert()'::regprocedure);
  updated text := definition;
BEGIN
  IF position('''agentScheduleReorder''' IN updated) = 0 THEN
    -- Migration 201 put agentScheduleRunNow after agentLineCallSetGreeting; the anchor is the entry that migration added, which is in the live list.
    updated := replace(updated, '''agentScheduleRunNow'',', '''agentScheduleRunNow'',''agentScheduleReorder'',');
    IF position('''agentScheduleReorder''' IN updated) = 0 THEN
      RAISE EXCEPTION 'ipcAction list of the audit trigger not found';
    END IF;
    EXECUTE updated;
  END IF;
END;
$$;
