import { Router } from 'express';
import { z } from 'zod';
import type { DbClient } from '../db/client.js';
import { SUPPORTED_COUNTRIES } from '../db/seedData.js';
import { IngestionService } from '../ingestion/ingestionService.js';
import { createRequireAuth } from '../middleware/auth.js';
import { mapSafeUser } from './auth.js';

const allowedCountryCodes = new Set<string>(SUPPORTED_COUNTRIES.map((c) => c.code));

const updateProfileSchema = z.object({
  displayName: z.string().trim().max(80).nullable().optional(),
  preferredCountryCode: z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .refine((v) => allowedCountryCodes.has(v), 'País no soportado.')
    .optional(),
});

const updatePlatformsSchema = z.object({
  platformIds: z.array(z.string().uuid()).max(50),
  countryCode: z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .optional(),
});

export function createProfileRouter(db: DbClient, ingestion: IngestionService): Router {
  const router = Router();
  const requireAuth = createRequireAuth(db);

  router.use(requireAuth);

  router.get('/', async (req, res, next) => {
    try {
      const userRes = await db.query<{
        id: string;
        email: string;
        display_name: string | null;
        letterboxd_username: string | null;
        letterboxd_last_synced_at: string | Date | null;
        preferred_country_code: string;
        created_at: string | Date;
      }>(
        `SELECT id, email, display_name, letterboxd_username, letterboxd_last_synced_at, preferred_country_code, created_at
         FROM users
         WHERE id = $1`,
        [req.auth!.userId]
      );

      if (userRes.rows.length === 0) {
        res.status(401).json({ error: 'Debes iniciar sesión para continuar.' });
        return;
      }

      const user = mapSafeUser(userRes.rows[0]);
      const countryCode = (typeof req.query.country === 'string' && req.query.country.trim()
        ? req.query.country.trim().toUpperCase()
        : user.preferredCountryCode || 'ES');

      const platformsRes = await db.query<{
        id: string;
        slug: string;
        name: string;
        logo_url: string | null;
        brand_color: string | null;
        country_code: string;
      }>(
        `SELECT id, slug, name, logo_url, brand_color, country_code
         FROM streaming_platforms
         WHERE country_code = $1
         ORDER BY name ASC`,
        [countryCode]
      );

      const userPlatformsRes = await db.query<{ platform_id: string }>(
        'SELECT platform_id FROM user_platforms WHERE user_id = $1',
        [req.auth!.userId]
      );

      res.json({
        user,
        selectedPlatformIds: userPlatformsRes.rows.map((r) => r.platform_id),
        availablePlatforms: platformsRes.rows.map((p) => ({
          id: p.id,
          slug: p.slug,
          name: p.name,
          logoUrl: p.logo_url,
          brandColor: p.brand_color,
          countryCode: p.country_code,
        })),
        countries: SUPPORTED_COUNTRIES,
        connectors: ingestion.getConnectorStatus(),
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/', async (req, res, next) => {
    try {
      const parsed = updateProfileSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Datos de perfil inválidos.' });
        return;
      }

      const updates: string[] = [];
      const values: unknown[] = [];

      if (parsed.data.displayName !== undefined) {
        values.push(parsed.data.displayName ? parsed.data.displayName.trim() : null);
        updates.push(`display_name = $${values.length}`);
      }

      if (parsed.data.preferredCountryCode !== undefined) {
        values.push(parsed.data.preferredCountryCode);
        updates.push(`preferred_country_code = $${values.length}`);
      }

      if (updates.length > 0) {
        values.push(req.auth!.userId);
        await db.query(
          `UPDATE users SET ${updates.join(', ')} WHERE id = $${values.length}`,
          values
        );
      }

      const userRes = await db.query<{
        id: string;
        email: string;
        display_name: string | null;
        letterboxd_username: string | null;
        letterboxd_last_synced_at: string | Date | null;
        preferred_country_code: string;
        created_at: string | Date;
      }>(
        `SELECT id, email, display_name, letterboxd_username, letterboxd_last_synced_at, preferred_country_code, created_at
         FROM users
         WHERE id = $1`,
        [req.auth!.userId]
      );

      res.json({ user: mapSafeUser(userRes.rows[0]) });
    } catch (err) {
      next(err);
    }
  });

  router.put('/platforms', async (req, res, next) => {
    try {
      const parsed = updatePlatformsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Lista de plataformas no válida.' });
        return;
      }

      const uniqueIds = [...new Set(parsed.data.platformIds)];

      // Validar que todas las IDs existen en streaming_platforms
      if (uniqueIds.length > 0) {
        const validRes = await db.query<{ id: string }>(
          'SELECT id FROM streaming_platforms WHERE id = ANY($1::uuid[])',
          [uniqueIds]
        );
        if (validRes.rows.length !== uniqueIds.length) {
          res.status(400).json({ error: 'Alguna plataforma seleccionada no existe.' });
          return;
        }
      }

      await db.transaction(async (tx) => {
        if (parsed.data.countryCode) {
          // Reemplaza solo las plataformas del país indicado para conservar otras si existen
          await tx.query(
            `DELETE FROM user_platforms
             WHERE user_id = $1
               AND platform_id IN (SELECT id FROM streaming_platforms WHERE country_code = $2)`,
            [req.auth!.userId, parsed.data.countryCode]
          );
        } else {
          await tx.query('DELETE FROM user_platforms WHERE user_id = $1', [req.auth!.userId]);
        }

        for (const platformId of uniqueIds) {
          await tx.query(
            `INSERT INTO user_platforms (user_id, platform_id)
             VALUES ($1, $2)
             ON CONFLICT (user_id, platform_id) DO NOTHING`,
            [req.auth!.userId, platformId]
          );
        }
      });

      const currentRes = await db.query<{ platform_id: string }>(
        'SELECT platform_id FROM user_platforms WHERE user_id = $1',
        [req.auth!.userId]
      );
      res.json({ selectedPlatformIds: currentRes.rows.map((r) => r.platform_id) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
