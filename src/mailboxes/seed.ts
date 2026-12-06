// seed.ts — fills the mailbox registry from the three mailbox systems that already exist (ADR-102, phase 1b).
//
//   phone_inbox_grant_<id>   the owner's phone mailboxes: read and triage, never send.
//   email_accounts           mailboxes Curia owns (the EA): can send, answered by the coordinator, so not triaged.
//   ceo_nylas_grant_id       the owner's principal mailbox ceo-inbox drafts into: drafts only, not triaged here because it
//                            may be the same account as one of the phone mailboxes.
//
// Only names are read from the vault (SecretsService.list), never grant values. The one value read is a phone mailbox's
// address, which the phone already shows. Seeding adds what is missing and never changes a row that exists, so it is safe
// at every boot and never overrides what the owner set later.

import type { EmailAccountsRepo } from '../channels/email/email-accounts-repo.js';
import { emailAccountGrantSecretName } from '../channels/email/email-account-secrets.js';
import type { Logger } from '../logger.js';
import { PHONE_INBOX_ACCOUNT_IDS } from '../phone-inbox/phone-inbox-service.js';
import { MailboxError, type MailboxesRepo } from './mailboxes-repo.js';

export interface SeedSecrets {
  /** Secret names only. */
  list(): Promise<string[]>;
  get(name: string): Promise<string | null>;
}

export interface SeedResult {
  created: string[];
  skipped: string[];
}

export const CEO_INBOX_MAILBOX_NAME = 'ceo-inbox';
const CEO_GRANT_SECRET = 'ceo_nylas_grant_id';

export function phoneGrantSecretName(accountId: string): string {
  return `phone_inbox_grant_${accountId.replace('-', '_')}`;
}

export async function seedMailboxes(deps: {
  repo: MailboxesRepo;
  emailAccounts: Pick<EmailAccountsRepo, 'list'>;
  secrets: SeedSecrets;
  logger: Logger;
}): Promise<SeedResult> {
  const { repo, emailAccounts, secrets, logger } = deps;
  const result: SeedResult = { created: [], skipped: [] };
  const secretNames = new Set(await secrets.list());

  async function add(input: Parameters<MailboxesRepo['create']>[0]): Promise<void> {
    if (await repo.getByName(input.name)) return; // already there: left exactly as it is
    try {
      await repo.create(input);
      result.created.push(input.name);
    } catch (err) {
      // A duplicate address (the same account reached two ways) or a bad name must not stop the others.
      if (!(err instanceof MailboxError)) throw err;
      result.skipped.push(input.name);
      logger.warn({ mailbox: input.name, reason: err.message }, 'mailboxes: could not seed this mailbox, skipping it');
    }
  }

  for (const id of PHONE_INBOX_ACCOUNT_IDS) {
    const grantKey = phoneGrantSecretName(id);
    if (!secretNames.has(grantKey)) continue; // no grant, nothing to register
    const address = (await secrets.get(`phone_inbox_address_${id.replace('-', '_')}`))?.trim() || null;
    await add({ name: id, address, ownerKind: 'principal', grantSecretKey: grantKey, canDraft: false });
  }

  for (const account of await emailAccounts.list()) {
    await add({
      name: account.name,
      address: account.selfEmail,
      ownerKind: 'agent',
      grantSecretKey: emailAccountGrantSecretName(account.name),
      canTriage: false,
      canSend: true,
      enabled: account.enabled,
    });
  }

  if (secretNames.has(CEO_GRANT_SECRET)) {
    await add({ name: CEO_INBOX_MAILBOX_NAME, ownerKind: 'principal', grantSecretKey: CEO_GRANT_SECRET, canTriage: false });
  }

  if (result.created.length > 0) logger.info({ created: result.created }, 'mailboxes: registry seeded');
  return result;
}
