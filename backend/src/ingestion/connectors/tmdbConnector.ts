import { config, hasTmdbCredentials } from '../../config.js';
import { defaultSourceGuard, type SourceGuard } from '../rateLimiter.js';

export interface TmdbSearchResult {
  tmdbId: number;
  title: string;
  originalTitle: string;
  originalLanguage: string;
  year: number | null;
  synopsis: string | null;
  posterUrl: string | null;
  tmdbRating: number | null;
}

export interface TmdbAvailabilityItem {
  providerId: number;
  providerName: string;
  slug: string;
  logoUrl: string | null;
  availabilityType: 'subscription' | 'rent' | 'buy';
  deepLink: string | null;
}

export interface TmdbMovieDetail {
  tmdbId: number;
  imdbId: string | null;
  title: string;
  originalTitle: string;
  originalLanguage: string;
  audioLanguages: string[];
  subtitleLanguages: string[];
  year: number | null;
  runtime: number | null;
  synopsis: string | null;
  genres: string[];
  director: string | null;
  cast: string[];
  posterUrl: string | null;
  backdropUrl: string | null;
  tmdbRating: number | null;
  tmdbVoteCount: number;
  popularity: number;
  availabilityByCountry: Record<string, TmdbAvailabilityItem[]>;
}

const TMDB_API_BASE = 'https://api.themoviedb.org/3';
const TMDB_IMAGE_BASE = 'https://image.tmdb.org/t/p';

