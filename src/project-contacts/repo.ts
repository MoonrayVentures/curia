// repo.ts — contacts on projects, and the review of company email domains (ADR-103).

import type { Pool } from 'pg';
import { isNonOrgDomain } from '../contacts/non-org-domains.js';
import type { ContactService } from '../contacts/contact-service.js';
import { isLookupDomain } from './homepage.js';
import type { Suggestion, SuggestedFrom } from './suggest-names.js';

export const CONTACT_ROLES = ['client', 'prospect', 'partner', 'investor', 'advisor', 'vendor', 'team'] as const;
export type ContactRole = (typeof CONTACT_ROLES)[number];
export const isContactRole = (value: unknown): value is ContactRole => (CONTACT_ROLES as readonly unknown[]).includes(value);

export class ProjectContactError extends Error {
  constructor(readonly code: 'invalid' | 'not_found', message: string) { super(message); }
}

export interface ProjectContact {
  contactId: string; name: string; organization: string | null; email: string | null;
  role: ContactRole | null; source: 'manual' | 'domain';
}

export interface DomainRow {
  domain: string; people: number; names: string[];
  suggestedName: string | null; suggestedFrom: SuggestedFrom | null;
  organization: string | null; projectId: string | null; reviewed: boolean;
}

export interface DomainDecision { domain: string; organization: string; projectId: string | null }

/** Every email domain of every person, other than the principal and the agents. */
const PEOPLE_BY_DOMAIN = `
  SELECT DISTINCT c.id AS contact_id, c.display_name, lower(split_part(e.address, '@', 2)) AS domain
  FROM contacts c
  JOIN LATERAL (
    SELECT i.channel_identifier AS address FROM contact_channel_identities i WHERE i.contact_id = c.id AND i.channel = 'email'
    UNION SELECT c.primary_email WHERE c.primary_email IS NOT NULL
  ) e ON true
  WHERE c.kind = 'person' AND c.system_role IS NULL AND position('@' in e.address) > 0`;

const isForeignKeyViolation = (err: unknown): boolean => (err as { code?: string } | null)?.code === '23503';

export class ProjectContactsRepo {
  constructor(private readonly pool: Pool, private readonly contacts: Pick<ContactService, 'getContact' | 'updateContactFields'>) {}

  async forProject(projectId: string): Promise<ProjectContact[]> {
    const { rows } = await this.pool.query<{
      contact_id: string; display_name: string; organization: string | null; primary_email: string | null;
      role: ContactRole | null; source: 'manual' | 'domain';
    }>(
      `SELECT l.contact_id, c.display_name, c.organization, c.primary_email, l.role, l.source
       FROM project_contacts l JOIN contacts c ON c.id = l.contact_id
       WHERE l.project_id = $1 ORDER BY lower(c.display_name), c.id`,
      [projectId],
    );
    return rows.map(r => ({ contactId: r.contact_id, name: r.display_name, organization: r.organization, email: r.primary_email, role: r.role, source: r.source }));
  }

  /** Adding by hand also turns a domain-added link into a hand-added one, so a change of domain leaves it. */
  async add(projectId: string, contactId: string, role: ContactRole | null): Promise<void> {
    try {
      await this.pool.query(
        `INSERT INTO project_contacts (project_id, contact_id, role, source) VALUES ($1, $2, $3, 'manual')
         ON CONFLICT (project_id, contact_id) DO UPDATE SET role = COALESCE(EXCLUDED.role, project_contacts.role), source = 'manual'`,
        [projectId, contactId, role],
      );
    } catch (err) {
      if (isForeignKeyViolation(err)) throw new ProjectContactError('not_found', 'No such project or contact.');
      throw err;
    }
  }

  async setRole(projectId: string, contactId: string, role: ContactRole | null): Promise<void> {
    const { rowCount } = await this.pool.query(
      'UPDATE project_contacts SET role = $3 WHERE project_id = $1 AND contact_id = $2', [projectId, contactId, role]);
    if (!rowCount) throw new ProjectContactError('not_found', 'That contact is not on this project.');
  }

  async remove(projectId: string, contactId: string): Promise<void> {
    await this.pool.query('DELETE FROM project_contacts WHERE project_id = $1 AND contact_id = $2', [projectId, contactId]);
  }

