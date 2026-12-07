-- Up Migration

-- Images pasted into the email signature. Rows are keyed by content hash and never
-- deleted: mail already sent keeps pointing at the image it was sent with.
CREATE TABLE signature_images (
  sha256       text PRIMARY KEY CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content_type text NOT NULL CHECK (content_type IN ('image/gif', 'image/png', 'image/jpeg')),
  data         bytea NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