function slugifyProvider(name: string): string {
  const lower = name.toLowerCase().trim();
  if (lower.includes('netflix')) return 'netflix';
  if (lower.includes('amazon prime') || lower.includes('prime video')) return 'prime-video';
  if (lower.includes('disney')) return 'disney-plus';
  if (lower === 'max' || lower.includes('hbo max')) return 'max';
  if (lower.includes('filmin')) return 'filmin';
  if (lower.includes('movistar')) return 'movistar-plus';
  if (lower.includes('apple tv')) return 'apple-tv-plus';
  if (lower.includes('skyshowtime')) return 'skyshowtime';
  if (lower.includes('rtve')) return 'rtve-play';
  if (lower.includes('atresplayer')) return 'atresplayer';
  if (lower.includes('mitele')) return 'mitele';
  if (lower.includes('3cat') || lower.includes('tv3')) return '3cat';
  if (lower.includes('eitb') || lower.includes('primeran')) return 'eitb-primeran';
  if (lower.includes('canalsur') || lower.includes('canal sur')) return 'canalsur-mas';
  if (lower.includes('agalega') || lower.includes('tvg')) return 'agalega';
  if (lower.includes('à punt') || lower.includes('a punt') || lower.includes('apunt')) return 'a-punt';
  if (lower.includes('telemadrid')) return 'telemadrid';
  if (lower.includes('aragón tv') || lower.includes('aragon tv')) return 'aragon-tv';
  if (lower.includes('tivify')) return 'tivify';
  if (lower.includes('pluto')) return 'pluto-tv';
  if (lower.includes('rakuten')) return 'rakuten-tv';
  if (lower.includes('raiplay') || lower.includes('rai play')) return 'raiplay';
  return lower.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export class TmdbConnector {
  constructor(
    private fetchFn: typeof fetch = fetch,
    private guard: SourceGuard = defaultSourceGuard
  ) {}

  isConfigured(): boolean {
    return hasTmdbCredentials();
  }

  private async requestJson<T>(endpoint: string, params: Record<string, string> = {}): Promise<T | null> {
    if (!this.isConfigured()) return null;
    const allowed = await this.guard.waitSlot('tmdb');
    if (!allowed) return null;

    const url = new URL(`${TMDB_API_BASE}${endpoint}`);
    for (const [k, v] of Object.entries(params)) {
      url.searchParams.set(k, v);
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
    };

    if (config.tmdbAccessToken) {
      headers.Authorization = `Bearer ${config.tmdbAccessToken}`;
    } else if (config.tmdbApiKey) {
      url.searchParams.set('api_key', config.tmdbApiKey);
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);

    try {
      const response = await this.fetchFn(url.toString(), { headers, signal: controller.signal });
      if (!response.ok) {
        this.guard.recordFailure('tmdb', response.status);
        return null;
      }
      this.guard.recordSuccess('tmdb');
      return (await response.json()) as T;
    } catch {
      this.guard.recordFailure('tmdb');
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }

  async searchMovies(query: string, page = 1): Promise<TmdbSearchResult[]> {
    const trimmed = query.trim();
    if (!trimmed || !this.isConfigured()) return [];

    const data = await this.requestJson<{
      results?: Array<{
        id: number;
        title?: string;
        original_title?: string;
        original_language?: string;
        release_date?: string;
        overview?: string;
        poster_path?: string | null;
        vote_average?: number;
      }>;
    }>('/search/movie', {
      query: trimmed,
      language: 'es-ES',
      include_adult: 'false',
      page: String(page),
    });

    return (data?.results ?? []).slice(0, 12).map((item) => ({
      tmdbId: item.id,
      title: item.title || item.original_title || 'Sin título',
      originalTitle: item.original_title || item.title || 'Sin título',
      originalLanguage: item.original_language || 'en',
      year: item.release_date ? Number.parseInt(item.release_date.slice(0, 4), 10) || null : null,
      synopsis: item.overview || null,
      posterUrl: item.poster_path ? `${TMDB_IMAGE_BASE}/w500${item.poster_path}` : null,
      tmdbRating: typeof item.vote_average === 'number' && item.vote_average > 0 ? Math.round(item.vote_average * 10) / 10 : null,
    }));
  }

  async getMovieDetails(tmdbId: number): Promise<TmdbMovieDetail | null> {
    if (!this.isConfigured()) return null;

    const data = await this.requestJson<{
      id: number;
      imdb_id?: string | null;
      title?: string;
      original_title?: string;
      original_language?: string;
      spoken_languages?: Array<{ iso_639_1?: string }>;
      release_date?: string;
      runtime?: number | null;
      overview?: string;
      genres?: Array<{ name: string }>;
      poster_path?: string | null;
      backdrop_path?: string | null;
      vote_average?: number;
      vote_count?: number;
      popularity?: number;
      credits?: {
        crew?: Array<{ job?: string; name?: string }>;
        cast?: Array<{ name?: string }>;
      };
      external_ids?: { imdb_id?: string | null };
      translations?: { translations?: Array<{ iso_639_1?: string }> };
      'watch/providers'?: {
        results?: Record<
          string,
          {
            link?: string;
            flatrate?: Array<{ provider_id: number; provider_name: string; logo_path?: string | null }>;
            free?: Array<{ provider_id: number; provider_name: string; logo_path?: string | null }>;
            ads?: Array<{ provider_id: number; provider_name: string; logo_path?: string | null }>;
            rent?: Array<{ provider_id: number; provider_name: string; logo_path?: string | null }>;
            buy?: Array<{ provider_id: number; provider_name: string; logo_path?: string | null }>;
          }
        >;
      };
    }>(`/movie/${tmdbId}`, {
      language: 'es-ES',
      append_to_response: 'credits,external_ids,watch/providers,translations',
    });

    if (!data?.id) return null;

    const director = data.credits?.crew?.find((c) => c.job === 'Director')?.name ?? null;
    const cast = (data.credits?.cast ?? [])
      .map((c) => c.name)
      .filter((n): n is string => Boolean(n))
      .slice(0, 8);

    const audioSet = new Set<string>();
    if (data.original_language) audioSet.add(data.original_language);
    for (const lang of data.spoken_languages ?? []) {
      if (lang.iso_639_1) audioSet.add(lang.iso_639_1);
    }

    const subtitleSet = new Set<string>(audioSet);
    for (const tr of data.translations?.translations ?? []) {
      if (tr.iso_639_1) subtitleSet.add(tr.iso_639_1);
    }

    const availabilityByCountry: Record<string, TmdbAvailabilityItem[]> = {};
    const providersRoot = data['watch/providers']?.results ?? {};
    for (const [countryCode, entry] of Object.entries(providersRoot)) {
      const items: TmdbAvailabilityItem[] = [];
      const addList = (
        list: Array<{ provider_id: number; provider_name: string; logo_path?: string | null }> | undefined,
        type: 'subscription' | 'rent' | 'buy'
      ) => {
        for (const p of list ?? []) {
          items.push({
            providerId: p.provider_id,
            providerName: p.provider_name,
            slug: slugifyProvider(p.provider_name),
            logoUrl: p.logo_path ? `${TMDB_IMAGE_BASE}/w185${p.logo_path}` : null,
            availabilityType: type,
            deepLink: entry.link || null,
          });
        }
      };

      addList(entry.flatrate, 'subscription');
      addList(entry.free, 'subscription');
      addList(entry.ads, 'subscription');
      addList(entry.rent, 'rent');
      addList(entry.buy, 'buy');
      if (items.length > 0) {
        availabilityByCountry[countryCode.toUpperCase()] = items;
      }
    }

    return {
      tmdbId: data.id,
      imdbId: data.imdb_id || data.external_ids?.imdb_id || null,
      title: data.title || data.original_title || 'Sin título',
      originalTitle: data.original_title || data.title || 'Sin título',
      originalLanguage: data.original_language || 'en',
      audioLanguages: [...audioSet],
      subtitleLanguages: [...subtitleSet],
      year: data.release_date ? Number.parseInt(data.release_date.slice(0, 4), 10) || null : null,
      runtime: typeof data.runtime === 'number' && data.runtime > 0 ? data.runtime : null,
      synopsis: data.overview || null,
      genres: (data.genres ?? []).map((g) => g.name).filter(Boolean),
      director,
      cast,
      posterUrl: data.poster_path ? `${TMDB_IMAGE_BASE}/w500${data.poster_path}` : null,
      backdropUrl: data.backdrop_path ? `${TMDB_IMAGE_BASE}/w1280${data.backdrop_path}` : null,
      tmdbRating:
        typeof data.vote_average === 'number' && data.vote_average > 0
          ? Math.round(data.vote_average * 10) / 10
          : null,
      tmdbVoteCount: data.vote_count ?? 0,
      popularity: data.popularity ?? 0,
      availabilityByCountry,
    };
  }
}
