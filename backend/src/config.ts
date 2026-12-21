import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const isProduction = process.env.NODE_ENV === 'production';

export const config = {
  port: parsePositiveInt(process.env.PORT, 4000),
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction,
  isTest: process.env.NODE_ENV === 'test',
  frontendOrigin: process.env.FRONTEND_ORIGIN || 'http://localhost:5173',
  cookieName: 'cinematch_session',
  cookieSecure: process.env.COOKIE_SECURE
    ? process.env.COOKIE_SECURE === 'true'
    : isProduction,
  sessionTtlDays: parsePositiveInt(process.env.SESSION_TTL_DAYS, 7),
  databaseUrl: process.env.DATABASE_URL || 'pglite://./data/cinematch-pg',
  tmdbApiKey: (process.env.TMDB_API_KEY || '').trim(),
  tmdbAccessToken: (process.env.TMDB_ACCESS_TOKEN || '').trim(),
  ttlHours: {
    tmdb: parsePositiveInt(process.env.TMDB_TTL_HOURS, 168),
    imdb: parsePositiveInt(process.env.IMDB_TTL_HOURS, 72),
    justwatch: parsePositiveInt(process.env.JUSTWATCH_TTL_HOURS, 24),
    letterboxd: parsePositiveInt(process.env.LETTERBOXD_TTL_HOURS, 6),
  },
  enableBackgroundJobs:
    process.env.NODE_ENV !== 'test' && process.env.ENABLE_BACKGROUND_JOBS !== 'false',
  catalogSyncIntervalMinutes: parsePositiveInt(process.env.CATALOG_SYNC_INTERVAL_MINUTES, 360),
  letterboxdSyncIntervalMinutes: parsePositiveInt(process.env.LETTERBOXD_SYNC_INTERVAL_MINUTES, 180),
  bcryptRounds: process.env.NODE_ENV === 'test' ? 4 : 12,
};

export function hasTmdbCredentials(): boolean {
  return Boolean(config.tmdbApiKey || config.tmdbAccessToken);
}
