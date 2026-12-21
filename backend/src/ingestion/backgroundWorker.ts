import { config } from '../config.js';
import type { DbClient } from '../db/client.js';
import { IngestionService } from './ingestionService.js';
import { LetterboxdService } from '../letterboxd/letterboxdService.js';

export interface WorkerHandle {
  stop(): void;
}

export function startBackgroundWorker(
  db: DbClient,
  ingestion: IngestionService,
  letterboxd: LetterboxdService
): WorkerHandle {
  if (!config.enableBackgroundJobs) {
    return { stop: () => undefined };
  }

  const timers: NodeJS.Timeout[] = [];

  // 1) Limpieza periódica de sesiones y caché expirada (cada hora)
  const cleanupTimer = setInterval(() => {
    db.query('DELETE FROM user_sessions WHERE expires_at <= NOW()').catch(() => undefined);
    db.query('DELETE FROM source_sync_cache WHERE expires_at <= NOW()').catch(() => undefined);
  }, 60 * 60 * 1000);
  cleanupTimer.unref?.();
  timers.push(cleanupTimer);

  // 2) Refresco escalonado de películas caducadas en TMDb/IMDb/JustWatch
  const catalogTimer = setInterval(() => {
    ingestion.refreshStaleMovies(5).catch((err) => {
      console.warn('[worker] Error refrescando catálogo:', err instanceof Error ? err.message : err);
    });
  }, config.catalogSyncIntervalMinutes * 60 * 1000);
  catalogTimer.unref?.();
  timers.push(catalogTimer);

  // 3) Sincronización periódica de diarios Letterboxd conectados
  const letterboxdTimer = setInterval(() => {
    letterboxd.syncAllConnectedUsers().catch((err) => {
      console.warn('[worker] Error sincronizando Letterboxd:', err instanceof Error ? err.message : err);
    });
  }, config.letterboxdSyncIntervalMinutes * 60 * 1000);
  letterboxdTimer.unref?.();
  timers.push(letterboxdTimer);

  return {
    stop() {
      for (const t of timers) clearInterval(t);
    },
  };
}
