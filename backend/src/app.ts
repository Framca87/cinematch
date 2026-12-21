import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { config } from './config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
import type { DbClient } from './db/client.js';
import { IngestionService } from './ingestion/ingestionService.js';
import { LetterboxdService } from './letterboxd/letterboxdService.js';
import { createAuthRouter } from './routes/auth.js';
import { createLetterboxdRouter } from './routes/letterboxd.js';
import { createMoviesRouter } from './routes/movies.js';
import { createProfileRouter } from './routes/profile.js';
import { createRecommendationsRouter } from './routes/recommendations.js';
import { createWatchedRouter } from './routes/watched.js';

export interface AppServices {
  ingestion: IngestionService;
  letterboxd: LetterboxdService;
}

export function createApp(db: DbClient, customServices?: Partial<AppServices>) {
  const app = express();
  const ingestion = customServices?.ingestion ?? new IngestionService(db);
  const letterboxd = customServices?.letterboxd ?? new LetterboxdService(db, ingestion);

  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      contentSecurityPolicy: config.isProduction
        ? {
            directives: {
              defaultSrc: ["'self'"],
              styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
              fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
              imgSrc: ["'self'", 'https:', 'data:'],
              scriptSrc: ["'self'"],
              connectSrc: ["'self'"],
            },
          }
        : false,
    })
  );

  const allowedOrigins = config.frontendOrigin
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  const privateLanOriginPattern =
    /^https?:\/\/(localhost|127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}|[a-z0-9-]+\.local)(:\d+)?$/i;

  app.use(
    cors((req, callback) => {
      const origin = req.header('Origin');
      const host = req.get('host');
      const selfOrigin = host ? `${req.protocol}://${host}` : null;
      const allow =
        !origin ||
        allowedOrigins.includes(origin) ||
        (selfOrigin !== null && origin === selfOrigin) ||
        (!config.isProduction && privateLanOriginPattern.test(origin));

      callback(null, { origin: allow, credentials: true });
    })
  );

  app.use(cookieParser());
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', async (_req, res) => {
    try {
      await db.query('SELECT 1');
      res.json({
        status: 'ok',
        db: db.kind,
        tmdbConfigured: ingestion.tmdb.isConfigured(),
        timestamp: new Date().toISOString(),
      });
    } catch {
      res.status(503).json({ status: 'error' });
    }
  });

  // Rutas estrictamente privadas (NO existe ningún endpoint de listado de usuarios)
  app.use('/api/auth', createAuthRouter(db));
  app.use('/api/profile', createProfileRouter(db, ingestion));
  app.use('/api/movies', createMoviesRouter(db, ingestion));
  app.use('/api/watched', createWatchedRouter(db, ingestion));
  app.use('/api/recommendations', createRecommendationsRouter(db));
  app.use('/api/letterboxd', createLetterboxdRouter(db, letterboxd));

  // 404 genérico para cualquier otra ruta API
  app.use('/api/*', (_req, res) => {
    res.status(404).json({ error: 'Recurso no encontrado.' });
  });

  // Servir el frontend compilado desde el mismo origen (ideal para túneles HTTPS y producción)
  const frontendDistDir = path.resolve(__dirname, '../../frontend/dist');
  const frontendIndexHtml = path.join(frontendDistDir, 'index.html');
  if (fs.existsSync(frontendIndexHtml)) {
    app.use(express.static(frontendDistDir));
    app.get('*', (_req, res) => {
      res.sendFile(frontendIndexHtml);
    });
  }

  // Manejador de errores centralizado sin exponer stack traces
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const isMulterSize =
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code?: string }).code === 'LIMIT_FILE_SIZE';

    if (isMulterSize) {
      res.status(413).json({ error: 'El archivo supera el tamaño máximo permitido (10 MB).' });
      return;
    }

    if (!config.isTest) {
      console.error('[api-error]', err);
    }
    res.status(500).json({ error: 'Ocurrió un error interno. Inténtalo de nuevo más tarde.' });
  });

  return { app, services: { ingestion, letterboxd } };
}
