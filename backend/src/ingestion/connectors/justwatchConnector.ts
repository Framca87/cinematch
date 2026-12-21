import * as cheerio from 'cheerio';
import { defaultSourceGuard, type SourceGuard } from '../rateLimiter.js';

export interface JustWatchOffer {
  providerSlug: string;
  providerName: string;
  availabilityType: 'subscription' | 'rent' | 'buy';
  deepLink: string | null;
}

const LOCALE_SEGMENT: Record<string, string> = {
  ES: 'es',
  IT: 'it',
  MX: 'mx',
  AR: 'ar',
  US: 'us',
  GB: 'uk',
};

function slugifyJustWatchProvider(name: string): string {
  const lower = name.toLowerCase().trim();
  if (lower.includes('netflix')) return 'netflix';
  if (lower.includes('prime')) return 'prime-video';
  if (lower.includes('disney')) return 'disney-plus';
  if (lower === 'max' || lower.includes('hbo')) return 'max';
  if (lower.includes('filmin')) return 'filmin';
  if (lower.includes('movistar')) return 'movistar-plus';
  if (lower.includes('apple')) return 'apple-tv-plus';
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

export class JustWatchConnector {
  constructor(
    private fetchFn: typeof fetch = fetch,
    private guard: SourceGuard = defaultSourceGuard
  ) {}

  /**
   * Conector de respaldo para consultar disponibilidad regional en JustWatch.
   * Si la web devuelve 403/429/timeout o cambia estructura, devuelve null (fallback silencioso a TMDb).
   */
  async fetchRegionalOffers(title: string, year: number | null, countryCode = 'ES'): Promise<JustWatchOffer[] | null> {
    const locale = LOCALE_SEGMENT[countryCode.toUpperCase()] || 'es';
    const allowed = await this.guard.waitSlot('justwatch');
    if (!allowed) return null;

    const searchUrl = `https://www.justwatch.com/${locale}/buscar?q=${encodeURIComponent(title)}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 7000);

    try {
      const response = await this.fetchFn(searchUrl, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (compatible; CineMatchAvailabilityBot/1.0; +https://github.com/cinematch)',
          'Accept-Language': 'es-ES,es;q=0.9',
          Accept: 'text/html,application/xhtml+xml',
        },
        signal: controller.signal,
      });

      if (!response.ok) {
        this.guard.recordFailure('justwatch', response.status);
        return null;
      }

      const html = await response.text();
      const $ = cheerio.load(html);
      const offers: JustWatchOffer[] = [];
      const seen = new Set<string>();

      // Extraer enlaces de proveedores si están presentes en la respuesta HTML
      $('a[href*="justwatch.com"], a[data-testid*="offer"]').each((_, el) => {
        const providerName = ($(el).attr('aria-label') || $(el).find('img').attr('alt') || '').trim();
        const href = $(el).attr('href') || null;
        if (!providerName) return;
        const slug = slugifyJustWatchProvider(providerName);
        if (!slug || seen.has(slug)) return;
        seen.add(slug);
        offers.push({
          providerSlug: slug,
          providerName,
          availabilityType: 'subscription',
          deepLink: href && href.startsWith('http') ? href : searchUrl,
        });
      });

      // Solo marcamos éxito si respondió correctamente; el caller hace fallback a TMDb si offers está vacío
      this.guard.recordSuccess('justwatch');
      if (offers.length === 0) return null;

      void year; // reservado para desambiguación de edición/remake
      return offers;
    } catch {
      this.guard.recordFailure('justwatch');
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }
}
