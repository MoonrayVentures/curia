import { describe, it, expect, vi } from 'vitest';
import { InboxTriageController } from '../../../src/inbox-triage/controller.js';
import { createSilentLogger } from '../../../src/logger.js';
import type { EventBus } from '../../../src/bus/bus.js';
import type { MailboxRow } from '../../../src/mailboxes/mailboxes-repo.js';

function mailbox(name: string, grantSecretKey: string, provider = 'nylas'): MailboxRow {
  return {
    id: name, name, address: null, provider, ownerKind: 'principal', grantSecretKey, canRead: true, canTriage: true,
    canDraft: false, canSend: false, enabled: true, createdAt: new Date(0), updatedAt: new Date(0),
  };
}

// The watcher only polls on a 30s timer, so these runs never reach Nylas; the fake fetch is a guard, not a stub.
function deps(vault: Record<string, string>) {
  return {
    bus: { subscribe: () => {}, publish: async () => {} } as unknown as EventBus,
    fetchImpl: (async () => { throw new Error('no network in this test'); }) as unknown as typeof fetch,
    logger: createSilentLogger(),
    secrets: { get: vi.fn(async (k: string) => vault[k] ?? null) },
    items: {} as never, timezone: 'America/Toronto',
  };
}

describe('InboxTriageController', () => {
  it('stays stopped while the vault has triage off', async () => {
    const c = new InboxTriageController(deps({}));
    await c.reload();
    expect(c.status()).toEqual({ running: false, accounts: [] });
  });

  it('stays stopped when enabled but no mailbox is connected', async () => {
    const c = new InboxTriageController(deps({ inbox_triage_enabled: 'true', nylas_api_key: 'k' }));
    await c.reload();
    expect(c.status().running).toBe(false);
  });

  it('starts when fully configured, and a reload with the switch off stops it', async () => {
    const vault: Record<string, string> = { inbox_triage_enabled: 'true', nylas_api_key: 'k', phone_inbox_grant_moonray: 'g' };
    const c = new InboxTriageController(deps(vault));
    await c.reload();
    expect(c.status()).toEqual({ running: true, accounts: ['moonray'] });
    vault.inbox_triage_enabled = 'false';
    await c.reload();
    expect(c.status().running).toBe(false);
  });

  it('serialises quick reloads and ends with one watcher', async () => {
    const vault: Record<string, string> = { inbox_triage_enabled: 'true', nylas_api_key: 'k', phone_inbox_grant_moonray: 'g' };
    const c = new InboxTriageController(deps(vault));
    await Promise.all([c.reload(), c.reload(), c.reload()]);
    expect(c.status().running).toBe(true);
    c.stop();
    expect(c.status().running).toBe(false);
  });

  describe('mailbox registry', () => {
    const base = { inbox_triage_enabled: 'true', nylas_api_key: 'k' };

    it('watches the registry\'s mailboxes, reading each grant by the key the row names', async () => {
      const vault = { ...base, custom_grant_key: 'g', phone_inbox_grant_moonray: 'g2' };
      const c = new InboxTriageController({ ...deps(vault), mailboxes: { triageMailboxes: async () => [mailbox('side-project', 'custom_grant_key')] } });
      await c.reload();
      expect(c.status()).toEqual({ running: true, accounts: ['side-project'] }); // moonray is not in the registry
    });

    it('skips a registry mailbox whose grant is missing, and other providers', async () => {
      const vault = { ...base, a_key: 'g' };
      const c = new InboxTriageController({
        ...deps(vault),
        mailboxes: { triageMailboxes: async () => [mailbox('a', 'a_key'), mailbox('b', 'missing_key'), mailbox('c', 'a_key', 'other')] },
      });
      await c.reload();
      expect(c.status().accounts).toEqual(['a']);
    });

    it('falls back to the phone mailboxes when the registry is empty or cannot be read', async () => {
      const vault = { ...base, phone_inbox_grant_moonray: 'g' };
      const empty = new InboxTriageController({ ...deps(vault), mailboxes: { triageMailboxes: async () => [] } });
      await empty.reload();
      expect(empty.status().accounts).toEqual(['moonray']);
      const broken = new InboxTriageController({ ...deps(vault), mailboxes: { triageMailboxes: async () => { throw new Error('db down'); } } });
      await broken.reload();
      expect(broken.status().accounts).toEqual(['moonray']);
    });
  });
});
