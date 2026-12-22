import type { DbClient } from '../db/client.js';
import { LANGUAGE_LABELS } from '../db/seedData.js';
import {
  getCachedTasteProfile,
  setCachedTasteProfile,
  type TasteProfile,
} from './tasteCache.js';

export interface RecommendationFilters {
  countryCode: string;
  platformIds?: string[];
  onlyUnwatched: boolean;
  originalLanguages?: string[];
  dubMode?: 'any' | 'dubbed_es' | 'original_only';
  requireSpanishSubtitles?: boolean;
  includeGenres?: string[];
  excludeGenres?: string[];
  actors?: string[];
  actorsMatch?: 'any' | 'all';
  directors?: string[];
  yearFrom?: number | null;
  yearTo?: number | null;
  maxRuntime?: number | null;
  minRating?: number | null;
  ratingSource?: 'combined' | 'tmdb' | 'imdb';
  excludeMovieIds?: string[];
  /** Activa muestreo ponderado dentro del top de afinidad para variar recomendaciones. */
  randomize?: boolean;
}

export interface PlatformOfferDto {
  platformId: string;
  slug: string;
  name: string;
  brandColor: string | null;
  logoUrl: string | null;
  availabilityType: 'subscription' | 'rent' | 'buy';
  deepLink: string | null;
  audioLanguages: string[];
  subtitleLanguages: string[];
}

export interface RecommendedMovieDto {
  id: string;
  tmdbId: number | null;
  imdbId: string | null;
  title: string;
  originalTitle: string;
  originalLanguage: string;
  originalLanguageLabel: string;
  availableLanguages: {
    audio: string[];
    subtitles: string[];
  };
  year: number | null;
  runtime: number | null;
  synopsis: string | null;
  genres: string[];
  director: string | null;
  cast: string[];
  posterUrl: string | null;
  backdropUrl: string | null;
  tmdbRating: number | null;
  imdbRating: number | null;
  combinedRating: number | null;
  alreadyWatched: boolean;
  userRating: number | null;
  matchScore: number;
  reasons: string[];
  platforms: PlatformOfferDto[];
  otherPlatforms: PlatformOfferDto[];
}

interface WatchedRow {
  movie_id: string;
  rating_1_to_10: number | null;
  watched_at: string | Date | null;
  genres: string[] | null;
  director: string | null;
  cast: string[] | null;
  year: number | null;
  original_language: string | null;
}

/** Pesos individuales para los 5 actores principales en el perfil de gustos. */
export const ACTOR_PROFILE_WEIGHTS = [1.0, 0.85, 0.7, 0.55, 0.4] as const;

/** Multiplicadores individuales para los 5 actores principales al puntuar una candidata. */
export const ACTOR_SCORE_MULTIPLIERS = [0.9, 0.75, 0.6, 0.45, 0.3] as const;

const RECENCY_HALF_LIFE_DAYS = 365;
const RECENCY_MIN_FLOOR = 0.35;
const RECENCY_FALLBACK = 0.65;

/**
 * Calcula un factor de peso temporal (0.35–1.00) según hace cuánto se vio la película.
 * Vida media de 365 días con suelo mínimo de 0.35 para que los clásicos favoritos sigan contando.
 */
export function computeRecencyFactor(
  watchedAt: string | Date | null | undefined,
  nowMs: number = Date.now()
): number {
  if (!watchedAt) return RECENCY_FALLBACK;
  const watchedMs = watchedAt instanceof Date ? watchedAt.getTime() : new Date(watchedAt).getTime();
  if (!Number.isFinite(watchedMs)) return RECENCY_FALLBACK;
  const daysAgo = Math.max(0, (nowMs - watchedMs) / 86_400_000);
  const decay = Math.pow(0.5, daysAgo / RECENCY_HALF_LIFE_DAYS);
  return RECENCY_MIN_FLOOR + (1 - RECENCY_MIN_FLOOR) * decay;
}

/**
 * Ajuste inverso para recomendar películas YA VISTAS según su última visualización:
 * - Cuanto más reciente se vio, mayor penalización (hasta -14 puntos si se vio hoy).
 * - Cuanto más tiempo lleve sin verse, mejor (penalización tiende a 0 y suma bonus de nostalgia si gustó).
 */
