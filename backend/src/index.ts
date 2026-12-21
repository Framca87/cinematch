import { config } from './config.js';
import { createDbClient } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { seedIfEmpty } from './db/seed.js';
import { startBackgroundWorker } from './ingestion/backgroundWorker.js';
import { createApp } from './app.js';

async function main() {
  const db = await createDbClient(config.databaseUrl);
  const executed = await runMigrations(db);
  if (executed.length > 0) {
    console.log(`[db] Migraciones aplicadas: ${executed.join(', ')}`);
  }

  const seeded = await seedIfEmpty(db);
  if (seeded) {
    console.log('[db] Catálogo inicial (seed) cargado correctamente.');
  }

  const { app, services } = createApp(db);
  const worker = startBackgroundWorker(db, services.ingestion, services.letterboxd);

  const server = app.listen(config.port, '0.0.0.0', () => {
    console.log(
      `[cinematch] Backend listo en http://0.0.0.0:${config.port} (DB: ${db.kind}, TMDb: ${services.ingestion.tmdb.isConfigured() ? 'configurado' : 'modo catálogo local/seed'})`
    );
  });

  const shutdown = async (signal: string) => {
    console.log(`[cinematch] Recibida señal ${signal}. Cerrando limpiamente...`);
    worker.stop();
    server.close(async () => {
      await db.close();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[cinematch] Error fatal al iniciar el servidor:', err);
  process.exit(1);
});
