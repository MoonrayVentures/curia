-- Up Migration
-- One row per meeting the assistant was invited to and a notetaker was sent to (ADR-104).
-- The row is what stops a second bot for the same meeting and a second notes email after a restart.
CREATE TABLE meeting_notetakers (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- The assistant's mailbox whose calendar holds the invitation (email_accounts.name).
  account       text NOT NULL,
  event_id      text NOT NULL,
  title         text NOT NULL,
  meeting_link  text NOT NULL,
  starts_at     timestamptz NOT NULL,
  ends_at       timestamptz NOT NULL,
  -- NULL until Nylas has accepted the booking.
  notetaker_id  text,
  status        text NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'scheduled', 'done', 'failed', 'cancelled')),
  attempts      integer NOT NULL DEFAULT 0,
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX meeting_notetakers_event_idx ON meeting_notetakers (account, event_id, starts_at);
CREATE INDEX meeting_notetakers_open_idx ON meeting_notetakers (starts_at) WHERE status IN ('pending', 'scheduled');

-- Down Migration
DROP TABLE meeting_notetakers;
