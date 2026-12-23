-- Up Migration

-- One attempt to post one approved books row to QuickBooks (ADR-109, as expense_sends is for expense reports, ADR-077).
-- It is saved before QuickBooks is called, so a crash can never leave an entry in QuickBooks that Curia does not know it
-- tried to make. sending: asked, no answer recorded. unclear: no usable answer, to be checked in QuickBooks. posted: made.
-- A refused write is deleted (nothing was made) and the row's result says why. The request id is the row's own, so a later
-- attempt for the same row carries the same one, and QuickBooks can recognise it if the first did arrive.
CREATE TABLE books_row_sends (
  batch_id        text NOT NULL,
  row_id          text NOT NULL,
  request_id      text NOT NULL UNIQUE CHECK (request_id ~ '^[A-Za-z0-9._-]{1,50}$'),
  entity          text NOT NULL CHECK (entity IN ('Purchase', 'Deposit', 'Transfer')),
  payload         jsonb NOT NULL,
  status          text NOT NULL DEFAULT 'sending' CHECK (status IN ('sending', 'unclear', 'posted')),
  company_id      text,                              -- the QuickBooks company it was sent to
  qbo_id          text,
  problem         text,
  attempted_at    timestamptz NOT NULL DEFAULT now(),
  checked_at      timestamptz,
  PRIMARY KEY (batch_id, row_id),
  FOREIGN KEY (batch_id, row_id) REFERENCES books_batch_rows (batch_id, row_id) ON DELETE CASCADE,
  CHECK (status <> 'posted' OR qbo_id IS NOT NULL)
);

-- Down Migration
DROP TABLE IF EXISTS books_row_sends;
