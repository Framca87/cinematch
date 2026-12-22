import crypto from 'node:crypto';
import type { DbClient } from '../db/client.js';
import { IngestionService } from '../ingestion/ingestionService.js';
import { defaultSourceGuard, type SourceGuard } from '../ingestion/rateLimiter.js';
import { invalidateUserTasteProfile } from '../recommendations/tasteCache.js';
import {
  normalizeMovieTitle,
  parseLetterboxdCsv,
  parseLetterboxdRss,
  parseLetterboxdZip,
  type ParsedLetterboxdEntry,
} from './parser.js';

export interface LetterboxdImportSummary {
  totalParsed: number;
  imported: number;
  updated: number;
  skippedDuplicates: number;
  createdCatalogMovies: number;
}

export class LetterboxdService {
  constructor(
    private db: DbClient,
    private ingestion: IngestionService,
    private fetchFn: typeof fetch = fetch,
    private guard: SourceGuard = defaultSourceGuard
  ) {}

  private async findOrCreateMovieForEntry(
    entry: ParsedLetterboxdEntry,
    countryCode: string
  ): Promise<{ movieId: string; created: boolean }> {
    // 1) Coincidencia exacta por tmdb_id en nuestra BD
    if (entry.tmdbId) {
      const byTmdb = await this.db.query<{ id: string }>(
        'SELECT id FROM movies WHERE tmdb_id = $1',
        [entry.tmdbId]
      );
      if (byTmdb.rows.length > 0) {
        return { movieId: byTmdb.rows[0].id, created: false };
      }

      // Intentar ingesta completa desde TMDb si está configurado
      if (this.ingestion.tmdb.isConfigured()) {
        const ingested = await this.ingestion.ingestMovieByTmdbId(entry.tmdbId, countryCode);
        if (ingested) {
          return { movieId: ingested.movieId, created: true };
        }
      }
    }

    // 2) Coincidencia local por título/título original normalizado + año
    const normalizedTarget = normalizeMovieTitle(entry.title);
    const localCandidates = await this.db.query<{
      id: string;
      title: string;
      original_title: string;
      year: number | null;
    }>(
      entry.year
        ? 'SELECT id, title, original_title, year FROM movies WHERE year = $1'
        : 'SELECT id, title, original_title, year FROM movies',
      entry.year ? [entry.year] : []
    );

    for (const c of localCandidates.rows) {
      if (
        normalizeMovieTitle(c.title) === normalizedTarget ||
        normalizeMovieTitle(c.original_title) === normalizedTarget
      ) {
        return { movieId: c.id, created: false };
      }
    }

    // 3) Si TMDb está configurado, intentar buscar e ingestar
    if (this.ingestion.tmdb.isConfigured()) {
      const searchResults = await this.ingestion.tmdb.searchMovies(entry.title, 1);
      const match = searchResults.find((r) => {
        const titleMatch =
          normalizeMovieTitle(r.title) === normalizedTarget ||
          normalizeMovieTitle(r.originalTitle) === normalizedTarget;
        const yearMatch = !entry.year || !r.year || Math.abs(r.year - entry.year) <= 1;
        return titleMatch && yearMatch;
      });
      if (match) {
        const ingested = await this.ingestion.ingestMovieByTmdbId(match.tmdbId, countryCode);
        if (ingested) {
          return { movieId: ingested.movieId, created: true };
        }
      }
    }

    // 4) Fallback: crear ficha mínima local para no perder el historial importado del usuario
    const newId = crypto.randomUUID();
    await this.db.query(
      `INSERT INTO movies (
        id, tmdb_id, title, original_title, original_language, year,
        synopsis, genres, available_languages, last_synced_at
      ) VALUES (
        $1, $2, $3, $3, 'en', $4,
        'Película importada desde tu historial de Letterboxd.', '{}'::text[],
        '{"audio":[],"subtitles":[]}'::jsonb, NULL
      )
      ON CONFLICT (tmdb_id) DO NOTHING`,
      [newId, entry.tmdbId ?? null, entry.title, entry.year]
    );

    if (entry.tmdbId) {
      const existing = await this.db.query<{ id: string }>(
        'SELECT id FROM movies WHERE tmdb_id = $1',
        [entry.tmdbId]
      );
      if (existing.rows.length > 0) {
        return { movieId: existing.rows[0].id, created: existing.rows[0].id === newId };
      }
    }

    return { movieId: newId, created: true };
  }

