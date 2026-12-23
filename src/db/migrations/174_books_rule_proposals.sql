-- Up Migration
-- Changes to the books rules the assistant proposes in a chat and the owner applies or discards (ADR-109), as
-- budget_rule_proposals does for the Household Budget (ADR-074).
CREATE TABLE books_rule_proposals (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id  text NOT NULL CHECK (char_length(conversation_id) BETWEEN 1 AND 200),
  changes          jsonb NOT NULL,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applied', 'discarded', 'replaced')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  decided_at       timestamptz
);
CREATE UNIQUE INDEX books_rule_proposals_pending_idx ON books_rule_proposals (conversation_id) WHERE status = 'pending';

-- Down Migration
DROP TABLE IF EXISTS books_rule_proposals;
