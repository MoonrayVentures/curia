// grant-check.ts — one test read of a Nylas grant before it is saved, so a mistyped or revoked grant is refused at the
// form instead of failing silently in triage later (ADR-102).

import { NYLAS_REGIONS, type NylasRegion } from '../phone-inbox/nylas-mailbox.js';

export type GrantCheck = { ok: true } | { ok: false; reason: string };

export async function checkNylasGrant(
  options: { apiKey: string; region: string; grantId: string },
  fetchImpl: typeof fetch = fetch,
): Promise<GrantCheck> {
  const { apiKey, region, grantId } = options;
  if (!(region in NYLAS_REGIONS)) return { ok: false, reason: "The Nylas region setting must be 'us' or 'eu'." };
  const base = NYLAS_REGIONS[region as NylasRegion]; // checked just above
  let status: number;
  try {
    const res = await fetchImpl(`${base}/v3/grants/${encodeURIComponent(grantId)}/messages?limit=1`, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    status = res.status;
  } catch {
    // The error can carry the request URL, which holds the grant id, so it is not passed on.
    return { ok: false, reason: 'Could not reach Nylas to check the grant. Try again.' };
  }
  if (status >= 200 && status < 300) return { ok: true };
  if (status === 401 || status === 403 || status === 404) {
    return { ok: false, reason: 'Nylas did not accept that grant ID. Check it was copied whole and the account is still connected.' };
  }
  return { ok: false, reason: `Nylas answered ${status} when checking the grant. Try again.` };
}