  async importParsedEntries(
    userId: string,
    entries: ParsedLetterboxdEntry[],
    countryCode = 'ES'
  ): Promise<LetterboxdImportSummary> {
    let imported = 0;
    let updated = 0;
    let skippedDuplicates = 0;
    let createdCatalogMovies = 0;

    for (const entry of entries) {
      const { movieId, created } = await this.findOrCreateMovieForEntry(entry, countryCode);
      if (created) createdCatalogMovies++;

      const existing = await this.db.query<{
        id: string;
        rating_1_to_10: number | null;
        watched_at: string | Date;
        source: string;
      }>(
        'SELECT id, rating_1_to_10, watched_at, source FROM user_watched_movies WHERE user_id = $1 AND movie_id = $2',
        [userId, movieId]
      );

      const watchedAtDate = entry.watchedAt ?? new Date();
      const watchedAtIso = watchedAtDate.toISOString();

      if (existing.rows.length === 0) {
        await this.db.query(
          `INSERT INTO user_watched_movies (id, user_id, movie_id, rating_1_to_10, watched_at, source)
           VALUES ($1, $2, $3, $4, $5, 'letterboxd')`,
          [crypto.randomUUID(), userId, movieId, entry.rating1To10, watchedAtIso]
        );
        imported++;
      } else {
        const cur = existing.rows[0];
        const curMs = new Date(cur.watched_at).getTime();
        const isMoreRecent = entry.watchedAt !== null && entry.watchedAt.getTime() > curMs;

        // Usar siempre la última visualización y su última calificación; si es más antigua, no sobrescribir una nota más reciente
        const shouldUpdate =
          isMoreRecent ||
          (entry.rating1To10 !== null &&
            (cur.rating_1_to_10 === null ||
              (cur.source === 'letterboxd' &&
                entry.watchedAt !== null &&
                entry.watchedAt.getTime() >= curMs)) &&
            cur.rating_1_to_10 !== entry.rating1To10);

        if (shouldUpdate) {
          const nextRating = isMoreRecent
            ? (entry.rating1To10 ?? cur.rating_1_to_10)
            : (entry.rating1To10 ?? cur.rating_1_to_10);
          const nextWatchedAt = isMoreRecent ? watchedAtIso : new Date(cur.watched_at).toISOString();
          await this.db.query(
            `UPDATE user_watched_movies
             SET rating_1_to_10 = $1, watched_at = $2, updated_at = NOW()
             WHERE id = $3`,
            [nextRating, nextWatchedAt, cur.id]
          );
          updated++;
        } else {
          skippedDuplicates++;
        }
      }
    }

    await this.db.query(
      'UPDATE users SET letterboxd_last_synced_at = NOW() WHERE id = $1',
      [userId]
    );
    invalidateUserTasteProfile(userId);

    return {
      totalParsed: entries.length,
      imported,
      updated,
      skippedDuplicates,
      createdCatalogMovies,
    };
  }

  async importFromFile(
    userId: string,
    filename: string,
    buffer: Buffer,
    countryCode = 'ES'
  ): Promise<LetterboxdImportSummary> {
    const lower = filename.toLowerCase();
    let entries: ParsedLetterboxdEntry[];

    if (lower.endsWith('.zip')) {
      entries = parseLetterboxdZip(buffer);
    } else if (lower.endsWith('.csv')) {
      entries = parseLetterboxdCsv(buffer.toString('utf8'));
    } else {
      throw new Error('Formato de archivo no soportado. Sube un archivo .zip o .csv exportado desde Letterboxd.');
    }

    return this.importParsedEntries(userId, entries, countryCode);
  }

  async syncFromUsername(
    userId: string,
    username: string,
    countryCode = 'ES'
  ): Promise<{ ok: true; summary: LetterboxdImportSummary } | { ok: false; error: string }> {
    const cleanUsername = username.trim().replace(/^@/, '').toLowerCase();
    if (!/^[a-z0-9_]{2,40}$/.test(cleanUsername)) {
      return {
        ok: false,
        error: 'El nombre de usuario de Letterboxd solo puede contener letras, números y guiones bajos.',
      };
    }

    const allowed = await this.guard.waitSlot('letterboxd');
    if (!allowed) {
      return {
        ok: false,
        error:
          'Letterboxd está temporalmente limitado. Puedes subir tu archivo ZIP/CSV exportado para importar tu historial al instante.',
      };
    }

    const rssUrl = `https://letterboxd.com/${encodeURIComponent(cleanUsername)}/rss/`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 9000);

    try {
      const response = await this.fetchFn(rssUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; CineMatchLetterboxdSync/1.0)',
          Accept: 'application/rss+xml, application/xml, text/xml',
        },
        signal: controller.signal,
      });

      if (!response.ok) {
        this.guard.recordFailure('letterboxd', response.status);
        return {
          ok: false,
          error:
            response.status === 404
              ? 'No se encontró un perfil público de Letterboxd con ese usuario.'
              : 'No se pudo acceder al feed RSS de Letterboxd ahora mismo. Puedes usar la importación por archivo ZIP/CSV.',
        };
      }

      const xml = await response.text();
      const entries = parseLetterboxdRss(xml);
      this.guard.recordSuccess('letterboxd');

      const summary = await this.importParsedEntries(userId, entries, countryCode);
      return { ok: true, summary };
    } catch {
      this.guard.recordFailure('letterboxd');
      return {
        ok: false,
        error:
          'No fue posible conectar con Letterboxd en este momento. Puedes subir tu exportación ZIP/CSV como alternativa.',
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  async syncAllConnectedUsers(): Promise<void> {
    const users = await this.db.query<{
      id: string;
      letterboxd_username: string;
      preferred_country_code: string;
    }>(
      `SELECT id, letterboxd_username, preferred_country_code
       FROM users
       WHERE letterboxd_username IS NOT NULL AND TRIM(letterboxd_username) <> ''`
    );

    for (const user of users.rows) {
      await this.syncFromUsername(user.id, user.letterboxd_username, user.preferred_country_code);
    }
  }
}
