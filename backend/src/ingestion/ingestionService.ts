import crypto from 'node:crypto';
import { config } from '../config.js';
import type { DbClient } from '../db/client.js';
import {
  getCachedSourcePayload,
  hasFreshNegativeCache,
  setCachedSourcePayload,
} from './cache.js';
import { ImdbConnector, type ImdbEnrichment } from './connectors/imdbConnector.js';
import { JustWatchConnector, type JustWatchOffer } from './connectors/justwatchConnector.js';
import { TmdbConnector, type TmdbMovieDetail } from './connectors/tmdbConnector.js';
import { defaultSourceGuard, type SourceGuard } from './rateLimiter.js';

export interface IngestResult {
  movieId: string;
  tmdbId: number | null;
  imdbId: string | null;
  title: string;
  sourcesUsed: string[];
  fallbackTriggered: boolean;
}

export class IngestionService {
  constructor(
    private db: DbClient,
    public tmdb: TmdbConnector = new TmdbConnector(),
    public imdb: ImdbConnector = new ImdbConnector(),
    public justwatch: JustWatchConnector = new JustWatchConnector(),
    private guard: SourceGuard = defaultSourceGuard
  ) {}

  getConnectorStatus() {
    return {
      tmdb: {
        configured: this.tmdb.isConfigured(),
        ttlHours: config.ttlHours.tmdb,
        circuit: this.guard.getCircuitStatus('tmdb'),
      },
      imdb: {
        configured: true,
        mode: 'web_enrichment_with_fallback',
        ttlHours: config.ttlHours.imdb,
        circuit: this.guard.getCircuitStatus('imdb'),
      },
      justwatch: {
        configured: true,
        mode: 'regional_fallback',
        ttlHours: config.ttlHours.justwatch,
        circuit: this.guard.getCircuitStatus('justwatch'),
      },
      letterboxd: {
        configured: true,
        mode: 'rss_and_zip_csv',
        ttlHours: config.ttlHours.letterboxd,
        circuit: this.guard.getCircuitStatus('letterboxd'),
      },
    };
  }

  private async getImdbWithCache(imdbId: string): Promise<ImdbEnrichment | null> {
    const key = `imdb:${imdbId}`;
    const cached = await getCachedSourcePayload<ImdbEnrichment>(this.db, key);
    if (cached) return cached;
    if (await hasFreshNegativeCache(this.db, key)) return null;

    const fresh = await this.imdb.fetchMovieEnrichment(imdbId);
    if (fresh) {
      await setCachedSourcePayload(this.db, key, 'imdb', fresh, config.ttlHours.imdb, 'ok');
      return fresh;
    }
    await setCachedSourcePayload(this.db, key, 'imdb', null, 6, 'error');
    return null;
  }

  private async getJustWatchWithCache(
    title: string,
    year: number | null,
    countryCode: string
  ): Promise<JustWatchOffer[] | null> {
    const key = `justwatch:${countryCode.toUpperCase()}:${title.toLowerCase()}:${year ?? 'na'}`;
    const cached = await getCachedSourcePayload<JustWatchOffer[]>(this.db, key);
    if (cached) return cached;
    if (await hasFreshNegativeCache(this.db, key)) return null;

    const fresh = await this.justwatch.fetchRegionalOffers(title, year, countryCode);
    if (fresh && fresh.length > 0) {
      await setCachedSourcePayload(this.db, key, 'justwatch', fresh, config.ttlHours.justwatch, 'ok');
      return fresh;
    }
    await setCachedSourcePayload(this.db, key, 'justwatch', null, 4, 'error');
    return null;
  }

