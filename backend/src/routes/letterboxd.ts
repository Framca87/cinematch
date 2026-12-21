import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import type { DbClient } from '../db/client.js';
import { createRequireAuth } from '../middleware/auth.js';
import { LetterboxdService } from '../letterboxd/letterboxdService.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024, // 10 MB máximo
  },
});

const connectSchema = z.object({
  username: z
    .string()
    .trim()
    .transform((v) => v.replace(/^@/, '').toLowerCase())
    .pipe(
      z
        .string()
        .regex(
          /^[a-z0-9_]{2,40}$/,
          'Introduce un nombre de usuario válido de Letterboxd (letras, números y guiones bajos).'
        )
    ),
});

export function createLetterboxdRouter(db: DbClient, letterboxd: LetterboxdService): Router {
  const router = Router();
  const requireAuth = createRequireAuth(db);

  router.use(requireAuth);

  router.post('/connect', async (req, res, next) => {
    try {
      const parsed = connectSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Usuario no válido.' });
        return;
      }

      const username = parsed.data.username;
      const userRes = await db.query<{ preferred_country_code: string }>(
        'SELECT preferred_country_code FROM users WHERE id = $1',
        [req.auth!.userId]
      );
      const countryCode = userRes.rows[0]?.preferred_country_code || 'ES';

      await db.query(
        'UPDATE users SET letterboxd_username = $1 WHERE id = $2',
        [username, req.auth!.userId]
      );

      const syncResult = await letterboxd.syncFromUsername(req.auth!.userId, username, countryCode);
      if (!syncResult.ok) {
        res.json({
          connected: true,
          username,
          synced: false,
          warning: syncResult.error,
          summary: null,
        });
        return;
      }

      res.json({
        connected: true,
        username,
        synced: true,
        summary: syncResult.summary,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/sync', async (req, res, next) => {
    try {
      const userRes = await db.query<{
        letterboxd_username: string | null;
        preferred_country_code: string;
      }>(
        'SELECT letterboxd_username, preferred_country_code FROM users WHERE id = $1',
        [req.auth!.userId]
      );
      const user = userRes.rows[0];
      if (!user?.letterboxd_username) {
        res.status(400).json({ error: 'Primero debes conectar tu nombre de usuario de Letterboxd.' });
        return;
      }

      const syncResult = await letterboxd.syncFromUsername(
        req.auth!.userId,
        user.letterboxd_username,
        user.preferred_country_code || 'ES'
      );

      if (!syncResult.ok) {
        res.status(502).json({ error: syncResult.error });
        return;
      }

      res.json({ synced: true, summary: syncResult.summary });
    } catch (err) {
      next(err);
    }
  });

  router.post('/import', upload.single('file'), async (req, res, next) => {
    try {
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'Adjunta un archivo .zip o .csv exportado desde Letterboxd.' });
        return;
      }

      const userRes = await db.query<{ preferred_country_code: string }>(
        'SELECT preferred_country_code FROM users WHERE id = $1',
        [req.auth!.userId]
      );
      const countryCode = userRes.rows[0]?.preferred_country_code || 'ES';

      const summary = await letterboxd.importFromFile(
        req.auth!.userId,
        file.originalname,
        file.buffer,
        countryCode
      );

      res.json({
        imported: true,
        filename: file.originalname,
        summary,
      });
    } catch (err) {
      if (err instanceof Error && err.message.includes('Formato de archivo')) {
        res.status(400).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.delete('/connect', async (req, res, next) => {
    try {
      await db.query(
        'UPDATE users SET letterboxd_username = NULL, letterboxd_last_synced_at = NULL WHERE id = $1',
        [req.auth!.userId]
      );
      res.json({ disconnected: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
