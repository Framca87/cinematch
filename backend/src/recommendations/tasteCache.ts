export interface TasteProfile {
  userId: string;
  watchedCount: number;
  ratedCount: number;
  averageRating: number | null;
  genreWeights: Map<string, number>;
  directorWeights: Map<string, number>;
  actorWeights: Map<string, number>;
  decadeWeights: Map<number, number>;
  languageWeights: Map<string, number>;
  topGenres: string[];
  topDirectors: string[];
  topActors: string[];
  builtAt: number;
}

const tasteCache = new Map<string, TasteProfile>();
const TASTE_TTL_MS = 10 * 60 * 1000;

export function getCachedTasteProfile(userId: string): TasteProfile | null {
  const profile = tasteCache.get(userId);
  if (!profile) return null;
  if (Date.now() - profile.builtAt > TASTE_TTL_MS) {
    tasteCache.delete(userId);
    return null;
  }
  return profile;
}

export function setCachedTasteProfile(profile: TasteProfile): void {
  tasteCache.set(profile.userId, profile);
}

export function invalidateUserTasteProfile(userId: string): void {
  tasteCache.delete(userId);
}
