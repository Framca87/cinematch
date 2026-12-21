import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDbClient, type DbClient } from './client.js';
import { runMigrations } from './migrate.js';
import { SEED_MOVIES, SEED_PLATFORMS } from './seedData.js';
import { config } from '../config.js';

function stableUuid(namespace: string): string {
  const hash = crypto.createHash('sha256').update(`cinematch:${namespace}`).digest();
  hash[6] = (hash[6] & 0x0f) | 0x40;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export async function seedDatabase(db: DbClient): Promise<{ platforms: number; movies: number; availability: number }> {
  const platformIdByCountrySlug = new Map<string, { id: string; baseUrl: string }>();
  let platformCount = 0;

  for (const platform of SEED_PLATFORMS) {
    for (const countryCode of platform.countryCodes) {
      const id = stableUuid(`platform:${countryCode}:${platform.slug}`);
      await db.query(
        `INSERT INTO streaming_platforms (id, slug, name, tmdb_provider_id, logo_url, brand_color, country_code)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (slug, country_code) DO UPDATE SET
           name = EXCLUDED.name,
           tmdb_provider_id = EXCLUDED.tmdb_provider_id,
           brand_color = EXCLUDED.brand_color`,
        [id, platform.slug, platform.name, platform.tmdbProviderId, platform.logoUrl, platform.brandColor, countryCode]
      );
      platformIdByCountrySlug.set(`${countryCode}:${platform.slug}`, { id, baseUrl: platform.baseUrl });
      platformCount++;
    }
  }

  let movieCount = 0;
  let availabilityCount = 0;

  for (const movie of SEED_MOVIES) {
    const movieId = stableUuid(`movie:tmdb:${movie.tmdbId}`);
    const availableLanguages = {
      audio: movie.audioLanguages,
      subtitles: movie.subtitleLanguages,
    };

    const res = await db.query<{ id: string }>(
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
        imdb_id = COALESCE(movies.imdb_id, EXCLUDED.imdb_id),
        title = EXCLUDED.title,
        original_title = EXCLUDED.original_title,
        original_language = EXCLUDED.original_language,
        available_languages = EXCLUDED.available_languages,
        year = EXCLUDED.year,
        runtime = EXCLUDED.runtime,
        synopsis = EXCLUDED.synopsis,
        genres = EXCLUDED.genres,
        director = EXCLUDED.director,
        "cast" = EXCLUDED."cast",
        tmdb_rating = EXCLUDED.tmdb_rating,
        imdb_rating = COALESCE(movies.imdb_rating, EXCLUDED.imdb_rating),
        popularity = EXCLUDED.popularity
      RETURNING id`,
      [
        movieId,
        movie.tmdbId,
        movie.imdbId,
        movie.title,
        movie.originalTitle,
        movie.originalLanguage,
        JSON.stringify(availableLanguages),
        movie.year,
        movie.runtime,
        movie.synopsis,
        movie.genres,
        movie.director,
        movie.cast,
        movie.posterUrl,
        movie.backdropUrl,
        movie.tmdbRating,
        movie.imdbRating,
        movie.tmdbVoteCount,
        movie.popularity,
      ]
    );

    const persistedMovieId = res.rows[0].id;
    movieCount++;

    const encodedTitle = encodeURIComponent(movie.title);

    // España (ES) - catálogo completo
    for (const slug of movie.availability.subscription) {
      const p = platformIdByCountrySlug.get(`ES:${slug}`);
      if (!p) continue;
      await db.query(
        `INSERT INTO movie_availability (
          id, movie_id, platform_id, country_code, availability_type, deep_link,
          audio_languages, subtitle_languages, source, updated_at
        ) VALUES ($1, $2, $3, 'ES', 'subscription', $4, $5::text[], $6::text[], 'seed', NOW())
        ON CONFLICT (movie_id, platform_id, country_code, availability_type) DO UPDATE SET
          deep_link = EXCLUDED.deep_link,
          audio_languages = EXCLUDED.audio_languages,
          subtitle_languages = EXCLUDED.subtitle_languages`,
        [
          stableUuid(`avail:${movie.tmdbId}:ES:${slug}:sub`),
          persistedMovieId,
          p.id,
          `${p.baseUrl}${encodedTitle}`,
          movie.audioLanguages,
          movie.subtitleLanguages,
        ]
      );
      availabilityCount++;
    }

    for (const slug of movie.availability.rent ?? []) {
      const p = platformIdByCountrySlug.get(`ES:${slug}`);
      if (!p) continue;
      await db.query(
        `INSERT INTO movie_availability (
          id, movie_id, platform_id, country_code, availability_type, deep_link,
          audio_languages, subtitle_languages, source, updated_at
        ) VALUES ($1, $2, $3, 'ES', 'rent', $4, $5::text[], $6::text[], 'seed', NOW())
        ON CONFLICT (movie_id, platform_id, country_code, availability_type) DO NOTHING`,
        [
          stableUuid(`avail:${movie.tmdbId}:ES:${slug}:rent`),
          persistedMovieId,
          p.id,
          `${p.baseUrl}${encodedTitle}`,
          movie.audioLanguages,
          movie.subtitleLanguages,
        ]
      );
      availabilityCount++;
    }

    for (const slug of movie.availability.buy ?? []) {
      const p = platformIdByCountrySlug.get(`ES:${slug}`);
      if (!p) continue;
      await db.query(
        `INSERT INTO movie_availability (
          id, movie_id, platform_id, country_code, availability_type, deep_link,
          audio_languages, subtitle_languages, source, updated_at
        ) VALUES ($1, $2, $3, 'ES', 'buy', $4, $5::text[], $6::text[], 'seed', NOW())
        ON CONFLICT (movie_id, platform_id, country_code, availability_type) DO NOTHING`,
        [
          stableUuid(`avail:${movie.tmdbId}:ES:${slug}:buy`),
          persistedMovieId,
          p.id,
          `${p.baseUrl}${encodedTitle}`,
          movie.audioLanguages,
          movie.subtitleLanguages,
        ]
      );
      availabilityCount++;
    }

    // Disponibilidad secundaria para otros países (IT, MX, AR, US, GB)
    const internationalSlugs = [
      'netflix',
      'prime-video',
      'disney-plus',
      'max',
      'apple-tv-plus',
      'pluto-tv',
      'rakuten-tv',
      'raiplay',
    ];
    for (const country of ['IT', 'MX', 'AR', 'US', 'GB']) {
      for (const slug of movie.availability.subscription) {
        if (!internationalSlugs.includes(slug)) continue;
        const p = platformIdByCountrySlug.get(`${country}:${slug}`);
        if (!p) continue;
        await db.query(
          `INSERT INTO movie_availability (
            id, movie_id, platform_id, country_code, availability_type, deep_link,
            audio_languages, subtitle_languages, source, updated_at
          ) VALUES ($1, $2, $3, $4, 'subscription', $5, $6::text[], $7::text[], 'seed', NOW())
          ON CONFLICT (movie_id, platform_id, country_code, availability_type) DO NOTHING`,
          [
            stableUuid(`avail:${movie.tmdbId}:${country}:${slug}:sub`),
            persistedMovieId,
            p.id,
            country,
            `${p.baseUrl}${encodedTitle}`,
            movie.audioLanguages,
            movie.subtitleLanguages,
          ]
        );
        availabilityCount++;
      }
    }
  }

  return { platforms: platformCount, movies: movieCount, availability: availabilityCount };
}

export async function seedIfEmpty(db: DbClient): Promise<boolean> {
  const movieRes = await db.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM movies');
  const movieCount = Number.parseInt(movieRes.rows[0]?.count ?? '0', 10);

  const expectedEsSlugs = SEED_PLATFORMS.filter((p) => p.countryCodes.includes('ES')).length;
  const expectedItSlugs = SEED_PLATFORMS.filter((p) => p.countryCodes.includes('IT')).length;

  const platformRes = await db.query<{ country_code: string; count: string }>(
    `SELECT country_code, COUNT(*)::text AS count
     FROM streaming_platforms
     WHERE country_code IN ('ES', 'IT')
     GROUP BY country_code`
  );
  const countByCountry = new Map(
    platformRes.rows.map((r) => [r.country_code, Number.parseInt(r.count, 10)])
  );

  const missingPlatforms =
    (countByCountry.get('ES') ?? 0) < expectedEsSlugs ||
    (countByCountry.get('IT') ?? 0) < expectedItSlugs;

  if (movieCount > 0 && !missingPlatforms) return false;
  await seedDatabase(db);
  return true;
}

const isCli =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCli) {
  const db = await createDbClient(config.databaseUrl);
  try {
    await runMigrations(db);
    const result = await seedDatabase(db);
    console.log(
      `Seed completado: ${result.platforms} plataformas/país, ${result.movies} películas, ${result.availability} disponibilidades.`
    );
  } finally {
    await db.close();
  }
}
