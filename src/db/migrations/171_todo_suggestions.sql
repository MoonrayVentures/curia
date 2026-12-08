-- Up Migration
--
-- ADR-106: to-do suggestions read from other people's email, waiting for the owner's yes or no.

-- Per mailbox, off until the owner turns it on. Only mail received after that moment is read.
ALTER TABLE mailboxes ADD COLUMN suggest_todos boolean NOT NULL DEFAULT false;
-- Mail received up to this moment has been read.
ALTER TABLE mailboxes ADD COLUMN suggest_todos_read_to timestamptz;
-- Why the last read failed, shown to the owner; NULL when it worked.
ALTER TABLE mailboxes ADD COLUMN suggest_todos_problem text;

-- Messages already read, so none is paid for twice. Holds ids only, never any of the mail.
CREATE TABLE todo_suggestion_messages (
  mailbox_id uuid NOT NULL REFERENCES mailboxes (id) ON DELETE CASCADE,
  message_id text NOT NULL,
  read_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (mailbox_id, message_id)
);
CREATE INDEX todo_suggestion_messages_read_idx ON todo_suggestion_messages (mailbox_id, read_at);

CREATE TABLE todo_suggestions (
  -- The number the owner answers with ("add 3 and 5").
  number       integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  mailbox_id   uuid REFERENCES mailboxes (id) ON DELETE SET NULL,
  project_id   uuid REFERENCES venture_nodes (id) ON DELETE SET NULL,
  title        text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
  reason       text NOT NULL DEFAULT '' CHECK (char_length(reason) <= 300),
  due_on       date,
  from_address text NOT NULL,
  subject      text NOT NULL DEFAULT '',
  received_at  timestamptz NOT NULL,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'added', 'dismissed')),
  task_id      uuid REFERENCES tasks (id) ON DELETE SET NULL,
  -- When it was first listed in a summary email.
  announced_at timestamptz,
  decided_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX todo_suggestions_pending_idx ON todo_suggestions (number) WHERE status = 'pending';

-- Down Migration
DROP TABLE IF EXISTS todo_suggestions;
DROP TABLE IF EXISTS todo_suggestion_messages;
ALTER TABLE mailboxes DROP COLUMN IF EXISTS suggest_todos_problem;
ALTER TABLE mailboxes DROP COLUMN IF EXISTS suggest_todos_read_to;
ALTER TABLE mailboxes DROP COLUMN IF EXISTS suggest_todos;
