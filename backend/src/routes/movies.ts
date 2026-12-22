import { Router } from 'express';
import type { DbClient } from '../db/client.js';
import { LANGUAGE_LABELS, SUPPORTED_COUNTRIES } from '../db/seedData.js';
import { IngestionService } from '../ingestion/ingestionService.js';
import { createRequireAuth } from '../middleware/auth.js';

export function createMoviesRouter(db: DbClient, ingestion: IngestionService): Router {
  const router = Router();
  const requireAuth = createRequireAuth(db);

  router.use(requireAuth);

  router.get('/metadata', async (req, res, next) => {
    try {
      const countryCode =
        typeof req.query.country === 'string' && req.query.country.trim()
          ? req.query.country.trim().toUpperCase()
          : 'ES';

      const langsRes = await db.query<{ code: string }>(
        'SELECT DISTINCT LOWER(original_language) AS code FROM movies WHERE original_language IS NOT NULL ORDER BY code ASC'
      );

      const genresRes = await db.query<{ genre: string }>(
        'SELECT DISTINCT UNNEST(genres) AS genre FROM movies ORDER BY genre ASC'
      );

      const directorsRes = await db.query<{ director: string }>(
        `SELECT DISTINCT director
         FROM movies
         WHERE director IS NOT NULL AND TRIM(director) <> ''
         ORDER BY director ASC`
      );

      const actorsRes = await db.query<{ actor: string }>(
        `SELECT DISTINCT actor
         FROM (SELECT UNNEST("cast") AS actor FROM movies) AS t
         WHERE actor IS NOT NULL AND TRIM(actor) <> ''
         ORDER BY actor ASC`
      );

      const platformsRes = await db.query<{
        id: string;
        slug: string;
        name: string;
        logo_url: string | null;
        brand_color: string | null;
        country_code: string;
      }>(
        `SELECT id, slug, name, logo_url, brand_color, country_code
         FROM streaming_platforms
         WHERE country_code = $1
         ORDER BY name ASC`,
        [countryCode]
      );

      res.json({
        languages: langsRes.rows.map((r) => ({
          code: r.code,
          label: LANGUAGE_LABELS[r.code] || r.code.toUpperCase(),
        })),
        genres: genresRes.rows.map((r) => r.genre),
        directors: directorsRes.rows.map((r) => r.director),
        actors: actorsRes.rows.map((r) => r.actor),
        countries: SUPPORTED_COUNTRIES,
        platforms: platformsRes.rows.map((p) => ({
          id: p.id,
          slug: p.slug,
          name: p.name,
          logoUrl: p.logo_url,
          brandColor: p.brand_color,
          countryCode: p.country_code,
        })),
        connectors: ingestion.getConnectorStatus(),
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/search', async (req, res, next) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const includeExternal = req.query.external !== 'false';
      if (q.length < 2) {
        res.json({ results: [], externalEnabled: ingestion.tmdb.isConfigured() });
        return;
      }

      const like = `%${q.toLowerCase()}%`;
      const localRes = await db.query<{
        id: string;
        tmdb_id: number | null;
        imdb_id: string | null;
        title: string;
        original_title: string;
        original_language: string;
        year: number | null;
        runtime: number | null;
        synopsis: string | null;
        genres: string[] | null;
        director: string | null;
        poster_url: string | null;
        tmdb_rating: string | number | null;
        imdb_rating: string | number | null;
        watched_rating: number | null;
      }>(
        `SELECT m.id, m.tmdb_id, m.imdb_id, m.title, m.original_title, m.original_language,
                m.year, m.runtime, m.synopsis, m.genres, m.director, m.poster_url,
                m.tmdb_rating, m.imdb_rating, w.rating_1_to_10 AS watched_rating
         FROM movies m
         LEFT JOIN user_watched_movies w ON w.movie_id = m.id AND w.user_id = $2
         WHERE LOWER(m.title) LIKE $1
            OR LOWER(m.original_title) LIKE $1
            OR LOWER(COALESCE(m.director, '')) LIKE $1
         ORDER BY m.popularity DESC, m.year DESC NULLS LAST
         LIMIT 20`,
        [like, req.auth!.userId]
      );

      const seenTmdb = new Set<number>();
      const results = localRes.rows.map((m) => {
        if (m.tmdb_id) seenTmdb.add(m.tmdb_id);
        return {
          id: m.id,
          tmdbId: m.tmdb_id,
          imdbId: m.imdb_id,
          title: m.title,
          originalTitle: m.original_title,
          originalLanguage: m.original_language,
          originalLanguageLabel:
            LANGUAGE_LABELS[m.original_language.toLowerCase()] || m.original_language.toUpperCase(),
          year: m.year,
          runtime: m.runtime,
          synopsis: m.synopsis,
          genres: m.genres ?? [],
          director: m.director,
          posterUrl: m.poster_url,
          tmdbRating: m.tmdb_rating !== null ? Number(m.tmdb_rating) : null,
          imdbRating: m.imdb_rating !== null ? Number(m.imdb_rating) : null,
          alreadyWatched: m.watched_rating !== null || false,
          source: 'local' as const,
        };
      });

      // Comprobar qué resultados locales ya están marcados como vistos (incluso sin rating)
      const watchedIdsRes = await db.query<{ movie_id: string }>(
        'SELECT movie_id FROM user_watched_movies WHERE user_id = $1',
        [req.auth!.userId]
      );
      const watchedSet = new Set(watchedIdsRes.rows.map((r) => r.movie_id));
      for (const r of results) {
        if (r.id && watchedSet.has(r.id)) r.alreadyWatched = true;
      }

      if (includeExternal && ingestion.tmdb.isConfigured()) {
        const external = await ingestion.tmdb.searchMovies(q, 1);
        for (const ext of external) {
          if (seenTmdb.has(ext.tmdbId)) continue;
          results.push({
            id: '',
            tmdbId: ext.tmdbId,
            imdbId: null,
            title: ext.title,
            originalTitle: ext.originalTitle,
            originalLanguage: ext.originalLanguage,
            originalLanguageLabel:
              LANGUAGE_LABELS[ext.originalLanguage.toLowerCase()] ||
              ext.originalLanguage.toUpperCase(),
            year: ext.year,
            runtime: null,
            synopsis: ext.synopsis,
            genres: [],
            director: null,
            posterUrl: ext.posterUrl,
            tmdbRating: ext.tmdbRating,
            imdbRating: null,
            alreadyWatched: false,
            source: 'tmdb' as unknown as 'local',
          });
        }
      }

      res.json({
        results,
        externalEnabled: ingestion.tmdb.isConfigured(),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/ingest/tmdb/:tmdbId', async (req, res, next) => {
    try {
      const tmdbId = Number.parseInt(req.params.tmdbId, 10);
      if (!Number.isFinite(tmdbId) || tmdbId <= 0) {
        res.status(400).json({ error: 'ID de TMDb no válido.' });
        return;
      }

      if (!ingestion.tmdb.isConfigured()) {
        res.status(503).json({
          error: 'La API de TMDb no está configurada en el servidor (define TMDB_API_KEY en .env).',
        });
        return;
      }

      const userRes = await db.query<{ preferred_country_code: string }>(
        'SELECT preferred_country_code FROM users WHERE id = $1',
        [req.auth!.userId]
      );
      const countryCode = userRes.rows[0]?.preferred_country_code || 'ES';
      const out = await ingestion.ingestMovieByTmdbId(tmdbId, countryCode);

      if (!out) {
        res.status(502).json({ error: 'No se pudo obtener la ficha desde TMDb en este momento.' });
        return;
      }

      res.json({ ingested: out });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
