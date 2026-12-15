-- Official LINE call (port of LineBridge F9, migrations 002, 003 and 004): the call answer setting of each chat and the call log.
-- The default call answer (official_line_default_call_answer) is an app_settings row that the repository writes. This file adds no
-- app_settings row. Additions only: no existing table, column or row changes.

-- One row per chat that has its own call answer. allowed = true: the chat can be answered. allowed = false: the chat cannot be answered.
-- A chat without a row uses the default call answer. The row of an account goes with the account.
CREATE TABLE official_line_call_answer (
  account_id text NOT NULL REFERENCES line_accounts(account_id) ON DELETE CASCADE,
  chat_type text NOT NULL CHECK (chat_type IN ('direct', 'group', 'room', 'community', 'thread')),
  chat_id text NOT NULL CHECK (chat_id <> ''),
  allowed boolean NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, chat_type, chat_id)
);

-- One append-only row per call tool call and per stream connection. It stores no audio, no image, no message text and no chat title.
-- result is 'ok' or an error code, never free text (the CHECK uses the code pattern of official_line_sends.error_code). principal_id is the MCP principal of the caller (NULL when there is none).
-- The row has no foreign key to line_accounts: a log row is history and must outlive its account (an append-only row would also
-- block the delete of an account).
CREATE TABLE official_line_call_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  account_id text NULL,
  call_id text NULL,
  chat_type text NULL CHECK (chat_type IS NULL OR chat_type IN ('direct', 'group', 'room', 'community', 'thread')),
  chat_id text NULL,
  action text NOT NULL CHECK (action IN ('get_state', 'answer', 'decline', 'hang_up', 'set_camera', 'open_stream', 'stream_connect', 'stream_close')),
  result text NOT NULL CHECK (char_length(result) <= 324 AND result ~ '^[a-z][a-z0-9_]{0,63}(:[A-Za-z0-9_]{1,64}){0,4}$'),
  principal_id text NULL
);

CREATE INDEX official_line_call_log_at_idx ON official_line_call_log (at);

-- The log only takes new rows. The function official_line_reject_mutation() comes from migration 188.
CREATE TRIGGER official_line_call_log_append_only
BEFORE UPDATE OR DELETE ON official_line_call_log
FOR EACH ROW EXECUTE FUNCTION official_line_reject_mutation();

CREATE TRIGGER official_line_call_log_no_truncate
BEFORE TRUNCATE ON official_line_call_log
FOR EACH STATEMENT EXECUTE FUNCTION official_line_reject_mutation();
