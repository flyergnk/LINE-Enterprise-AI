-- Agent account call (docs/architecture/agent-line-call.md): schema additions only. No existing row changes.
-- The settings agent_line_call_enabled and agent_line_default_call_answer are app_settings rows that the repository writes.
-- No IPC action name is added in this migration: the settings page of the Agent account call has no IPC action yet.

-- The call device id of an Agent account: base64 of 32 random bytes. Main creates it at the first answer and keeps it for the account.
ALTER TABLE line_accounts ADD COLUMN call_device_id text NULL
  CHECK (call_device_id IS NULL OR call_device_id ~ '^[A-Za-z0-9+/]{43}=$');

-- The route of a call log row: the official LINE client (UIA) or the linejs call of an Agent account.
ALTER TABLE official_line_call_log ADD COLUMN channel text NOT NULL DEFAULT 'official_ui'
  CHECK (channel IN ('official_ui', 'linejs'));
