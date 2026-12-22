export interface User {
  id: string;
  email: string;
  displayName: string | null;
  letterboxdUsername: string | null;
  letterboxdLastSyncedAt: string | null;
  preferredCountryCode: string;
  createdAt: string;
}

export interface StreamingPlatform {
  id: string;
  slug: string;
  name: string;
  logoUrl: string | null;
  brandColor: string | null;
  countryCode: string;
}

export interface CountryOption {
  code: string;
  label: string;
}

export interface LanguageOption {
  code: string;
  label: string;
}

export interface PlatformOffer {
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

export interface RecommendedMovie {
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
  platforms: PlatformOffer[];
  otherPlatforms: PlatformOffer[];
}

export interface RecommendationResponse {
  recommendation: RecommendedMovie | null;
  totalCandidates: number;
  skippedCount: number;
  relaxedFilters?: boolean;
  fallbackReason?: string | null;
  tasteSummary: {
    watchedCount: number;
    ratedCount: number;
    averageRating: number | null;
    topGenres: string[];
    topDirectors: string[];
    topActors: string[];
  };
}

export interface NotInterestedItem {
  movieId: string;
  title: string;
  originalTitle: string;
  originalLanguage: string;
  year: number | null;
  director: string | null;
  genres: string[];
  posterUrl: string | null;
  dismissedAt: string;
}

export interface WatchedMovieItem {
  id: string;
  movieId: string;
  tmdbId: number | null;
  imdbId: string | null;
  title: string;
  originalTitle: string;
  originalLanguage: string;
  originalLanguageLabel: string;
  year: number | null;
  runtime: number | null;
  genres: string[];
  director: string | null;
  posterUrl: string | null;
  tmdbRating: number | null;
  imdbRating: number | null;
  rating: number | null;
  watchedAt: string;
  source: 'letterboxd' | 'manual' | 'recommendation';
}

export interface WatchedStats {
  total: number;
  rated: number;
  averageRating: number | null;
  bySource: {
    letterboxd: number;
    manual: number;
    recommendation: number;
  };
}

export interface MovieSearchResult {
  id: string;
  tmdbId: number | null;
  imdbId: string | null;
  title: string;
  originalTitle: string;
  originalLanguage: string;
  originalLanguageLabel: string;
  year: number | null;
  runtime: number | null;
  synopsis: string | null;
  genres: string[];
  director: string | null;
  posterUrl: string | null;
  tmdbRating: number | null;
  imdbRating: number | null;
  alreadyWatched: boolean;
  source: 'local' | 'tmdb';
}

export interface ConnectorStatus {
  tmdb: { configured: boolean; ttlHours: number; circuit: { open: boolean; failures: number } };
  imdb: { configured: boolean; mode: string; ttlHours: number; circuit: { open: boolean; failures: number } };
  justwatch: { configured: boolean; mode: string; ttlHours: number; circuit: { open: boolean; failures: number } };
  letterboxd: { configured: boolean; mode: string; ttlHours: number; circuit: { open: boolean; failures: number } };
}
