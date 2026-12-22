import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { DbClient } from '../db/client.js';
import { LANGUAGE_LABELS } from '../db/seedData.js';
import { IngestionService } from '../ingestion/ingestionService.js';
import { createRequireAuth } from '../middleware/auth.js';
import { invalidateUserTasteProfile } from '../recommendations/tasteCache.js';

const addWatchedSchema = z.object({
  movieId: z.string().uuid().optional(),
  tmdbId: z.number().int().positive().optional(),
  rating: z.number().int().min(1).max(10).nullable().optional(),
  watchedAt: z.string().datetime().or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional(),
  source: z.enum(['manual', 'letterboxd', 'recommendation']).default('manual'),
});

const updateWatchedSchema = z.object({
  rating: z.number().int().min(1).max(10).nullable().optional(),
  watchedAt: z.string().datetime().or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional(),
});

export function createWatchedRouter(db: DbClient, ingestion: IngestionService): Router {
  const router = Router();
  const requireAuth = createRequireAuth(db);

  router.use(requireAuth);

  router.get('/', async (req, res, next) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
      const sourceFilter =
        req.query.source === 'letterboxd' ||
        req.query.source === 'manual' ||
        req.query.source === 'recommendation'
          ? req.query.source
          : null;
      const sortParam = typeof req.query.sort === 'string' ? req.query.sort : 'date_desc';

      const params: unknown[] = [req.auth!.userId];
      const where: string[] = ['w.user_id = $1'];

      if (sourceFilter) {
        params.push(sourceFilter);
        where.push(`w.source = $${params.length}`);
      }

      if (q) {
        params.push(`%${q}%`);
        where.push(
          `(LOWER(m.title) LIKE $${params.length} OR LOWER(m.original_title) LIKE $${params.length} OR LOWER(COALESCE(m.director, '')) LIKE $${params.length})`
        );
      }

      const orderBy =
        sortParam === 'date_asc'
          ? 'w.watched_at ASC'
          : sortParam === 'rating_desc'
            ? 'w.rating_1_to_10 DESC NULLS LAST, w.watched_at DESC'
            : sortParam === 'rating_asc'
              ? 'w.rating_1_to_10 ASC NULLS LAST, w.watched_at DESC'
              : sortParam === 'title_asc'
                ? 'LOWER(m.title) ASC'
                : 'w.watched_at DESC';

      const rowsRes = await db.query<{
        id: string;
        movie_id: string;
        tmdb_id: number | null;
        imdb_id: string | null;
        title: string;
        original_title: string;
        original_language: string;
        year: number | null;
        runtime: number | null;
        genres: string[] | null;
        director: string | null;
        poster_url: string | null;
        tmdb_rating: string | number | null;
        imdb_rating: string | number | null;
        rating_1_to_10: number | null;
        watched_at: string | Date;
        source: 'letterboxd' | 'manual' | 'recommendation';
      }>(
        `SELECT w.id, w.movie_id, m.tmdb_id, m.imdb_id, m.title, m.original_title,
                m.original_language, m.year, m.runtime, m.genres, m.director,
                m.poster_url, m.tmdb_rating, m.imdb_rating,
                w.rating_1_to_10, w.watched_at, w.source
         FROM user_watched_movies w
         INNER JOIN movies m ON m.id = w.movie_id
         WHERE ${where.join(' AND ')}
         ORDER BY ${orderBy}`,
        params
      );

      const statsRes = await db.query<{
        total: string;
        rated: string;
        avg_rating: string | null;
        from_letterboxd: string;
        from_manual: string;
        from_recommendation: string;
      }>(
        `SELECT
           COUNT(*)::text AS total,
           COUNT(rating_1_to_10)::text AS rated,
           ROUND(AVG(rating_1_to_10)::numeric, 1)::text AS avg_rating,
           COUNT(*) FILTER (WHERE source = 'letterboxd')::text AS from_letterboxd,
           COUNT(*) FILTER (WHERE source = 'manual')::text AS from_manual,
           COUNT(*) FILTER (WHERE source = 'recommendation')::text AS from_recommendation
         FROM user_watched_movies
         WHERE user_id = $1`,
        [req.auth!.userId]
      );

      const st = statsRes.rows[0];
      res.json({
        items: rowsRes.rows.map((r) => ({
          id: r.id,
          movieId: r.movie_id,
          tmdbId: r.tmdb_id,
          imdbId: r.imdb_id,
          title: r.title,
          originalTitle: r.original_title,
          originalLanguage: r.original_language,
          originalLanguageLabel:
            LANGUAGE_LABELS[r.original_language.toLowerCase()] || r.original_language.toUpperCase(),
          year: r.year,
          runtime: r.runtime,
          genres: r.genres ?? [],
          director: r.director,
          posterUrl: r.poster_url,
          tmdbRating: r.tmdb_rating !== null ? Number(r.tmdb_rating) : null,
          imdbRating: r.imdb_rating !== null ? Number(r.imdb_rating) : null,
          rating: r.rating_1_to_10,
          watchedAt: r.watched_at,
          source: r.source,
        })),
        stats: {
          total: Number.parseInt(st?.total ?? '0', 10),
          rated: Number.parseInt(st?.rated ?? '0', 10),
          averageRating: st?.avg_rating ? Number(st.avg_rating) : null,
          bySource: {
            letterboxd: Number.parseInt(st?.from_letterboxd ?? '0', 10),
            manual: Number.parseInt(st?.from_manual ?? '0', 10),
            recommendation: Number.parseInt(st?.from_recommendation ?? '0', 10),
          },
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/', async (req, res, next) => {
    try {
      const parsed = addWatchedSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Datos inválidos.' });
        return;
      }

      let movieId = parsed.data.movieId;
      if (!movieId && parsed.data.tmdbId) {
        const existingMovie = await db.query<{ id: string }>(
          'SELECT id FROM movies WHERE tmdb_id = $1',
          [parsed.data.tmdbId]
        );
        if (existingMovie.rows.length > 0) {
          movieId = existingMovie.rows[0].id;
        } else {
          const userRes = await db.query<{ preferred_country_code: string }>(
            'SELECT preferred_country_code FROM users WHERE id = $1',
            [req.auth!.userId]
          );
          const countryCode = userRes.rows[0]?.preferred_country_code || 'ES';
          const ingested = await ingestion.ingestMovieByTmdbId(parsed.data.tmdbId, countryCode);
          if (!ingested) {
            res.status(400).json({
              error: 'No se pudo obtener la película desde TMDb. Prueba a seleccionar una del catálogo.',
            });
            return;
          }
          movieId = ingested.movieId;
        }
      }

      if (!movieId) {
        res.status(400).json({ error: 'Debes indicar movieId o tmdbId.' });
        return;
      }

      const movieCheck = await db.query<{ id: string }>('SELECT id FROM movies WHERE id = $1', [movieId]);
      if (movieCheck.rows.length === 0) {
        res.status(404).json({ error: 'Película no encontrada.' });
        return;
      }

      const watchedAt = parsed.data.watchedAt ? new Date(parsed.data.watchedAt) : new Date();
      const rating = parsed.data.rating ?? null;

      await db.query(
        `INSERT INTO user_watched_movies (id, user_id, movie_id, rating_1_to_10, watched_at, source, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, NOW())
         ON CONFLICT (user_id, movie_id) DO UPDATE SET
           rating_1_to_10 = CASE
             WHEN EXCLUDED.watched_at >= user_watched_movies.watched_at
               THEN COALESCE(EXCLUDED.rating_1_to_10, user_watched_movies.rating_1_to_10)
             ELSE COALESCE(user_watched_movies.rating_1_to_10, EXCLUDED.rating_1_to_10)
           END,
           watched_at = GREATEST(user_watched_movies.watched_at, EXCLUDED.watched_at),
           updated_at = NOW()`,
        [crypto.randomUUID(), req.auth!.userId, movieId, rating, watchedAt.toISOString(), parsed.data.source]
      );

      invalidateUserTasteProfile(req.auth!.userId);
      res.status(201).json({ saved: true, movieId, rating });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/:movieId', async (req, res, next) => {
    try {
      const { movieId } = req.params;
      if (!z.string().uuid().safeParse(movieId).success) {
        res.status(400).json({ error: 'Identificador de película no válido.' });
        return;
      }

      const parsed = updateWatchedSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Datos inválidos.' });
        return;
      }

      const sets: string[] = ['updated_at = NOW()'];
      const vals: unknown[] = [];

      if (parsed.data.rating !== undefined) {
        vals.push(parsed.data.rating);
        sets.push(`rating_1_to_10 = $${vals.length}`);
      }
      if (parsed.data.watchedAt !== undefined) {
        vals.push(new Date(parsed.data.watchedAt).toISOString());
        sets.push(`watched_at = $${vals.length}`);
      }

      vals.push(req.auth!.userId, movieId);
      const updated = await db.query<{ movie_id: string }>(
        `UPDATE user_watched_movies
         SET ${sets.join(', ')}
         WHERE user_id = $${vals.length - 1} AND movie_id = $${vals.length}
         RETURNING movie_id`,
        vals
      );

      if (updated.rows.length === 0) {
        res.status(404).json({ error: 'No se encontró esa película en tu historial.' });
        return;
      }

      invalidateUserTasteProfile(req.auth!.userId);
      res.json({ updated: true, movieId });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:movieId', async (req, res, next) => {
    try {
      const { movieId } = req.params;
      if (!z.string().uuid().safeParse(movieId).success) {
        res.status(400).json({ error: 'Identificador de película no válido.' });
        return;
      }

      const deleted = await db.query<{ movie_id: string }>(
        'DELETE FROM user_watched_movies WHERE user_id = $1 AND movie_id = $2 RETURNING movie_id',
        [req.auth!.userId, movieId]
      );

      if (deleted.rows.length === 0) {
        res.status(404).json({ error: 'No se encontró esa película en tu historial.' });
        return;
      }

      invalidateUserTasteProfile(req.auth!.userId);
      res.json({ deleted: true, movieId });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