export function computeRewatchAdjustment(
  lastWatchedAt: string | Date | null | undefined,
  rating: number | null | undefined,
  nowMs: number = Date.now()
): { scoreDelta: number; daysSinceLastWatch: number | null } {
  if (!lastWatchedAt) {
    return { scoreDelta: -2, daysSinceLastWatch: null };
  }
  const watchedMs =
    lastWatchedAt instanceof Date ? lastWatchedAt.getTime() : new Date(lastWatchedAt).getTime();
  if (!Number.isFinite(watchedMs)) {
    return { scoreDelta: -2, daysSinceLastWatch: null };
  }
  const daysAgo = Math.max(0, (nowMs - watchedMs) / 86_400_000);
  const recentPenalty = 14 * Math.pow(0.5, daysAgo / 180);

  let nostalgiaBonus = 0;
  if (rating !== null && rating !== undefined && rating >= 7 && daysAgo >= 365) {
    const ratingStrength = (rating - 6) / 4; // 0.25..1.0
    const ageRamp = Math.min(1, (daysAgo - 365) / 730); // alcanza el máximo a los 3 años
    nostalgiaBonus = Math.min(2.0, ratingStrength * ageRamp * 2.0);
  }

  return {
    scoreDelta: nostalgiaBonus - recentPenalty,
    daysSinceLastWatch: Math.floor(daysAgo),
  };
}

/**
 * Selecciona una película del pool aplicando aleatoriedad controlada (softmax ligero)
 * dentro de los mejores candidatos (top 5) para ofrecer variedad acorde al gusto.
 */
function pickWeightedCandidate<T extends { score: number }>(pool: T[], randomize: boolean): T | null {
  if (pool.length === 0) return null;
  pool.sort((a, b) => b.score - a.score);
  if (!randomize || pool.length === 1) return pool[0];

  const top = pool.slice(0, Math.min(5, pool.length));
  const maxScore = top[0].score;
  // Temperatura moderada: favorece claramente a las mejores sin ser siempre idéntico
  const temperature = 2.0;
  const weights = top.map((c) => Math.exp((c.score - maxScore) / temperature));
  const totalWeight = weights.reduce((acc, w) => acc + w, 0);

  let draw = Math.random() * totalWeight;
  for (let i = 0; i < top.length; i++) {
    draw -= weights[i];
    if (draw <= 0) return top[i];
  }
  return top[0];
}

interface CandidateRow {
  id: string;
  tmdb_id: number | null;
  imdb_id: string | null;
  title: string;
  original_title: string;
  original_language: string;
  available_languages: { audio?: string[]; subtitles?: string[] } | null;
  year: number | null;
  runtime: number | null;
  synopsis: string | null;
  genres: string[] | null;
  director: string | null;
  cast: string[] | null;
  poster_url: string | null;
  backdrop_url: string | null;
  tmdb_rating: string | number | null;
  imdb_rating: string | number | null;
  popularity: string | number | null;
}

interface AvailabilityRow {
  movie_id: string;
  platform_id: string;
  slug: string;
  name: string;
  brand_color: string | null;
  logo_url: string | null;
  availability_type: 'subscription' | 'rent' | 'buy';
  deep_link: string | null;
  audio_languages: string[] | null;
  subtitle_languages: string[] | null;
}