  async ingestMovieByTmdbId(tmdbId: number, preferredCountryCode = 'ES'): Promise<IngestResult | null> {
    const cacheKey = `tmdb:movie:${tmdbId}`;
    let detail = await getCachedSourcePayload<TmdbMovieDetail>(this.db, cacheKey);
    const sourcesUsed: string[] = [];
    let fallbackTriggered = false;

    if (!detail) {
      detail = await this.tmdb.getMovieDetails(tmdbId);
      if (detail) {
        await setCachedSourcePayload(this.db, cacheKey, 'tmdb', detail, config.ttlHours.tmdb, 'ok');
      }
    }
    if (!detail) return null;
    sourcesUsed.push('tmdb');

    // Enriquecimiento opcional con IMDb (fallback silencioso si falla)
    let imdbData: ImdbEnrichment | null = null;
    if (detail.imdbId) {
      imdbData = await this.getImdbWithCache(detail.imdbId);
      if (imdbData) {
        sourcesUsed.push('imdb');
      } else {
        fallbackTriggered = true;
      }
    }

    // Respaldo JustWatch solo si TMDb no reporta ofertas de suscripción para el país
    const country = preferredCountryCode.toUpperCase();
    const tmdbCountryOffers = detail.availabilityByCountry[country] ?? [];
    const hasTmdbSub = tmdbCountryOffers.some((o) => o.availabilityType === 'subscription');
    let jwOffers: JustWatchOffer[] | null = null;
    if (!hasTmdbSub) {
      jwOffers = await this.getJustWatchWithCache(detail.title, detail.year, country);
      if (jwOffers && jwOffers.length > 0) {
        sourcesUsed.push('justwatch');
      } else {
        fallbackTriggered = true;
      }
    }

    const availableLanguages = {
      audio: detail.audioLanguages,
      subtitles: detail.subtitleLanguages,
    };

    const movieId = await this.db.transaction(async (tx) => {
      const existing = await tx.query<{ id: string }>(
        'SELECT id FROM movies WHERE tmdb_id = $1',
        [detail.tmdbId]
      );
      const idToUse = existing.rows[0]?.id ?? crypto.randomUUID();

      const res = await tx.query<{ id: string }>(
        `INSERT INTO movies (
          id, tmdb_id, imdb_id, title, original_title, original_language,
          available_languages, year, runtime, synopsis, genres, director, "cast",
          poster_url, backdrop_url, tmdb_rating, imdb_rating, tmdb_vote_count,
          popularity, last_synced_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6,
          $7::jsonb, $8, $9, $10, $11::text[], $12, $13::text[],
          $14, $15, $16, $17, $18,
          $19, NOW()
        )
        ON CONFLICT (tmdb_id) DO UPDATE SET
          imdb_id = COALESCE(EXCLUDED.imdb_id, movies.imdb_id),
          title = EXCLUDED.title,
          original_title = EXCLUDED.original_title,
          original_language = EXCLUDED.original_language,
          available_languages = EXCLUDED.available_languages,
          year = COALESCE(EXCLUDED.year, movies.year),
          runtime = COALESCE(EXCLUDED.runtime, movies.runtime),
          synopsis = COALESCE(EXCLUDED.synopsis, movies.synopsis),
          genres = CASE WHEN array_length(EXCLUDED.genres, 1) > 0 THEN EXCLUDED.genres ELSE movies.genres END,
          director = COALESCE(EXCLUDED.director, movies.director),
          "cast" = CASE WHEN array_length(EXCLUDED."cast", 1) > 0 THEN EXCLUDED."cast" ELSE movies."cast" END,
          poster_url = COALESCE(EXCLUDED.poster_url, movies.poster_url),
          backdrop_url = COALESCE(EXCLUDED.backdrop_url, movies.backdrop_url),
          tmdb_rating = COALESCE(EXCLUDED.tmdb_rating, movies.tmdb_rating),
          imdb_rating = COALESCE(EXCLUDED.imdb_rating, movies.imdb_rating),
          tmdb_vote_count = EXCLUDED.tmdb_vote_count,
          popularity = EXCLUDED.popularity,
          last_synced_at = NOW()
        RETURNING id`,
        [
          idToUse,
          detail.tmdbId,
          detail.imdbId,
          detail.title,
          detail.originalTitle,
          detail.originalLanguage,
          JSON.stringify(availableLanguages),
          detail.year,
          detail.runtime ?? imdbData?.runtimeMinutes ?? null,
          detail.synopsis,
          detail.genres.length > 0 ? detail.genres : imdbData?.genres ?? [],
          detail.director,
          detail.cast,
          detail.posterUrl,
          detail.backdropUrl,
          detail.tmdbRating,
          imdbData?.imdbRating ?? null,
          detail.tmdbVoteCount,
          detail.popularity,
        ]
      );

      const persistedId = res.rows[0].id;

      // Sincronizar disponibilidad TMDb para el país solicitado
      for (const offer of tmdbCountryOffers) {
        const pRes = await tx.query<{ id: string }>(
          `INSERT INTO streaming_platforms (id, slug, name, tmdb_provider_id, logo_url, country_code)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (slug, country_code) DO UPDATE SET
             tmdb_provider_id = COALESCE(EXCLUDED.tmdb_provider_id, streaming_platforms.tmdb_provider_id),
             logo_url = COALESCE(EXCLUDED.logo_url, streaming_platforms.logo_url)
           RETURNING id`,
          [crypto.randomUUID(), offer.slug, offer.providerName, offer.providerId, offer.logoUrl, country]
        );
        const platformId = pRes.rows[0].id;

        await tx.query(
          `INSERT INTO movie_availability (
            id, movie_id, platform_id, country_code, availability_type, deep_link,
            audio_languages, subtitle_languages, source, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7::text[], $8::text[], 'tmdb', NOW())
          ON CONFLICT (movie_id, platform_id, country_code, availability_type) DO UPDATE SET
            deep_link = COALESCE(EXCLUDED.deep_link, movie_availability.deep_link),
            audio_languages = EXCLUDED.audio_languages,
            subtitle_languages = EXCLUDED.subtitle_languages,
            source = 'tmdb',
            updated_at = NOW()`,
          [
            crypto.randomUUID(),
            persistedId,
            platformId,
            country,
            offer.availabilityType,
            offer.deepLink,
            detail.audioLanguages,
            detail.subtitleLanguages,
          ]
        );
      }

      // Complementar con respaldo JustWatch si hubo ofertas
      for (const offer of jwOffers ?? []) {
        const pRes = await tx.query<{ id: string }>(
          `INSERT INTO streaming_platforms (id, slug, name, country_code)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (slug, country_code) DO UPDATE SET name = EXCLUDED.name
           RETURNING id`,
          [crypto.randomUUID(), offer.providerSlug, offer.providerName, country]
        );
        const platformId = pRes.rows[0].id;

        await tx.query(
          `INSERT INTO movie_availability (
            id, movie_id, platform_id, country_code, availability_type, deep_link,
            audio_languages, subtitle_languages, source, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7::text[], $8::text[], 'justwatch', NOW())
          ON CONFLICT (movie_id, platform_id, country_code, availability_type) DO NOTHING`,
          [
            crypto.randomUUID(),
            persistedId,
            platformId,
            country,
            offer.availabilityType,
            offer.deepLink,
            detail.audioLanguages,
            detail.subtitleLanguages,
          ]
        );
      }

      return persistedId;
    });

    return {
      movieId,
      tmdbId: detail.tmdbId,
      imdbId: detail.imdbId,
      title: detail.title,
      sourcesUsed,
      fallbackTriggered,
    };
  }

