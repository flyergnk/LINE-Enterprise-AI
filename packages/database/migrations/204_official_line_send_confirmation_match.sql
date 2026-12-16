-- Official LINE sent messages (docs/architecture/official-line-control.md, Log: the send mark).
-- official_line_sends is append-only (migration 188 triggers) and its row is written when the item ends, so the expectation of an item cannot
-- be a pending row of that table. It is a row of its own table, written before the UIA action of the item. No existing row or column changes.

-- One row per send item, written right before the UIA action. The external monitor ingest matches a stored message of the Primary Admin
-- account to the earliest fitting row that has no confirmation yet (own sender, same account and chat, same kind, same content_sha256 for a text).
-- content_sha256 is the SHA-256 (hex) of the text as the message list shows it after the send (mentions expanded). The text itself is never stored.
-- outcome stays NULL while the item runs or when the settle write was lost; the item result `sent` or `unknown` (or NULL) can match, `failed` cannot.
-- The row has no foreign key to the account or the job: it is history and outlives them.
CREATE TABLE official_line_send_expectations (
  send_id uuid PRIMARY KEY,
  account_id text NOT NULL,
  chat_type text NOT NULL CHECK (chat_type IN ('direct', 'group', 'room', 'community', 'thread')),
  chat_id text NOT NULL CHECK (chat_id <> ''),
  kind text NOT NULL CHECK (kind IN ('text', 'image', 'file')),
  content_sha256 text NULL CHECK (content_sha256 IS NULL OR content_sha256 ~ '^[0-9a-f]{64}$'),
  job_id text NULL CHECK (job_id IS NULL OR job_id <> ''),
  principal_id text NOT NULL CHECK (principal_id <> ''),
  origin text NOT NULL CHECK (origin IN ('internal_job', 'ui', 'external_client', 'acp_bot')),
  outcome text NULL CHECK (outcome IS NULL OR outcome IN ('sent', 'unknown', 'failed')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  settled_at timestamptz NULL,
  CONSTRAINT official_line_send_expectations_hash_check CHECK ((kind = 'text') = (content_sha256 IS NOT NULL))
);

-- The match looks for the earliest open row of one chat.
CREATE INDEX official_line_send_expectations_match_idx ON official_line_send_expectations (account_id, chat_type, chat_id, created_at);

-- The ingest writes the confirmation before the send log row of the item exists, so the confirmation points to the expectation row (it always
-- exists first), not to official_line_sends. The confirmation table has no rows when this migration runs.
ALTER TABLE official_line_send_confirmations DROP CONSTRAINT IF EXISTS official_line_send_confirmations_send_id_fkey;
ALTER TABLE official_line_send_confirmations ADD CONSTRAINT official_line_send_confirmations_expectation_fkey
  FOREIGN KEY (send_id) REFERENCES official_line_send_expectations (send_id);
-- The readers of new messages and the read tools ask for one message id.
CREATE INDEX official_line_send_confirmations_message_idx ON official_line_send_confirmations (message_id);
