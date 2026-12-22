import AdmZip from 'adm-zip';
import { XMLParser } from 'fast-xml-parser';

export interface ParsedLetterboxdEntry {
  title: string;
  year: number | null;
  rating1To10: number | null;
  watchedAt: Date | null;
  tmdbId: number | null;
}

export function normalizeMovieTitle(title: string): string {
  return title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Convierte puntuación de Letterboxd (0.5–5.0 estrellas) a escala interna (1–10).
 */
export function scaleLetterboxdRating(raw: number | string | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const cleaned = String(raw).trim();
  if (!cleaned) return null;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.min(10, Math.max(1, Math.round(num * 2)));
}

function parseDateSafe(raw: string | undefined | null): Date | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const d = new Date(trimmed);
  return Number.isNaN(d.getTime()) ? null : d;
}

function parseCsvRows(content: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  const text = content.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((cell) => cell.trim() !== '')) rows.push(row);
      row = [];
    } else if (ch === '\n') {
      row.push(field);
      field = '';
      if (row.some((cell) => cell.trim() !== '')) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.trim() !== '')) rows.push(row);
  }

  return rows;
}

export function parseLetterboxdCsv(content: string): ParsedLetterboxdEntry[] {
  const rows = parseCsvRows(content);
  if (rows.length < 2) return [];

  const headers = rows[0].map((h) => h.trim().toLowerCase());
  const idx = (names: string[]) => headers.findIndex((h) => names.includes(h));

  const nameIdx = idx(['name', 'title', 'película', 'pelicula']);
  const yearIdx = idx(['year', 'año', 'ano']);
  const ratingIdx = idx(['rating', 'nota', 'puntuacion']);
  const watchedIdx = idx(['watched date', 'watcheddate', 'date']);
  const tmdbIdx = idx(['tmdb id', 'tmdbid']);

  if (nameIdx === -1) return [];

  const entries: ParsedLetterboxdEntry[] = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const title = (r[nameIdx] ?? '').trim();
    if (!title) continue;

    const yearRaw = yearIdx >= 0 ? (r[yearIdx] ?? '').trim() : '';
    const parsedYear = yearRaw ? Number.parseInt(yearRaw, 10) : NaN;
    const year = Number.isFinite(parsedYear) && parsedYear >= 1888 && parsedYear <= 2100 ? parsedYear : null;

    const rating1To10 = ratingIdx >= 0 ? scaleLetterboxdRating(r[ratingIdx]) : null;
    const watchedAt = watchedIdx >= 0 ? parseDateSafe(r[watchedIdx]) : null;

    const tmdbRaw = tmdbIdx >= 0 ? (r[tmdbIdx] ?? '').trim() : '';
    const parsedTmdb = tmdbRaw ? Number.parseInt(tmdbRaw, 10) : NaN;
    const tmdbId = Number.isFinite(parsedTmdb) && parsedTmdb > 0 ? parsedTmdb : null;

    entries.push({ title, year, rating1To10, watchedAt, tmdbId });
  }

  return entries;
}

export function mergeLetterboxdEntries(entries: ParsedLetterboxdEntry[]): ParsedLetterboxdEntry[] {
  const byKey = new Map<string, ParsedLetterboxdEntry>();

  for (const entry of entries) {
    const key = `${normalizeMovieTitle(entry.title)}::${entry.year ?? 'na'}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { ...entry });
      continue;
    }

    existing.tmdbId = existing.tmdbId ?? entry.tmdbId;

    // Si hay varias visualizaciones de la misma película, priorizar siempre la más reciente y su calificación
    const entryMs = entry.watchedAt ? entry.watchedAt.getTime() : null;
    const existingMs = existing.watchedAt ? existing.watchedAt.getTime() : null;

    if (entryMs !== null && (existingMs === null || entryMs > existingMs)) {
      existing.watchedAt = entry.watchedAt;
      existing.rating1To10 = entry.rating1To10 ?? existing.rating1To10;
    } else if (entryMs !== null && existingMs !== null && entryMs === existingMs) {
      existing.rating1To10 = entry.rating1To10 ?? existing.rating1To10;
    } else if (existing.rating1To10 === null && entry.rating1To10 !== null) {
      existing.rating1To10 = entry.rating1To10;
    }
  }

  return [...byKey.values()];
}

export function parseLetterboxdZip(buffer: Buffer): ParsedLetterboxdEntry[] {
  const zip = new AdmZip(buffer);
  const allEntries: ParsedLetterboxdEntry[] = [];
  const preferredOrder = ['watched.csv', 'ratings.csv', 'diary.csv'];

  const zipEntries = zip.getEntries();
  for (const filename of preferredOrder) {
    const match = zipEntries.find((ze) => {
      const base = ze.entryName.split('/').pop()?.toLowerCase() ?? '';
      return base === filename && !ze.isDirectory;
    });
    if (!match) continue;
    const csvText = match.getData().toString('utf8');
    allEntries.push(...parseLetterboxdCsv(csvText));
  }

  // Si el ZIP tiene un único CSV con otro nombre, intentar parsearlo igualmente
  if (allEntries.length === 0) {
    for (const ze of zipEntries) {
      if (ze.isDirectory || !ze.entryName.toLowerCase().endsWith('.csv')) continue;
      if (ze.entryName.toLowerCase().includes('watchlist')) continue;
      allEntries.push(...parseLetterboxdCsv(ze.getData().toString('utf8')));
    }
  }

  return mergeLetterboxdEntries(allEntries);
}

export function parseLetterboxdRss(xml: string): ParsedLetterboxdEntry[] {
  const parser = new XMLParser({
    ignoreAttributes: false,
    removeNSPrefix: false,
    parseTagValue: true,
    trimValues: true,
  });

  const parsed = parser.parse(xml) as {
    rss?: {
      channel?: {
        item?: Array<Record<string, unknown>> | Record<string, unknown>;
      };
    };
  };

  const rawItems = parsed?.rss?.channel?.item;
  if (!rawItems) return [];
  const items = Array.isArray(rawItems) ? rawItems : [rawItems];

  const entries: ParsedLetterboxdEntry[] = [];

  for (const item of items) {
    const filmTitle = item['letterboxd:filmTitle'];
    const rawTitle = typeof filmTitle === 'string' && filmTitle.trim()
      ? filmTitle.trim()
      : typeof item.title === 'string'
        ? item.title.replace(/\s*-\s*[★½]+.*$/, '').replace(/,\s*\d{4}$/, '').trim()
        : '';

    if (!rawTitle) continue;

    const rawYear = item['letterboxd:filmYear'];
    const parsedYear = rawYear !== undefined ? Number.parseInt(String(rawYear), 10) : NaN;
    const year = Number.isFinite(parsedYear) && parsedYear >= 1888 && parsedYear <= 2100 ? parsedYear : null;

    const rating1To10 = scaleLetterboxdRating(item['letterboxd:memberRating'] as number | string | undefined);
    const watchedAt =
      parseDateSafe(item['letterboxd:watchedDate'] as string | undefined) ??
      parseDateSafe(item.pubDate as string | undefined);

    const rawTmdb = item['tmdb:movieId'];
    const parsedTmdb = rawTmdb !== undefined ? Number.parseInt(String(rawTmdb), 10) : NaN;
    const tmdbId = Number.isFinite(parsedTmdb) && parsedTmdb > 0 ? parsedTmdb : null;

    entries.push({
      title: rawTitle,
      year,
      rating1To10,
      watchedAt,
      tmdbId,
    });
  }

  return mergeLetterboxdEntries(entries);
}