  /**
   * Enriquece una película existente intentando actualizar su nota IMDb y disponibilidad.
   * Nunca lanza error si un conector externo falla: aplica fallback silencioso.
   */
  async enrichExistingMovie(movieId: string, countryCode = 'ES'): Promise<{ updated: boolean; sources: string[] }> {
    const res = await this.db.query<{ tmdb_id: number | null; imdb_id: string | null; title: string; year: number | null }>(
      'SELECT tmdb_id, imdb_id, title, year FROM movies WHERE id = $1',
      [movieId]
    );
    if (res.rows.length === 0) return { updated: false, sources: [] };
    const movie = res.rows[0];
    const sources: string[] = [];

    if (movie.tmdb_id && this.tmdb.isConfigured()) {
      const result = await this.ingestMovieByTmdbId(movie.tmdb_id, countryCode);
      if (result) return { updated: true, sources: result.sourcesUsed };
    }

    if (movie.imdb_id) {
      const imdbData = await this.getImdbWithCache(movie.imdb_id);
      if (imdbData?.imdbRating) {
        await this.db.query(
          'UPDATE movies SET imdb_rating = $1, last_synced_at = NOW() WHERE id = $2',
          [imdbData.imdbRating, movieId]
        );
        sources.push('imdb');
      }
    }

    return { updated: sources.length > 0, sources };
  }

  async refreshStaleMovies(limit = 5): Promise<number> {
    if (!this.tmdb.isConfigured()) return 0;

    const cutoff = new Date(Date.now() - config.ttlHours.tmdb * 60 * 60 * 1000).toISOString();
    const res = await this.db.query<{ tmdb_id: number }>(
      `SELECT tmdb_id FROM movies
       WHERE tmdb_id IS NOT NULL AND (last_synced_at IS NULL OR last_synced_at < $1)
       ORDER BY last_synced_at ASC NULLS FIRST
       LIMIT $2`,
      [cutoff, limit]
    );

    let updated = 0;
    for (const row of res.rows) {
      const out = await this.ingestMovieByTmdbId(row.tmdb_id, 'ES');
      if (out) updated++;
    }
    return updated;
  }
}