function toNum(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function addWeight<K>(map: Map<K, number>, key: K, delta: number): void {
  map.set(key, (map.get(key) ?? 0) + delta);
}

function sortedTopKeys<K>(map: Map<K, number>, limit: number): K[] {
  return [...map.entries()]
    .filter(([, weight]) => weight > 0.2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([key]) => key);
}

export async function buildTasteProfile(db: DbClient, userId: string): Promise<TasteProfile> {
  const cached = getCachedTasteProfile(userId);
  if (cached) return cached;

  const res = await db.query<WatchedRow>(
    `SELECT w.movie_id, w.rating_1_to_10, w.watched_at, m.genres, m.director, m."cast", m.year, m.original_language
     FROM user_watched_movies w
     INNER JOIN movies m ON m.id = w.movie_id
     WHERE w.user_id = $1
     ORDER BY w.watched_at DESC, w.updated_at DESC`,
    [userId]
  );

  const genreWeights = new Map<string, number>();
  const directorWeights = new Map<string, number>();
  const actorWeights = new Map<string, number>();
  const decadeWeights = new Map<number, number>();
  const languageWeights = new Map<string, number>();

  let watchedCount = 0;
  let ratedCount = 0;
  let ratingSum = 0;
  const nowMs = Date.now();
  const seenMovies = new Set<string>();

  for (const row of res.rows) {
    // Si hubiera varios registros de la misma película, solo cuenta su última visualización y calificación
    if (seenMovies.has(row.movie_id)) continue;
    seenMovies.add(row.movie_id);
    watchedCount++;
    // Centramos las notas alrededor de 5.5 para premiar 7-10 y penalizar 1-4.
    // Si una película está vista sin nota, aporta afinidad positiva leve (+0.4).
    const baseDelta =
      row.rating_1_to_10 !== null && row.rating_1_to_10 !== undefined
        ? (row.rating_1_to_10 - 5.5) / 2.2
        : 0.4;

    const recencyFactor = computeRecencyFactor(row.watched_at, nowMs);
    const delta = baseDelta * recencyFactor;

    if (row.rating_1_to_10 !== null && row.rating_1_to_10 !== undefined) {
      ratedCount++;
      ratingSum += row.rating_1_to_10;
    }

    for (const genre of row.genres ?? []) {
      addWeight(genreWeights, genre, delta);
    }

    if (row.director) {
      addWeight(directorWeights, row.director, delta * 1.45);
    }

    // 5 variables individuales para el reparto (peso decreciente según protagonismo)
    const castList = row.cast ?? [];
    for (let slot = 0; slot < Math.min(5, castList.length); slot++) {
      const actor = castList[slot];
      if (!actor) continue;
      addWeight(actorWeights, actor, delta * ACTOR_PROFILE_WEIGHTS[slot]);
    }

    if (row.year) {
      const decade = Math.floor(row.year / 10) * 10;
      addWeight(decadeWeights, decade, delta * 0.45);
    }

    if (row.original_language) {
      addWeight(languageWeights, row.original_language.toLowerCase(), delta * 0.35);
    }
  }

  const profile: TasteProfile = {
    userId,
    watchedCount,
    ratedCount,
    averageRating: ratedCount > 0 ? Math.round((ratingSum / ratedCount) * 10) / 10 : null,
    genreWeights,
    directorWeights,
    actorWeights,
    decadeWeights,
    languageWeights,
    topGenres: sortedTopKeys(genreWeights, 4),
    topDirectors: sortedTopKeys(directorWeights, 3),
    topActors: sortedTopKeys(actorWeights, 5),
    builtAt: Date.now(),
  };

  setCachedTasteProfile(profile);
  return profile;
}

function getCombinedRating(tmdb: number | null, imdb: number | null): number | null {
  if (tmdb !== null && imdb !== null) {
    return Math.round(((tmdb + imdb) / 2) * 10) / 10;
  }
  return tmdb ?? imdb ?? null;
}

function hasLanguage(list: string[] | undefined, code: string): boolean {
  if (!list || list.length === 0) return false;
  const target = code.toLowerCase();
  return list.some((l) => l.toLowerCase().startsWith(target));
}

export async function getNextRecommendation(
  db: DbClient,
  userId: string,
  filters: RecommendationFilters
): Promise<{
  recommendation: RecommendedMovieDto | null;
  totalCandidates: number;
  skippedCount: number;
  relaxedFilters: boolean;
  fallbackReason: string | null;
  tasteSummary: {
    watchedCount: number;
    ratedCount: number;
    averageRating: number | null;
    topGenres: string[];
    topDirectors: string[];
    topActors: string[];
  };
}> {
  const countryCode = (filters.countryCode || 'ES').toUpperCase();
  const profile = await buildTasteProfile(db, userId);
  const nowMs = Date.now();

  // Obtener plataformas seleccionadas: o bien las del filtro, o las del perfil del usuario
  let effectivePlatformIds = filters.platformIds;
  if (!effectivePlatformIds) {
    const upRes = await db.query<{ platform_id: string }>(
      `SELECT up.platform_id
       FROM user_platforms up
       INNER JOIN streaming_platforms sp ON sp.id = up.platform_id
       WHERE up.user_id = $1 AND sp.country_code = $2`,
      [userId, countryCode]
    );
    effectivePlatformIds = upRes.rows.map((r) => r.platform_id);
  }

  // Historial de películas vistas del usuario (ordenado por última visualización; si hubiera repetidas, solo la última)
  const watchedRes = await db.query<{
    movie_id: string;
    rating_1_to_10: number | null;
    watched_at: string | Date | null;
  }>(
    `SELECT movie_id, rating_1_to_10, watched_at
     FROM user_watched_movies
     WHERE user_id = $1
     ORDER BY watched_at DESC, updated_at DESC`,
    [userId]
  );
  const watchedMap = new Map<string, { rating: number | null; lastWatchedAt: string | Date | null }>();
  for (const r of watchedRes.rows) {
    if (!watchedMap.has(r.movie_id)) {
      watchedMap.set(r.movie_id, { rating: r.rating_1_to_10, lastWatchedAt: r.watched_at });
    }
  }

  // Feedback del usuario (not_interested / skipped)
  const feedbackRes = await db.query<{
    movie_id: string;
    status: string;
    updated_at: string | Date;
  }>(
    'SELECT movie_id, status, updated_at FROM recommendation_feedback WHERE user_id = $1',
    [userId]
  );
  const notInterestedIds = new Set<string>();
  const skippedAtMap = new Map<string, number>();
  for (const f of feedbackRes.rows) {
    if (f.status === 'not_interested') {
      notInterestedIds.add(f.movie_id);
    } else if (f.status === 'skipped') {
      skippedAtMap.set(f.movie_id, new Date(f.updated_at).getTime());
    }
  }

  // Cargar películas candidatas y disponibilidades en el país solicitado
  const moviesRes = await db.query<CandidateRow>(
    `SELECT id, tmdb_id, imdb_id, title, original_title, original_language,
            available_languages, year, runtime, synopsis, genres, director, "cast",
            poster_url, backdrop_url, tmdb_rating, imdb_rating, popularity
     FROM movies`
  );

  const availRes = await db.query<AvailabilityRow>(
    `SELECT ma.movie_id, ma.platform_id, sp.slug, sp.name, sp.brand_color, sp.logo_url,
            ma.availability_type, ma.deep_link, ma.audio_languages, ma.subtitle_languages
     FROM movie_availability ma
     INNER JOIN streaming_platforms sp ON sp.id = ma.platform_id
     WHERE ma.country_code = $1`,
    [countryCode]
  );

  const availByMovie = new Map<string, PlatformOfferDto[]>();
  for (const a of availRes.rows) {
    const list = availByMovie.get(a.movie_id) ?? [];
    list.push({
      platformId: a.platform_id,
      slug: a.slug,
      name: a.name,
      brandColor: a.brand_color,
      logoUrl: a.logo_url,
      availabilityType: a.availability_type,
      deepLink: a.deep_link,
      audioLanguages: a.audio_languages ?? [],
      subtitleLanguages: a.subtitle_languages ?? [],
    });
    availByMovie.set(a.movie_id, list);
  }

  const selectedPlatformSet = new Set(effectivePlatformIds);
  const langSet = new Set((filters.originalLanguages ?? []).map((l) => l.toLowerCase()));
  const includeGenres = (filters.includeGenres ?? []).map((g) => g.toLowerCase());
  const excludeGenres = new Set((filters.excludeGenres ?? []).map((g) => g.toLowerCase()));
  const filterActors = (filters.actors ?? []).map((a) => a.trim().toLowerCase()).filter(Boolean);
  const filterDirectors = new Set((filters.directors ?? []).map((d) => d.trim().toLowerCase()).filter(Boolean));
  const actorsMatch = filters.actorsMatch ?? 'any';
  const sessionExclude = new Set(filters.excludeMovieIds ?? []);
  const ratingSource = filters.ratingSource ?? 'combined';

  interface ScoredCandidate {
    movie: CandidateRow;
    score: number;
    matchScore: number;
    reasons: string[];
    matchedPlatforms: PlatformOfferDto[];
    otherPlatforms: PlatformOfferDto[];
    tmdbRating: number | null;
    imdbRating: number | null;
    combinedRating: number | null;
    skipped: boolean;
    alreadyWatched: boolean;
    userRating: number | null;
  }

  interface EvalOptions {
    respectOnlyUnwatched: boolean;
    respectSelectedPlatforms: boolean;
    requireAnySubscription: boolean;
    respectLanguage: boolean;
    respectAudioSubs: boolean;
    respectIncludeGenres: boolean;
    respectExcludeGenres: boolean;
    respectActorsDirectors: boolean;
    respectSecondary: boolean; // yearFrom, yearTo, maxRuntime, minRating
    allowSkipped: boolean;
    respectSessionExclude: boolean;
    matchPenalty: number;
  }

  function formatRewatchAge(days: number): string {
    if (days >= 365) {
      const years = Math.floor(days / 365);
      return years === 1 ? 'más de 1 año' : `más de ${years} años`;
    }
    if (days >= 30) {
      const months = Math.floor(days / 30);
      return months === 1 ? '1 mes' : `${months} meses`;
    }
    return days <= 1 ? 'muy poco' : `${days} días`;
  }

  function evaluatePool(opts: EvalOptions): ScoredCandidate[] {
    const out: ScoredCandidate[] = [];

    for (const movie of moviesRes.rows) {
      // Nunca recomendar películas descartadas como "No me interesa"
      if (notInterestedIds.has(movie.id)) continue;

      // No repetir películas pasadas en esta misma sesión
      if (opts.respectSessionExclude && sessionExclude.has(movie.id)) continue;

      const isSkipped = skippedAtMap.has(movie.id);
      if (!opts.allowSkipped && isSkipped) continue;

      const watchedEntry = watchedMap.get(movie.id);
      const alreadyWatched = watchedEntry !== undefined;
      if (opts.respectOnlyUnwatched && filters.onlyUnwatched && alreadyWatched) continue;

      const allOffers = availByMovie.get(movie.id) ?? [];
      const subOffers = allOffers.filter((o) => o.availabilityType === 'subscription');
      let matchedPlatforms: PlatformOfferDto[];
      let otherPlatforms: PlatformOfferDto[];

      if (opts.respectSelectedPlatforms && selectedPlatformSet.size > 0) {
        matchedPlatforms = subOffers.filter((o) => selectedPlatformSet.has(o.platformId));
        if (matchedPlatforms.length === 0) continue;
        otherPlatforms = allOffers.filter(
          (o) => !selectedPlatformSet.has(o.platformId) || o.availabilityType !== 'subscription'
        );
      } else if (opts.requireAnySubscription) {
        if (subOffers.length === 0) continue;
        matchedPlatforms = subOffers;
        otherPlatforms = allOffers.filter((o) => o.availabilityType !== 'subscription');
      } else {
        matchedPlatforms = subOffers.length > 0 ? subOffers : allOffers;
        otherPlatforms = subOffers.length > 0 ? allOffers.filter((o) => o.availabilityType !== 'subscription') : [];
      }

      const origLang = (movie.original_language || '').toLowerCase();
      if (opts.respectLanguage && langSet.size > 0 && !langSet.has(origLang)) continue;

      if (opts.respectAudioSubs) {
        const audioLangs = [
          ...(movie.available_languages?.audio ?? []),
          ...matchedPlatforms.flatMap((p) => p.audioLanguages),
        ];
        const subLangs = [
          ...(movie.available_languages?.subtitles ?? []),
          ...matchedPlatforms.flatMap((p) => p.subtitleLanguages),
        ];

        if (filters.dubMode === 'dubbed_es') {
          const hasSpanishAudio = origLang === 'es' || hasLanguage(audioLangs, 'es');
          if (!hasSpanishAudio) continue;
        }

        if (filters.requireSpanishSubtitles) {
          const hasSpanishSubs = origLang === 'es' || hasLanguage(subLangs, 'es');
          if (!hasSpanishSubs) continue;
        }
      }

      const movieGenres = movie.genres ?? [];
      const movieGenresLower = movieGenres.map((g) => g.toLowerCase());
      if (
        opts.respectExcludeGenres &&
        excludeGenres.size > 0 &&
        movieGenresLower.some((g) => excludeGenres.has(g))
      ) {
        continue;
      }
      if (
        opts.respectIncludeGenres &&
        includeGenres.length > 0 &&
        !includeGenres.some((g) => movieGenresLower.includes(g))
      ) {
        continue;
      }

      if (opts.respectActorsDirectors) {
        if (filterActors.length > 0) {
          const movieCastLower = (movie.cast ?? []).map((a) => a.trim().toLowerCase());
          const matchesActor =
            actorsMatch === 'all'
              ? filterActors.every((a) => movieCastLower.includes(a))
              : filterActors.some((a) => movieCastLower.includes(a));
          if (!matchesActor) continue;
        }

        if (filterDirectors.size > 0) {
          const movieDirectorLower = (movie.director ?? '').trim().toLowerCase();
          if (!movieDirectorLower || !filterDirectors.has(movieDirectorLower)) continue;
        }
      }

      const tmdbRating = toNum(movie.tmdb_rating);
      const imdbRating = toNum(movie.imdb_rating);
      const combinedRating = getCombinedRating(tmdbRating, imdbRating);

      if (opts.respectSecondary) {
        if (filters.yearFrom && (!movie.year || movie.year < filters.yearFrom)) continue;
        if (filters.yearTo && (!movie.year || movie.year > filters.yearTo)) continue;
        if (filters.maxRuntime && (!movie.runtime || movie.runtime > filters.maxRuntime)) continue;

        if (filters.minRating && filters.minRating > 0) {
          const metric =
            ratingSource === 'tmdb'
              ? tmdbRating
              : ratingSource === 'imdb'
                ? imdbRating
                : combinedRating;
          if (metric === null || metric < filters.minRating) continue;
        }
      }

      // Puntuación personalizada según el historial del usuario
      const baseQuality = (combinedRating ?? 6.5) * 1.15;
      const popBoost = Math.min(2.0, (toNum(movie.popularity) ?? 0) / 100);
      let affinity = 0;
      const reasons: string[] = [];

      // Director favorito
      if (movie.director) {
        const dirW = profile.directorWeights.get(movie.director) ?? 0;
        if (dirW !== 0) {
          affinity += dirW * 2.2;
          if (dirW > 0.5) {
            reasons.push(`Te gustó el cine de ${movie.director}`);
          }
        }
      }

      // Afinidad de géneros
      let genreAffinitySum = 0;
      const likedMatchingGenres: string[] = [];
      for (const genre of movieGenres) {
        const gW = profile.genreWeights.get(genre) ?? 0;
        genreAffinitySum += gW;
        if (gW > 0.4) likedMatchingGenres.push(genre);
      }
      if (movieGenres.length > 0) {
        affinity += (genreAffinitySum / Math.sqrt(movieGenres.length)) * 1.6;
      }
      if (likedMatchingGenres.length > 0) {
        reasons.push(`Encaja con tus géneros favoritos: ${likedMatchingGenres.slice(0, 2).join(', ')}`);
      }

      // Afinidad de reparto: 5 variables independientes (una por cada actor principal)
      const candidateCast = movie.cast ?? [];
      const likedActors: Array<{ name: string; contribution: number }> = [];
      for (let slot = 0; slot < Math.min(5, candidateCast.length); slot++) {
        const actor = candidateCast[slot];
        if (!actor) continue;
        const aW = profile.actorWeights.get(actor) ?? 0;
        if (aW === 0) continue;
        const contribution = aW * ACTOR_SCORE_MULTIPLIERS[slot];
        affinity += contribution;
        if (contribution > 0.25) {
          likedActors.push({ name: actor, contribution });
        }
      }
      if (likedActors.length > 0 && reasons.length < 3) {
        likedActors.sort((a, b) => b.contribution - a.contribution);
        reasons.push(`Con ${likedActors[0].name}, presente en títulos que valoraste bien`);
      }

      // Afinidad por década e idioma
      if (movie.year) {
        const decade = Math.floor(movie.year / 10) * 10;
        const dW = profile.decadeWeights.get(decade) ?? 0;
        affinity += dW * 0.7;
        if (dW > 0.6 && reasons.length < 3) {
          reasons.push(`De una época que sueles disfrutar (años ${decade})`);
        }
      }

      const lW = profile.languageWeights.get(origLang) ?? 0;
      affinity += lW * 0.6;
      if (lW > 0.6 && reasons.length < 3) {
        reasons.push(`En idioma original ${LANGUAGE_LABELS[origLang] || origLang.toUpperCase()}`);
      }

      // Peso inverso por última visualización si ya fue vista (cuanto más tiempo lleve sin verse, mejor)
      let rewatchDelta = 0;
      if (alreadyWatched && watchedEntry) {
        const rewatch = computeRewatchAdjustment(watchedEntry.lastWatchedAt, watchedEntry.rating, nowMs);
        rewatchDelta = rewatch.scoreDelta;
        if (rewatch.daysSinceLastWatch !== null && rewatch.daysSinceLastWatch >= 180) {
          const ageLabel = formatRewatchAge(rewatch.daysSinceLastWatch);
          const ratingTxt = watchedEntry.rating ? ` (la valoraste con ${watchedEntry.rating}/10)` : '';
          reasons.unshift(`Hace ${ageLabel} desde tu último visionado${ratingTxt}`);
        }
      }

      if (reasons.length === 0) {
        if (combinedRating !== null && combinedRating >= 8.0) {
          reasons.push(`Excelente valoración crítica (${combinedRating}/10)`);
        } else {
          reasons.push('Disponible en el catálogo para ti');
        }
        if (profile.watchedCount === 0) {
          reasons.push('Valora películas o conecta Letterboxd para afinar tus recomendaciones');
        }
      }

      const totalScore =
        baseQuality + popBoost + affinity + rewatchDelta - (isSkipped ? 25 : 0);

      const normalizedMatch = Math.round(
        Math.max(
          35,
          Math.min(
            99,
            64 + (combinedRating ?? 7) * 2.1 + affinity * 2.8 - opts.matchPenalty + Math.min(4, rewatchDelta * 0.5)
          )
        )
      );

      out.push({
        movie,
        score: totalScore,
        matchScore: normalizedMatch,
        reasons: reasons.slice(0, 3),
        matchedPlatforms,
        otherPlatforms,
        tmdbRating,
        imdbRating,
        combinedRating,
        skipped: isSkipped,
        alreadyWatched,
        userRating: watchedEntry?.rating ?? null,
      });
    }

    return out;
  }

  // Cascada progresiva: garantiza que el recomendador NUNCA se quede sin ideas
  // y NUNCA repita una película de la misma sesión mientras exista otra candidata en catálogo.
  const cascade: Array<{
    opts: EvalOptions;
    relaxed: boolean;
    reason: string | null;
  }> = [
    // Nivel 0: coincidencia exacta
    {
      relaxed: false,
      reason: null,
      opts: {
        respectOnlyUnwatched: true,
        respectSelectedPlatforms: true,
        requireAnySubscription: true,
        respectLanguage: true,
        respectAudioSubs: true,
        respectIncludeGenres: true,
        respectExcludeGenres: true,
        respectActorsDirectors: true,
        respectSecondary: true,
        allowSkipped: false,
        respectSessionExclude: true,
        matchPenalty: 0,
      },
    },
    // Nivel 1: recuperar películas omitidas en sesiones anteriores (manteniendo sessionExclude)
    {
      relaxed: false,
      reason: null,
      opts: {
        respectOnlyUnwatched: true,
        respectSelectedPlatforms: true,
        requireAnySubscription: true,
        respectLanguage: true,
        respectAudioSubs: true,
        respectIncludeGenres: true,
        respectExcludeGenres: true,
        respectActorsDirectors: true,
        respectSecondary: true,
        allowSkipped: true,
        respectSessionExclude: true,
        matchPenalty: 2,
      },
    },
    // Nivel 2: relajar filtros secundarios (año, duración, nota mínima, doblaje/subtítulos)
    {
      relaxed: true,
      reason:
        'No quedaban coincidencias exactas en esta sesión. Ampliamos año, duración, nota mínima o audio/subtítulos.',
      opts: {
        respectOnlyUnwatched: true,
        respectSelectedPlatforms: true,
        requireAnySubscription: true,
        respectLanguage: true,
        respectAudioSubs: false,
        respectIncludeGenres: true,
        respectExcludeGenres: true,
        respectActorsDirectors: true,
        respectSecondary: false,
        allowSkipped: true,
        respectSessionExclude: true,
        matchPenalty: 8,
      },
    },
    // Nivel 3: abrir a otras plataformas manteniendo idioma y géneros excluidos
    {
      relaxed: true,
      reason:
        'No quedaban más opciones en tus plataformas elegidas con estos filtros. Te sugerimos una alternativa del catálogo.',
      opts: {
        respectOnlyUnwatched: true,
        respectSelectedPlatforms: false,
        requireAnySubscription: false,
        respectLanguage: true,
        respectAudioSubs: false,
        respectIncludeGenres: true,
        respectExcludeGenres: true,
        respectActorsDirectors: true,
        respectSecondary: false,
        allowSkipped: true,
        respectSessionExclude: true,
        matchPenalty: 12,
      },
    },
    // Nivel 4: relajar idioma, géneros incluidos y actor/director (manteniendo excludeGenres)
    {
      relaxed: true,
      reason:
        'Agotaste las opciones con tus filtros actuales en esta sesión. Te proponemos una película afín ampliando idioma, género o reparto.',
      opts: {
        respectOnlyUnwatched: true,
        respectSelectedPlatforms: false,
        requireAnySubscription: false,
        respectLanguage: false,
        respectAudioSubs: false,
        respectIncludeGenres: false,
        respectExcludeGenres: true,
        respectActorsDirectors: false,
        respectSecondary: false,
        allowSkipped: true,
        respectSessionExclude: true,
        matchPenalty: 16,
      },
    },
    // Nivel 5: cualquier película no vista no descartada (sin repetir en esta sesión)
    {
      relaxed: true,
      reason:
        'Ampliando al resto del catálogo no visto para seguir ofreciéndote ideas en esta sesión.',
      opts: {
        respectOnlyUnwatched: true,
        respectSelectedPlatforms: false,
        requireAnySubscription: false,
        respectLanguage: false,
        respectAudioSubs: false,
        respectIncludeGenres: false,
        respectExcludeGenres: false,
        respectActorsDirectors: false,
        respectSecondary: false,
        allowSkipped: true,
        respectSessionExclude: true,
        matchPenalty: 20,
      },
    },
    // Nivel 6: permitir películas ya vistas (priorizando las vistas hace más tiempo, sin repetir en sesión)
    {
      relaxed: true,
      reason:
        'Has recorrido todas las películas no vistas en esta sesión. Te proponemos un re-visionado que hace tiempo no ves.',
      opts: {
        respectOnlyUnwatched: false,
        respectSelectedPlatforms: false,
        requireAnySubscription: false,
        respectLanguage: false,
        respectAudioSubs: false,
        respectIncludeGenres: false,
        respectExcludeGenres: false,
        respectActorsDirectors: false,
        respectSecondary: false,
        allowSkipped: true,
        respectSessionExclude: true,
        matchPenalty: 18,
      },
    },
    // Nivel 7: último recurso absoluto si se recorrió el 100% del catálogo en una sola sesión
    {
      relaxed: true,
      reason:
        'Has recorrido todo el catálogo disponible en esta sesión. Volvemos a proponerte una de las mejores opciones.',
      opts: {
        respectOnlyUnwatched: false,
        respectSelectedPlatforms: false,
        requireAnySubscription: false,
        respectLanguage: false,
        respectAudioSubs: false,
        respectIncludeGenres: false,
        respectExcludeGenres: false,
        respectActorsDirectors: false,
        respectSecondary: false,
        allowSkipped: true,
        respectSessionExclude: false,
        matchPenalty: 20,
      },
    },
  ];

  let chosenPool: ScoredCandidate[] = [];
  let relaxedFilters = false;
  let fallbackReason: string | null = null;

  for (let level = 0; level < cascade.length; level++) {
    const step = cascade[level];
    let pool = evaluatePool(step.opts);
    // En el último recurso absoluto (nivel 7), evitar devolver la misma película recién pasada si hay >1
    if (level === cascade.length - 1 && pool.length > 1) {
      const lastExcludedId = filters.excludeMovieIds?.at(-1) ?? null;
      if (lastExcludedId) {
        const filtered = pool.filter((c) => c.movie.id !== lastExcludedId);
        if (filtered.length > 0) pool = filtered;
      }
    }
    if (pool.length > 0) {
      chosenPool = pool;
      relaxedFilters = step.relaxed;
      fallbackReason = step.reason;
      break;
    }
  }

  const best = pickWeightedCandidate(chosenPool, Boolean(filters.randomize));

  const tasteSummary = {
    watchedCount: profile.watchedCount,
    ratedCount: profile.ratedCount,
    averageRating: profile.averageRating,
    topGenres: profile.topGenres,
    topDirectors: profile.topDirectors,
    topActors: profile.topActors,
  };

  if (!best) {
    return {
      recommendation: null,
      totalCandidates: 0,
      skippedCount: skippedAtMap.size,
      relaxedFilters,
      fallbackReason,
      tasteSummary,
    };
  }

  const origCode = (best.movie.original_language || 'en').toLowerCase();

  return {
    recommendation: {
      id: best.movie.id,
      tmdbId: best.movie.tmdb_id,
      imdbId: best.movie.imdb_id,
      title: best.movie.title,
      originalTitle: best.movie.original_title,
      originalLanguage: origCode,
      originalLanguageLabel: LANGUAGE_LABELS[origCode] || origCode.toUpperCase(),
      availableLanguages: {
        audio: best.movie.available_languages?.audio ?? [],
        subtitles: best.movie.available_languages?.subtitles ?? [],
      },
      year: best.movie.year,
      runtime: best.movie.runtime,
      synopsis: best.movie.synopsis,
      genres: best.movie.genres ?? [],
      director: best.movie.director,
      cast: best.movie.cast ?? [],
      posterUrl: best.movie.poster_url,
      backdropUrl: best.movie.backdrop_url,
      tmdbRating: best.tmdbRating,
      imdbRating: best.imdbRating,
      combinedRating: best.combinedRating,
      alreadyWatched: best.alreadyWatched,
      userRating: best.userRating,
      matchScore: best.matchScore,
      reasons: best.reasons,
      platforms: best.matchedPlatforms,
      otherPlatforms: best.otherPlatforms.slice(0, 4),
    },
    totalCandidates: chosenPool.length,
    skippedCount: chosenPool.filter((c) => c.skipped).length,
    relaxedFilters,
    fallbackReason,
    tasteSummary,
  };
}
