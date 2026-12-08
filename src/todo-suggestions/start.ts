// start.ts — builds the suggestion service from what boot already has (ADR-106).

import { NYLAS_REGIONS, type NylasRegion } from '../phone-inbox/nylas-mailbox.js';
import type { MailboxesRepo } from '../mailboxes/mailboxes-repo.js';
import type { MailAccess } from './mail-reader.js';
import type { SuggestionMailbox } from './repo.js';

export interface MailAccessDeps {
  secrets: { get(name: string): Promise<string | null> };
  /** The assistant's own mailboxes as boot resolved them (grant by account name). */
  accounts: Array<{ name: string; nylasGrantId: string }>;
  nylasApiKey: string | undefined;
  nylasApiUri: string | undefined;
}

/** Phone mailboxes use the vault's Nylas key and region, like the phone brief; the others use the instance's. */
export function mailAccess(deps: MailAccessDeps): (mailbox: SuggestionMailbox) => Promise<MailAccess | null> {
  return async mailbox => {
    const phone = mailbox.grantSecretKey.startsWith('phone_inbox_grant_');
    const grantId = deps.accounts.find(a => mailbox.ownerKind === 'agent' && a.name === mailbox.name)?.nylasGrantId
      ?? (await deps.secrets.get(mailbox.grantSecretKey))?.trim();
    let apiKey = deps.nylasApiKey;
    let apiUri = deps.nylasApiUri ?? NYLAS_REGIONS.us;
    if (phone) {
      apiKey = (await deps.secrets.get('nylas_api_key'))?.trim() || apiKey;
      const region = (await deps.secrets.get('nylas_region'))?.trim().toLowerCase();
      if (region && region in NYLAS_REGIONS) apiUri = NYLAS_REGIONS[region as NylasRegion];
    }
    return grantId && apiKey ? { apiKey, apiUri, grantId } : null;
  };
}

/** The project a mailbox's mail belongs to: its default link, or its only one. */
export function mailboxProject(mailboxes: Pick<MailboxesRepo, 'linksForMailbox'>): (mailboxId: string) => Promise<string | null> {
  return async mailboxId => {
    const links = await mailboxes.linksForMailbox(mailboxId);
    return (links.find(l => l.isDefault) ?? (links.length === 1 ? links[0] : undefined))?.projectId ?? null;
  };
}
