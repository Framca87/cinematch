import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import type { DbClient } from '../db/client.js';
import {
  clearSessionCookie,
  createRequireAuth,
  createSession,
  hashSessionToken,
  setSessionCookie,
} from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rateLimit.js';

// Hash dummy precalculado para mitigar timing attacks cuando el correo no existe
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('cinematch-dummy-timing-shield-2026!', config.bcryptRounds);

const GENERIC_REGISTER_ERROR =
  'No se pudo completar el registro con los datos proporcionados. Si ya tienes una cuenta, intenta iniciar sesión.';
const GENERIC_LOGIN_ERROR = 'Credenciales inválidas.';
const GENERIC_FORGOT_MESSAGE =
  'Si existe una cuenta asociada a ese correo electrónico, recibirás instrucciones para restablecer tu contraseña.';

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

const registerSchema = z.object({
  email: z.string().transform(normalizeEmail).pipe(z.string().email('Introduce un correo electrónico válido.').max(254)),
  password: z
    .string()
    .min(8, 'La contraseña debe tener al menos 8 caracteres.')
    .max(128)
    .regex(/[A-Za-z]/, 'La contraseña debe contener al menos una letra.')
    .regex(/[0-9]/, 'La contraseña debe contener al menos un número.'),
  displayName: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .optional()
    .or(z.literal('')),
});

const loginSchema = z.object({
  email: z.string().transform(normalizeEmail).pipe(z.string().email().max(254)),
  password: z.string().min(1).max(128),
});

const forgotSchema = z.object({
  email: z.string().transform(normalizeEmail).pipe(z.string().email().max(254)),
});

interface SafeUserRow {
  id: string;
  email: string;
  display_name: string | null;
  letterboxd_username: string | null;
  letterboxd_last_synced_at: string | Date | null;
  preferred_country_code: string;
  created_at: string | Date;
}

export function mapSafeUser(row: SafeUserRow) {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    letterboxdUsername: row.letterboxd_username,
    letterboxdLastSyncedAt: row.letterboxd_last_synced_at,
    preferredCountryCode: row.preferred_country_code,
    createdAt: row.created_at,
  };
}

export function createAuthRouter(db: DbClient): Router {
  const router = Router();
  const requireAuth = createRequireAuth(db);

  const authRateLimit = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: config.isTest ? 200 : 30,
    keyPrefix: 'auth',
    message: 'Demasiados intentos de autenticación. Espera unos minutos e inténtalo de nuevo.',
  });

  router.post('/register', authRateLimit, async (req, res, next) => {
    try {
      const parsed = registerSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Datos de registro no válidos.' });
        return;
      }

      const email = normalizeEmail(parsed.data.email);
      const displayName = parsed.data.displayName ? parsed.data.displayName.trim() : null;
      const passwordHash = await bcrypt.hash(parsed.data.password, config.bcryptRounds);
      const userId = crypto.randomUUID();

      try {
        const result = await db.query<SafeUserRow>(
          `INSERT INTO users (id, email, password_hash, display_name, preferred_country_code)
           VALUES ($1, $2, $3, $4, 'ES')
           RETURNING id, email, display_name, letterboxd_username, letterboxd_last_synced_at, preferred_country_code, created_at`,
          [userId, email, passwordHash, displayName]
        );

        const user = result.rows[0];
        const { rawToken } = await createSession(db, user.id);
        setSessionCookie(res, rawToken, req.secure);

        res.status(201).json({ user: mapSafeUser(user) });
      } catch (dbErr: unknown) {
        const code = (dbErr as { code?: string })?.code;
        if (code === '23505') {
          // Anti-enumeración: mensaje genérico sin confirmar si el correo ya estaba registrado
          res.status(400).json({ error: GENERIC_REGISTER_ERROR });
          return;
        }
        throw dbErr;
      }
    } catch (err) {
      next(err);
    }
  });

  router.post('/login', authRateLimit, async (req, res, next) => {
    try {
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(401).json({ error: GENERIC_LOGIN_ERROR });
        return;
      }

      const email = normalizeEmail(parsed.data.email);
      const result = await db.query<SafeUserRow & { password_hash: string }>(
        `SELECT id, email, password_hash, display_name, letterboxd_username, letterboxd_last_synced_at, preferred_country_code, created_at
         FROM users
         WHERE LOWER(TRIM(email)) = $1`,
        [email]
      );

      if (result.rows.length === 0) {
        await bcrypt.compare(parsed.data.password, DUMMY_PASSWORD_HASH);
        res.status(401).json({ error: GENERIC_LOGIN_ERROR });
        return;
      }

      const row = result.rows[0];
      const matches = await bcrypt.compare(parsed.data.password, row.password_hash);
      if (!matches) {
        res.status(401).json({ error: GENERIC_LOGIN_ERROR });
        return;
      }

      const { rawToken } = await createSession(db, row.id);
      setSessionCookie(res, rawToken, req.secure);

      res.json({ user: mapSafeUser(row) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/forgot-password', authRateLimit, async (req, res) => {
    // Siempre responde de forma idéntica para evitar enumeración de correos
    forgotSchema.safeParse(req.body);
    res.json({ message: GENERIC_FORGOT_MESSAGE });
  });

  router.post('/logout', async (req, res, next) => {
    try {
      const rawToken = req.cookies?.[config.cookieName];
      if (typeof rawToken === 'string' && rawToken.length >= 16) {
        const tokenHash = hashSessionToken(rawToken);
        await db.query('DELETE FROM user_sessions WHERE token_hash = $1', [tokenHash]);
      }
      clearSessionCookie(res, req.secure);
      res.json({ message: 'Sesión cerrada correctamente.' });
    } catch (err) {
      next(err);
    }
  });

  router.get('/me', requireAuth, async (req, res, next) => {
    try {
      const result = await db.query<SafeUserRow>(
        `SELECT id, email, display_name, letterboxd_username, letterboxd_last_synced_at, preferred_country_code, created_at
         FROM users
         WHERE id = $1`,
        [req.auth!.userId]
      );

      if (result.rows.length === 0) {
        clearSessionCookie(res, req.secure);
        res.status(401).json({ error: 'Debes iniciar sesión para continuar.' });
        return;
      }

      res.json({ user: mapSafeUser(result.rows[0]) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
