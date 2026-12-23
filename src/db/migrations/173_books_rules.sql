-- Up Migration

-- The books rules (posting and month-end settings), kept as one YAML document the owner edits on the Books Rules tab,
-- the same as budget_rules. One row.
CREATE TABLE books_rules (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  yaml TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Down Migration
DROP TABLE IF EXISTS books_rules;
