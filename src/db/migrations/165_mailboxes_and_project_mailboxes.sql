-- Up Migration
--
-- ADR-101: one registry of mailboxes, linked to projects (venture_nodes).
--
-- A mailbox is an address Curia can read, triage, draft in or send from. The row holds only non-secret identity and
-- capabilities; the Nylas grant stays in the vault under grant_secret_key (ADR-020). The three existing grant systems
-- (email_accounts, ceo_nylas_grant_id, phone_inbox_grant_*) become rows here over time; this migration only adds the
-- tables, so nothing reads them yet.

CREATE TABLE mailboxes (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Logical name, same shape as email_accounts.name because it can be embedded in vault keys.
  name             text NOT NULL CHECK (name ~ '^[a-z0-9][a-z0-9_-]*$'),
  -- NULL until known (a phone mailbox's address is optional today). Unique, case-insensitively, once set.
  address          text CHECK (address IS NULL OR (char_length(address) BETWEEN 3 AND 320 AND address = btrim(address))),
  provider         text NOT NULL DEFAULT 'nylas',
  -- 'principal': the owner's own mailbox (Curia reads, triages and drafts, never sends).
  -- 'agent': a mailbox Curia owns (the EA identity), the only kind it can send from.
  owner_kind       text NOT NULL CHECK (owner_kind IN ('principal', 'agent')),
  -- Name of the vault secret holding this mailbox's grant. Never the grant itself.
  grant_secret_key text NOT NULL CHECK (char_length(grant_secret_key) BETWEEN 1 AND 200),
  can_read         boolean NOT NULL DEFAULT true,
  can_triage       boolean NOT NULL DEFAULT true,
  can_draft        boolean NOT NULL DEFAULT true,
  can_send         boolean NOT NULL DEFAULT false,
  enabled          boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  -- A principal mailbox can never be made sendable, whatever a link says (ADR-101).
  CONSTRAINT mailboxes_principal_never_sends CHECK (owner_kind = 'agent' OR can_send = false),
  -- Sending and drafting need to read the thread first.
  CONSTRAINT mailboxes_send_needs_draft CHECK (can_send = false OR can_draft = true)
);
CREATE UNIQUE INDEX mailboxes_name_idx ON mailboxes (name);
CREATE UNIQUE INDEX mailboxes_address_idx ON mailboxes (lower(address));

-- Which projects a mailbox serves. Many to many, explicit per project: a project does not inherit its parent's
-- mailboxes (ADR-101).
CREATE TABLE project_mailboxes (
  project_id    uuid NOT NULL REFERENCES venture_nodes (id) ON DELETE CASCADE,
  mailbox_id    uuid NOT NULL REFERENCES mailboxes (id) ON DELETE CASCADE,
  -- The project that unassigned mail in this mailbox falls to. At most one per mailbox.
  is_default    boolean NOT NULL DEFAULT false,
  -- Who may answer this project's mail that arrives in this mailbox. 'triage': Curia sorts, labels and drafts for the
  -- owner and nothing answers the sender on its own. 'conversational': the coordinator replies, as on the EA's own
  -- inbox. The repository allows 'conversational' only on a mailbox that can send.
  inbound_handling text NOT NULL DEFAULT 'triage' CHECK (inbound_handling IN ('triage', 'conversational')),
  -- The mailbox replies and new mail go out from. NULL = this same mailbox. A principal mailbox never sends, so a
  -- project that watches the owner's Gmail and may send names the EA's mailbox here. If that mailbox is deleted the
  -- link falls back to this one (the repository first lowers send_mode to draft_only).
  reply_from_mailbox_id uuid REFERENCES mailboxes (id) ON DELETE SET NULL,
  -- What this project may do from the sending mailbox (reply_from_mailbox_id, else this mailbox). The effective mode
  -- is the strictest of this, the sender's can_send, the matching rule's send and the outbound gateway (see
  -- src/mailboxes/send-mode.ts).
  send_mode     text NOT NULL DEFAULT 'draft_only' CHECK (send_mode IN ('draft_only', 'ask', 'auto')),
  -- Routing hints (sender domains, keywords) the owner approved for this link.
  routing_hints jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(routing_hints) = 'object'),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, mailbox_id)
);
CREATE UNIQUE INDEX project_mailboxes_one_default_idx ON project_mailboxes (mailbox_id) WHERE is_default;
CREATE INDEX project_mailboxes_mailbox_idx ON project_mailboxes (mailbox_id);
CREATE INDEX project_mailboxes_reply_from_idx ON project_mailboxes (reply_from_mailbox_id) WHERE reply_from_mailbox_id IS NOT NULL;

-- Down Migration
DROP TABLE IF EXISTS project_mailboxes;
DROP TABLE IF EXISTS mailboxes;
