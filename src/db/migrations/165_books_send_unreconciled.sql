-- 165_books_send_unreconciled.sql
--
-- Books review: the owner can send a flagged row to QuickBooks without reconciling it in Curia, to finish it in
-- QuickBooks (ADR-101). `unreconciled` holds the open flag kinds the row had when it was sent that way; NULL for every
-- row approved as usual. The row is otherwise an ordinary approved row: posting, results and counts are unchanged.

-- Up Migration

ALTER TABLE books_batch_rows ADD COLUMN unreconciled TEXT[] NULL;

-- Down Migration

ALTER TABLE books_batch_rows DROP COLUMN unreconciled;
