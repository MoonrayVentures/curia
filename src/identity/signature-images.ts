// signature-images.ts — images the owner pastes into the email signature.
//
// Mail clients load a signature image from a public address, so these are served without
// auth. Only the owner can add one, only real GIF, PNG and JPEG data is accepted, and the
// address is the content's hash.

import { createHash } from 'node:crypto';
import type { Pool } from 'pg';

export const MAX_SIGNATURE_IMAGE_BYTES = 2 * 1024 * 1024;

const TYPES = [
  { contentType: 'image/gif', extension: 'gif', magic: [Buffer.from('GIF87a'), Buffer.from('GIF89a')] },
  { contentType: 'image/png', extension: 'png', magic: [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])] },
  { contentType: 'image/jpeg', extension: 'jpg', magic: [Buffer.from([0xff, 0xd8, 0xff])] },
] as const;

/** The type the bytes really are, whatever the sender called them. */
export function signatureImageType(data: Buffer): (typeof TYPES)[number] | undefined {
  return TYPES.find(t => t.magic.some(m => data.subarray(0, m.length).equals(m)));
}

/** Stores the image and returns its public path, or undefined when it is not a usable image. */
export async function saveSignatureImage(pool: Pool, data: Buffer): Promise<string | undefined> {
  const type = signatureImageType(data);
  if (!type || data.length > MAX_SIGNATURE_IMAGE_BYTES) return undefined;
  const sha256 = createHash('sha256').update(data).digest('hex');
  await pool.query(
    'INSERT INTO signature_images (sha256, content_type, data) VALUES ($1, $2, $3) ON CONFLICT (sha256) DO NOTHING',
    [sha256, type.contentType, data],
  );
  return `/signature-images/${sha256}.${type.extension}`;
}

export async function readSignatureImage(
  pool: Pool,
  file: string,
): Promise<{ contentType: string; data: Buffer } | undefined> {
  const sha256 = /^([0-9a-f]{64})\.(?:gif|png|jpg)$/.exec(file)?.[1];
  if (!sha256) return undefined;
  const { rows } = await pool.query<{ content_type: string; data: Buffer }>(
    'SELECT content_type, data FROM signature_images WHERE sha256 = $1',
    [sha256],
  );
  const row = rows[0];
  return row ? { contentType: row.content_type, data: row.data } : undefined;
}
