-- Up Migration
--
-- ADR-103: which contacts belong to which projects, and what the owner has confirmed about
-- each company email domain. Being on a project grants a contact no trust.

CREATE TABLE project_contacts (
  project_id uuid NOT NULL REFERENCES venture_nodes (id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES contacts (id) ON DELETE CASCADE,
  role       text CHECK (role IN ('client', 'prospect', 'partner', 'investor', 'advisor', 'vendor', 'team')),
  -- 'domain': added because the owner assigned the whole domain. 'manual': added by hand.
  source     text NOT NULL CHECK (source IN ('manual', 'domain')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, contact_id)
);
CREATE INDEX project_contacts_contact_idx ON project_contacts (contact_id);

CREATE TABLE contact_domains (
  domain         text PRIMARY KEY CHECK (domain = lower(domain)),
  suggested_name text,
  -- 'website': the home page settled it. 'model': the model knew it. 'address': read off the domain, unchecked.
  suggested_from text CHECK (suggested_from IN ('website', 'model', 'address')),
  -- Set when the owner applies the row.
  organization   text,
  project_id     uuid REFERENCES venture_nodes (id) ON DELETE SET NULL,
  reviewed_at    timestamptz
);
CREATE INDEX contact_domains_project_idx ON contact_domains (project_id) WHERE project_id IS NOT NULL;