  /** Company domains among the contacts, most people first. Personal and shared mail hosts are left out. */
  async domains(): Promise<DomainRow[]> {
    const { rows } = await this.pool.query<{
      domain: string; people: number; names: string[]; suggested_name: string | null; suggested_from: SuggestedFrom | null;
      organization: string | null; project_id: string | null; reviewed_at: Date | null;
    }>(
      `WITH people AS (${PEOPLE_BY_DOMAIN})
       SELECT p.domain, count(*)::int AS people, (array_agg(p.display_name ORDER BY lower(p.display_name)))[1:3] AS names,
              d.suggested_name, d.suggested_from, d.organization, d.project_id, d.reviewed_at
       FROM people p LEFT JOIN contact_domains d ON d.domain = p.domain
       GROUP BY p.domain, d.suggested_name, d.suggested_from, d.organization, d.project_id, d.reviewed_at
       ORDER BY count(*) DESC, p.domain`,
    );
    return rows
      .filter(r => isLookupDomain(r.domain) && !isNonOrgDomain(r.domain))
      .map(r => ({
        domain: r.domain, people: r.people, names: r.names, suggestedName: r.suggested_name, suggestedFrom: r.suggested_from,
        organization: r.organization, projectId: r.project_id, reviewed: r.reviewed_at !== null,
      }));
  }

  async saveSuggestions(suggestions: Suggestion[]): Promise<void> {
    for (const s of suggestions) {
      await this.pool.query(
        `INSERT INTO contact_domains (domain, suggested_name, suggested_from) VALUES ($1, $2, $3)
         ON CONFLICT (domain) DO UPDATE SET suggested_name = EXCLUDED.suggested_name, suggested_from = EXCLUDED.suggested_from`,
        [s.domain, s.name, s.from],
      );
    }
  }

  /**
   * Records the owner's decision for each domain. A contact's organization is filled only when it is
   * empty or still holds this domain's earlier name, so a name set by hand stays. Changing a domain's
   * project takes back the links the domain added to the old one.
   */
  async apply(decisions: DomainDecision[]): Promise<{ named: number; assigned: number }> {
    const known = new Map((await this.domains()).map(d => [d.domain, d]));
    let named = 0;
    let assigned = 0;
    for (const decision of decisions) {
      const row = known.get(decision.domain);
      if (!row) throw new ProjectContactError('not_found', `No contact has an address at ${decision.domain}.`);
      const organization = decision.organization.trim();
      if (organization === '' || organization.length > 200) {
        throw new ProjectContactError('invalid', `Give ${decision.domain} an organization name of 200 characters or fewer.`);
      }
      const { rows } = await this.pool.query<{ contact_id: string }>(
        `WITH people AS (${PEOPLE_BY_DOMAIN}) SELECT contact_id FROM people WHERE domain = $1`, [decision.domain]);
      const ids = rows.map(r => r.contact_id);
      try {
        await this.pool.query(
          `INSERT INTO contact_domains (domain, organization, project_id, reviewed_at) VALUES ($1, $2, $3, now())
           ON CONFLICT (domain) DO UPDATE SET organization = EXCLUDED.organization, project_id = EXCLUDED.project_id, reviewed_at = now()`,
          [decision.domain, organization, decision.projectId],
        );
      } catch (err) {
        if (isForeignKeyViolation(err)) throw new ProjectContactError('not_found', 'No such project.');
        throw err;
      }
      if (row.projectId && row.projectId !== decision.projectId) {
        await this.pool.query(
          `DELETE FROM project_contacts WHERE project_id = $1 AND source = 'domain' AND contact_id = ANY($2::uuid[])`,
          [row.projectId, ids]);
      }
      if (decision.projectId) {
        const { rowCount } = await this.pool.query(
          `INSERT INTO project_contacts (project_id, contact_id, source)
           SELECT $1, id, 'domain' FROM unnest($2::uuid[]) AS id
           ON CONFLICT (project_id, contact_id) DO NOTHING`,
          [decision.projectId, ids]);
        assigned += rowCount ?? 0;
      }
      for (const id of ids) {
        const contact = await this.contacts.getContact(id);
        if (!contact) continue;
        const current = contact.organization?.trim() ?? '';
        if (current === organization || (current !== '' && current !== row.organization)) continue;
        await this.contacts.updateContactFields(id, { organization });
        named += 1;
      }
    }
    return { named, assigned };
  }
}
