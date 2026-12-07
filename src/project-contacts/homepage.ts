// homepage.ts — the title and description of a company's home page, to name the organization behind
// an email domain.
//
// The domain comes from whoever has emailed the owner, so this is an SSRF boundary: https only,
// names only (no IP literals), every address the name resolves to must be public, and each
// redirect is checked again. The address check runs inside the connection's own lookup, so a name
// cannot answer one way to the check and another to the request.

import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request } from 'node:https';
import { BlockList, type LookupFunction } from 'node:net';

const NOT_PUBLIC = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) NOT_PUBLIC.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [
  ['::', 127], ['64:ff9b::', 96], ['100::', 64], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
] as const) NOT_PUBLIC.addSubnet(network, prefix, 'ipv6');

export function isPublicAddress(address: string, family: number): boolean {
  // BlockList checks an IPv4-mapped IPv6 address against the IPv4 rules.
  return !NOT_PUBLIC.check(address, family === 6 ? 'ipv6' : 'ipv4');
}

/** A plain host name with a letters-only (or punycode) top level: never an IP literal or a bare label. */
export function isLookupDomain(domain: string): boolean {
  return domain.length <= 253
    && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,24}|xn--[a-z0-9-]{2,59})$/.test(domain)
    && !/\.(?:local|localhost|internal|home|lan|arpa|test|invalid)$/.test(domain);
}

const publicLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { all: true }, (err, addresses: LookupAddress[]) => {
    const allowed = err ? [] : addresses.filter(a => isPublicAddress(a.address, a.family));
    const first = allowed[0];
    if (!first) return callback(err ?? new Error('The name has no public address'), '', 4);
    if (options.all) return callback(null, allowed);
    return callback(null, first.address, first.family);
  });
};

const MAX_BYTES = 200 * 1024;
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 6000;

interface Response { status: number; location?: string; body: string }

function get(url: URL, signal: AbortSignal): Promise<Response> {
  return new Promise((resolve, reject) => {
    const req = request(url, {
      lookup: publicLookup,
      agent: false,
      signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; LinkPreview/1.0)', Accept: 'text/html' },
    }, res => {
      const status = res.statusCode ?? 0;
      const chunks: Buffer[] = [];
      let size = 0;
      const done = () => resolve({ status, location: res.headers.location, body: Buffer.concat(chunks).toString('utf8') });
      res.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
        size += chunk.length;
        // The title is near the top; stop reading once there is plenty.
        if (size >= MAX_BYTES) { done(); req.destroy(); }
      });
      res.on('end', done);
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function plain(text: string | undefined): string | undefined {
  const out = (text ?? '')
    .replace(/&(#\d+|[a-z]+);/gi, (whole, name: string) => {
      if (name.startsWith('#')) {
        const code = Number(name.slice(1));
        return code > 31 && code < 0x10000 ? String.fromCharCode(code) : ' ';
      }
      return ENTITIES[name.toLowerCase()] ?? whole;
    })
    .replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
    .trim()
    .slice(0, 200);
  return out === '' ? undefined : out;
}

export interface Homepage { title?: string; siteName?: string; description?: string }

export function readHomepage(html: string): Homepage {
  const meta = (key: string): string | undefined => {
    const tag = new RegExp(`<meta[^>]{0,300}(?:name|property)=["']${key}["'][^>]{0,600}>`, 'i').exec(html)?.[0];
    return plain(tag && /content=(?:"([^"]*)"|'([^']*)')/i.exec(tag)?.slice(1).find(v => v !== undefined));
  };
  return {
    title: plain(/<title[^>]{0,200}>([^<]{0,500})<\/title>/i.exec(html)?.[1]),
    siteName: meta('og:site_name'),
    description: meta('description') ?? meta('og:description'),
  };
}

async function follow(start: string, signal: AbortSignal): Promise<Homepage | undefined> {
  let url = new URL(`https://${start}/`);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (url.protocol !== 'https:' || url.port !== '' || !isLookupDomain(url.hostname)) return undefined;
    const res = await get(url, signal);
    if (res.status >= 300 && res.status < 400 && res.location) { url = new URL(res.location, url); continue; }
    if (res.status !== 200) return undefined;
    const page = readHomepage(res.body);
    return page.title || page.siteName ? page : undefined;
  }
  return undefined;
}

/** The home page at the domain, or at www.; undefined when neither gives a title. Never throws. */
export async function fetchHomepage(domain: string): Promise<Homepage | undefined> {
  if (!isLookupDomain(domain)) return undefined;
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  for (const host of [domain, `www.${domain}`]) {
    try {
      const page = await follow(host, signal);
      if (page) return page;
    } catch {
      // Many mail domains have no website, or a broken one: that is an ordinary answer here, and the
      // caller records the name as read off the address instead.
    }
  }
  return undefined;
}
