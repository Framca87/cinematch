import type { DbClient } from '../db/client.js';
import type { SourceName } from './rateLimiter.js';

export async function getCachedSourcePayload<T>(
  db: DbClient,
  cacheKey: string
): Promise<T | null> {
  const res = await db.query<{ payload: T | null; status: string }>(
    `SELECT payload, status
     FROM source_sync_cache
     WHERE cache_key = $1 AND expires_at > NOW()`,
    [cacheKey]
  );

  if (res.rows.length === 0 || res.rows[0].status !== 'ok') {
    return null;
  }
  return res.rows[0].payload;
}

export async function hasFreshNegativeCache(
  db: DbClient,
  cacheKey: string
): Promise<boolean> {
  const res = await db.query<{ status: string }>(
    `SELECT status FROM source_sync_cache WHERE cache_key = $1 AND expires_at > NOW()`,
    [cacheKey]
  );
  return res.rows.length > 0 && res.rows[0].status !== 'ok';
}

export async function setCachedSourcePayload(
  db: DbClient,
  cacheKey: string,
  source: SourceName,
  payload: unknown,
  ttlHours: number,
  status: 'ok' | 'error' | 'not_found' = 'ok'
): Promise<void> {
  const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000);
  await db.query(
    `INSERT INTO source_sync_cache (cache_key, source, payload, status, fetched_at, expires_at)
     VALUES ($1, $2, $3::jsonb, $4, NOW(), $5)
     ON CONFLICT (cache_key) DO UPDATE SET
       payload = EXCLUDED.payload,
       status = EXCLUDED.status,
       fetched_at = NOW(),
       expires_at = EXCLUDED.expires_at`,
    [cacheKey, source, payload === undefined ? null : JSON.stringify(payload), status, expiresAt.toISOString()]
  );
}
