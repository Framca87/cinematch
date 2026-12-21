import crypto from 'node:crypto';
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { config } from '../config.js';
import type { DbClient } from '../db/client.js';

export interface AuthContext {
  userId: string;
  sessionId: string;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function setSessionCookie(res: Response, rawToken: string, isSecure = false): void {
  res.cookie(config.cookieName, rawToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure || isSecure,
    path: '/',
    maxAge: config.sessionTtlDays * 24 * 60 * 60 * 1000,
  });
}

export function clearSessionCookie(res: Response, isSecure = false): void {
  res.clearCookie(config.cookieName, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure || isSecure,
    path: '/',
  });
}

export async function createSession(db: DbClient, userId: string): Promise<{ rawToken: string; sessionId: string }> {
  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const sessionId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + config.sessionTtlDays * 24 * 60 * 60 * 1000);

  await db.query(
    `INSERT INTO user_sessions (id, user_id, token_hash, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [sessionId, userId, tokenHash, expiresAt.toISOString()]
  );

  return { rawToken, sessionId };
}

export function createRequireAuth(db: DbClient): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const rawToken = req.cookies?.[config.cookieName];
      if (typeof rawToken !== 'string' || rawToken.length < 16) {
        res.status(401).json({ error: 'Debes iniciar sesión para continuar.' });
        return;
      }

      const tokenHash = hashSessionToken(rawToken);
      const result = await db.query<{ session_id: string; user_id: string }>(
        `SELECT s.id AS session_id, s.user_id
         FROM user_sessions s
         INNER JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = $1 AND s.expires_at > NOW()`,
        [tokenHash]
      );

      if (result.rows.length === 0) {
        clearSessionCookie(res, req.secure);
        res.status(401).json({ error: 'Debes iniciar sesión para continuar.' });
        return;
      }

      const row = result.rows[0];
      req.auth = {
        userId: row.user_id,
        sessionId: row.session_id,
      };

      // Actualización ligera sin bloquear en caso de error menor
      db.query('UPDATE user_sessions SET last_seen_at = NOW() WHERE id = $1', [row.session_id]).catch(() => undefined);

      next();
    } catch (err) {
      next(err);
    }
  };
}
