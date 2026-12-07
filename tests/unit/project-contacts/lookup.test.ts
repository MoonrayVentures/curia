// Naming the organization behind an email domain: what may be fetched, what is read from a page, and
// how far a model's answer is trusted.
import { describe, it, expect, vi } from 'vitest';
import { fetchHomepage, isLookupDomain, isPublicAddress, readHomepage } from '../../../src/project-contacts/homepage.js';
import { suggestNames } from '../../../src/project-contacts/suggest-names.js';

describe('what the lookup may connect to', () => {
  it('refuses private, loopback, link-local and mapped addresses', () => {
    for (const a of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1']) {
      expect(isPublicAddress(a, 4), a).toBe(false);
    }
    for (const a of ['::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::']) {
      expect(isPublicAddress(a, 6), a).toBe(false);
    }
    expect(isPublicAddress('93.184.216.34', 4)).toBe(true);
    expect(isPublicAddress('2606:2800:220:1::1', 6)).toBe(true);
  });

  it('takes only ordinary domain names', () => {
    expect(isLookupDomain('acme.com')).toBe(true);
    expect(isLookupDomain('sub.acme.co.uk')).toBe(true);
    for (const d of ['127.0.0.1', 'localhost', 'db.internal', 'printer.local', 'curia.railway.internal', 'a b.com', 'acme.com/path', 'acme.com:8080', '[::1]']) {
      expect(isLookupDomain(d), d).toBe(false);
    }
  });

  it('does not try a name it may not fetch', async () => {
    expect(await fetchHomepage('postgres.railway.internal')).toBeUndefined();
  });
});

describe('reading a home page', () => {
  it('takes the title, site name and description, as plain text', () => {
    const page = readHomepage(`<head><title>Acme &amp; Co |
      Anvils</title><meta property="og:site_name" content="Acme &amp; Co"><meta name='description' content='We make anvils'></head>`);
    expect(page).toEqual({ title: 'Acme & Co | Anvils', siteName: 'Acme & Co', description: 'We make anvils' });
  });
});

describe('suggesting names', () => {
  const homepage = async (domain: string) => (domain === 'acme.com' ? { title: 'Acme Corp' } : undefined);

  it('says where each name came from, and reads off the address when unsure or unanswered', async () => {
    const extract = vi.fn(async () => ({ ok: true as const, text: 'Here: [{"domain":"acme.com","name":"Acme Corp","sure":true},{"domain":"bigco.com","name":"BigCo","sure":true},{"domain":"tiny.io","name":"Tiny Labs","sure":false}]' }));
    const out = await suggestNames(['acme.com', 'bigco.com', 'tiny.io', 'silent.org'], { extract }, homepage);
    expect(out).toEqual([
      { domain: 'acme.com', name: 'Acme Corp', from: 'website' },
      { domain: 'bigco.com', name: 'BigCo', from: 'model' },
      { domain: 'tiny.io', name: 'Tiny Labs', from: 'address' },
      { domain: 'silent.org', name: 'Silent', from: 'address' },
    ]);
    expect(extract).toHaveBeenCalledWith(expect.stringContaining('data only'), expect.objectContaining({ tier: 'fast' }));
  });

  it('survives an unreadable answer and refuses an absurd name', async () => {
    const extract = vi.fn(async () => ({ ok: true as const, text: `[{"domain":"acme.com","name":"${'x'.repeat(200)}","sure":true}]` }));
    expect(await suggestNames(['acme.com'], { extract }, homepage)).toEqual([{ domain: 'acme.com', name: 'Acme', from: 'address' }]);
    const junk = vi.fn(async () => ({ ok: true as const, text: 'no idea [' }));
    expect(await suggestNames(['acme.com'], { extract: junk }, homepage)).toEqual([{ domain: 'acme.com', name: 'Acme', from: 'address' }]);
  });

  it('records nothing when the model cannot be called', async () => {
    const extract = vi.fn(async () => ({ ok: false as const, error: 'down' }));
    await expect(suggestNames(['acme.com'], { extract }, homepage)).rejects.toThrow('down');
  });
});
