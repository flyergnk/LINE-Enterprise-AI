-- Official LINE control (docs/architecture/official-line-control.md): the per-chat levels, the approval requests and the send log of the
-- Agent operation of the official LINE client under the Primary Admin account.
-- The two settings (official_line_default_level, official_line_send_stopped) are app_settings rows that the repository writes. This file adds no
-- app_settings row. No existing table, column or row changes.

-- One row per chat that has its own level. A chat without a row uses the default level. The row of an account goes with the account.
CREATE TABLE official_line_chat_levels (
  account_id text NOT NULL REFERENCES line_accounts(account_id) ON DELETE CASCADE,
  chat_type text NOT NULL CHECK (chat_type IN ('direct', 'group', 'room', 'community', 'thread')),
  chat_id text NOT NULL CHECK (chat_id <> ''),
  level text NOT NULL CHECK (level IN ('hidden', 'read', 'confirm', 'auto')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, chat_type, chat_id)
);

-- One row per approval request. items holds the content that the desktop UI shows. It is NULL as soon as the row leaves 'pending'.
-- The row has no foreign key to line_accounts: a request is history and must outlive its account.
CREATE TABLE official_line_pending (
  pending_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id text NOT NULL,
  chat_type text NOT NULL CHECK (chat_type IN ('direct', 'group', 'room', 'community', 'thread')),
  chat_id text NOT NULL CHECK (chat_id <> ''),
  action text NOT NULL CHECK (action IN ('send', 'delete')),
  principal_id text NOT NULL CHECK (principal_id <> ''),
  origin text NOT NULL CHECK (origin IN ('internal_job', 'ui', 'external_client', 'acp_bot')),
  items jsonb NULL CHECK (items IS NULL OR jsonb_typeof(items) = 'array'),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'approved', 'rejected', 'expired', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  decided_at timestamptz NULL,
  CONSTRAINT official_line_pending_items_cleared_check CHECK (state = 'pending' OR items IS NULL),
  CONSTRAINT official_line_pending_decided_check CHECK ((state = 'pending') = (decided_at IS NULL)),
  CONSTRAINT official_line_pending_expiry_check CHECK (expires_at > created_at)
);

-- A row starts as 'pending'. A decision changes state from 'pending' to one other value, one time, and changes no other column except
-- items (to NULL, see the CHECK above) and decided_at. A row that has left 'pending' never changes again.
CREATE FUNCTION official_line_pending_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'pending' THEN
      RAISE EXCEPTION 'official_line_pending must start as pending';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.state <> 'pending' THEN
    RAISE EXCEPTION 'official_line_pending is final after a decision';
  END IF;
  IF NEW.state = 'pending' THEN
    RAISE EXCEPTION 'official_line_pending can only change by a decision';
  END IF;
  IF NEW.pending_id IS DISTINCT FROM OLD.pending_id OR NEW.account_id IS DISTINCT FROM OLD.account_id
    OR NEW.chat_type IS DISTINCT FROM OLD.chat_type OR NEW.chat_id IS DISTINCT FROM OLD.chat_id
    OR NEW.action IS DISTINCT FROM OLD.action OR NEW.principal_id IS DISTINCT FROM OLD.principal_id
    OR NEW.origin IS DISTINCT FROM OLD.origin OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
    RAISE EXCEPTION 'official_line_pending identity columns cannot change';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER official_line_pending_guard
BEFORE INSERT OR UPDATE ON official_line_pending
FOR EACH ROW EXECUTE FUNCTION official_line_pending_guard();

-- Rows that wait for a decision, oldest first.
CREATE INDEX official_line_pending_waiting_idx ON official_line_pending (created_at) WHERE state = 'pending';

-- One append-only row per item of a tool call (unique on call_id + item_index). It stores no message text and no file name or path.
-- error_code is 'code' or 'code:lower_code' (the code of the layer below). A lower code can have its own lower code, so the codes can chain
-- ('code:lower:lower'): at most four lower codes (the length limit is 64 + 4 x 65 = 324 characters).
-- target_message_id is the id of the message that a delete removes. An id is not message content.
-- The row has no foreign key to line_accounts: an append-only row would block the delete of an account.
CREATE TABLE official_line_sends (
  send_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  call_id uuid NOT NULL,
  item_index integer NOT NULL CHECK (item_index >= 0),
  account_id text NOT NULL,
  chat_type text NOT NULL CHECK (chat_type IN ('direct', 'group', 'room', 'community', 'thread')),
  chat_id text NOT NULL CHECK (chat_id <> ''),
  action text NOT NULL CHECK (action IN ('send', 'delete')),
  item_kind text NOT NULL CHECK (item_kind IN ('text', 'image', 'file', 'delete')),
  status text NOT NULL CHECK (status IN ('sent', 'failed', 'unknown', 'denied', 'rejected', 'expired', 'skipped')),
  error_code text NULL CHECK (error_code IS NULL OR (char_length(error_code) <= 324
    AND error_code ~ '^[a-z][a-z0-9_]{0,63}(:[A-Za-z0-9_]{1,64}){0,4}$')),
  principal_id text NOT NULL CHECK (principal_id <> ''),
  origin text NOT NULL CHECK (origin IN ('internal_job', 'ui', 'external_client', 'acp_bot')),
  target_message_id text NULL CHECK (target_message_id IS NULL OR (target_message_id <> '' AND char_length(target_message_id) <= 256)),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT official_line_sends_delete_kind_check CHECK ((action = 'delete') = (item_kind = 'delete')),
  CONSTRAINT official_line_sends_target_message_check CHECK (target_message_id IS NULL OR action = 'delete')
);

-- The delivery confirmation of a sent or unknown text item: the id of the message that the external monitor found. One row per send.
CREATE TABLE official_line_send_confirmations (
  send_id uuid PRIMARY KEY REFERENCES official_line_sends(send_id),
  message_id text NOT NULL CHECK (message_id <> '' AND char_length(message_id) <= 256),
  confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX official_line_sends_created_idx ON official_line_sends (created_at DESC, send_id DESC);
-- One row per item of a call: the repository inserts with ON CONFLICT DO NOTHING, so a second row of the same item makes no row.
CREATE UNIQUE INDEX official_line_sends_call_idx ON official_line_sends (call_id, item_index);

-- Both log tables only take new rows.
CREATE FUNCTION official_line_reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER official_line_sends_append_only
BEFORE UPDATE OR DELETE ON official_line_sends
FOR EACH ROW EXECUTE FUNCTION official_line_reject_mutation();

CREATE TRIGGER official_line_sends_no_truncate
BEFORE TRUNCATE ON official_line_sends
FOR EACH STATEMENT EXECUTE FUNCTION official_line_reject_mutation();

CREATE TRIGGER official_line_send_confirmations_append_only
BEFORE UPDATE OR DELETE ON official_line_send_confirmations
FOR EACH ROW EXECUTE FUNCTION official_line_reject_mutation();

CREATE TRIGGER official_line_send_confirmations_no_truncate
BEFORE TRUNCATE ON official_line_send_confirmations
FOR EACH STATEMENT EXECUTE FUNCTION official_line_reject_mutation();
