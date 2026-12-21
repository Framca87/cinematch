import * as cheerio from 'cheerio';
import { defaultSourceGuard, type SourceGuard } from '../rateLimiter.js';

export interface ImdbEnrichment {
  imdbId: string;
  imdbRating: number | null;
  ratingCount: number | null;
  runtimeMinutes: number | null;
  genres: string[];
  sourceUrl: string;
}

function parseIsoDurationMinutes(iso: string | undefined): number | null {
  if (!iso) return null;
  const match = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?/i);
  if (!match) return null;
  const hours = Number.parseInt(match[1] || '0', 10);
  const mins = Number.parseInt(match[2] || '0', 10);
  const total = hours * 60 + mins;
  return total > 0 ? total : null;
}

export function parseImdbHtml(html: string, imdbId: string, sourceUrl: string): ImdbEnrichment | null {
  try {
    const $ = cheerio.load(html);
    let rating: number | null = null;
    let ratingCount: number | null = null;
    let runtimeMinutes: number | null = null;
    let genres: string[] = [];

    $('script[type="application/ld+json"]').each((_, el) => {
      const text = $(el).html();
      if (!text) return;
      try {
        const json = JSON.parse(text) as {
          '@type'?: string;
          aggregateRating?: { ratingValue?: number | string; ratingCount?: number | string };
          duration?: string;
          genre?: string | string[];
        };
        if (json.aggregateRating?.ratingValue !== undefined) {
          const val = Number(json.aggregateRating.ratingValue);
          if (Number.isFinite(val) && val > 0 && val <= 10) {
            rating = Math.round(val * 10) / 10;
          }
        }
        if (json.aggregateRating?.ratingCount !== undefined) {
          const cnt = Number(json.aggregateRating.ratingCount);
          if (Number.isFinite(cnt) && cnt >= 0) ratingCount = Math.round(cnt);
        }
        if (json.duration) {
          runtimeMinutes = parseIsoDurationMinutes(json.duration);
        }
        if (typeof json.genre === 'string') {
          genres = [json.genre];
        } else if (Array.isArray(json.genre)) {
          genres = json.genre.filter((g): g is string => typeof g === 'string');
        }
      } catch {
        // Ignorar bloques JSON-LD malformados
      }
    });

    if (rating === null && runtimeMinutes === null && genres.length === 0) {
      return null;
    }

    return {
      imdbId,
      imdbRating: rating,
      ratingCount,
      runtimeMinutes,
      genres,
      sourceUrl,
    };
  } catch {
    return null;
  }
}

export class ImdbConnector {
  constructor(
    private fetchFn: typeof fetch = fetch,
    private guard: SourceGuard = defaultSourceGuard
  ) {}

  /**
   * Conector web de respaldo/enriquecimiento para IMDb (es-ES).
   * Ante cualquier bloqueo (403/429/CAPTCHA/timeout), retorna null sin romper el flujo.
   */
  async fetchMovieEnrichment(imdbId: string): Promise<ImdbEnrichment | null> {
    if (!/^tt\d{5,}$/.test(imdbId)) return null;
    const allowed = await this.guard.waitSlot('imdb');
    if (!allowed) return null;

    const sourceUrl = `https://www.imdb.com/es-es/title/${encodeURIComponent(imdbId)}/`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 7000);

    try {
      const response = await this.fetchFn(sourceUrl, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (compatible; CineMatchCatalogBot/1.0; +https://github.com/cinematch)',
          'Accept-Language': 'es-ES,es;q=0.9,en;q=0.7',
          Accept: 'text/html,application/xhtml+xml',
        },
        signal: controller.signal,
      });

      if (!response.ok) {
        this.guard.recordFailure('imdb', response.status);
        return null;
      }

      const html = await response.text();
      const parsed = parseImdbHtml(html, imdbId, sourceUrl);
      if (parsed) {
        this.guard.recordSuccess('imdb');
      }
      return parsed;
    } catch {
      this.guard.recordFailure('imdb');
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }
}
