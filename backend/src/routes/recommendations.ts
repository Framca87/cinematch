import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { DbClient } from '../db/client.js';
import { createRequireAuth } from '../middleware/auth.js';
import { getNextRecommendation } from '../recommendations/engine.js';
import { invalidateUserTasteProfile } from '../recommendations/tasteCache.js';

const nextSchema = z.object({
  countryCode: z.string().trim().min(2).max(5).optional(),
  platformIds: z.array(z.string().uuid()).optional(),
  onlyUnwatched: z.boolean().default(true),
  originalLanguages: z.array(z.string().trim().min(2).max(5)).optional(),
  dubMode: z.enum(['any', 'dubbed_es', 'original_only']).optional().default('any'),
  requireSpanishSubtitles: z.boolean().optional().default(false),
  includeGenres: z.array(z.string().trim()).optional(),
  excludeGenres: z.array(z.string().trim()).optional(),
  actors: z.array(z.string().trim().min(1)).max(20).optional(),
  actorsMatch: z.enum(['any', 'all']).optional().default('any'),
  directors: z.array(z.string().trim().min(1)).max(20).optional(),
  yearFrom: z.number().int().min(1888).max(2100).nullable().optional(),
  yearTo: z.number().int().min(1888).max(2100).nullable().optional(),
  maxRuntime: z.number().int().min(30).max(600).nullable().optional(),
  minRating: z.number().min(0).max(10).nullable().optional(),
  ratingSource: z.enum(['combined', 'tmdb', 'imdb']).optional().default('combined'),
  excludeMovieIds: z.array(z.string().uuid()).optional(),
  randomize: z.boolean().optional().default(false),
});

const feedbackSchema = z.object({
  movieId: z.string().uuid(),
  status: z.enum(['watched', 'skipped', 'not_interested']),
  rating: z.number().int().min(1).max(10).nullable().optional(),
});

export function createRecommendationsRouter(db: DbClient): Router {
  const router = Router();
  const requireAuth = createRequireAuth(db);

  router.use(requireAuth);

  router.post('/next', async (req, res, next) => {
    try {
      const parsed = nextSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Filtros no válidos.' });
        return;
      }

      const userRes = await db.query<{ preferred_country_code: string }>(
        'SELECT preferred_country_code FROM users WHERE id = $1',
        [req.auth!.userId]
      );
      const countryCode = (
        parsed.data.countryCode ||
        userRes.rows[0]?.preferred_country_code ||
        'ES'
      ).toUpperCase();

      const result = await getNextRecommendation(db, req.auth!.userId, {
        ...parsed.data,
        countryCode,
      });

      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/feedback', async (req, res, next) => {
    try {
      const parsed = feedbackSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Feedback no válido.' });
        return;
      }

      const { movieId, status } = parsed.data;
      const rating = parsed.data.rating ?? null;

      if (status === 'watched' && (rating === null || rating < 1 || rating > 10)) {
        res.status(400).json({
          error: 'Indica tu puntuación del 1 al 10 para guardar la película como vista.',
        });
        return;
      }

      const movieExists = await db.query<{ id: string }>('SELECT id FROM movies WHERE id = $1', [movieId]);
      if (movieExists.rows.length === 0) {
        res.status(404).json({ error: 'Película no encontrada.' });
        return;
      }

      await db.transaction(async (tx) => {
        await tx.query(
          `INSERT INTO recommendation_feedback (id, user_id, movie_id, status, rating, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, NOW(), NOW())
           ON CONFLICT (user_id, movie_id) DO UPDATE SET
             status = EXCLUDED.status,
             rating = EXCLUDED.rating,
             updated_at = NOW()`,
          [crypto.randomUUID(), req.auth!.userId, movieId, status, status === 'watched' ? rating : null]
        );

        if (status === 'watched') {
          await tx.query(
            `INSERT INTO user_watched_movies (id, user_id, movie_id, rating_1_to_10, watched_at, source, updated_at)
             VALUES ($1, $2, $3, $4, NOW(), 'recommendation', NOW())
             ON CONFLICT (user_id, movie_id) DO UPDATE SET
               rating_1_to_10 = EXCLUDED.rating_1_to_10,
               updated_at = NOW()`,
            [crypto.randomUUID(), req.auth!.userId, movieId, rating]
          );
        }
      });

      invalidateUserTasteProfile(req.auth!.userId);

      res.json({
        saved: true,
        movieId,
        status,
        rating: status === 'watched' ? rating : null,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/reset-skipped', async (req, res, next) => {
    try {
      const deleted = await db.query(
        `DELETE FROM recommendation_feedback
         WHERE user_id = $1 AND status = 'skipped'`,
        [req.auth!.userId]
      );
      res.json({ cleared: deleted.rowCount });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
