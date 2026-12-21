import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { PGlite } from '@electric-sql/pglite';

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface DbExecutor {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
  exec(sql: string): Promise<void>;
}

export interface DbClient extends DbExecutor {
  kind: 'pg' | 'pglite';
  transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export async function createDbClient(databaseUrl: string): Promise<DbClient> {
  const normalized = (databaseUrl || '').trim();

  if (normalized.startsWith('postgres://') || normalized.startsWith('postgresql://')) {
    const sslEnv = (process.env.DATABASE_SSL || '').trim().toLowerCase();
    const requiresSslByUrl =
      /sslmode=require|render\.com|neon\.tech|supabase\.co|amazonaws\.com/i.test(normalized);
    const useSsl = sslEnv === 'true' || (sslEnv !== 'false' && requiresSslByUrl);

    const pool = new pg.Pool({
      connectionString: normalized,
      ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
    });
    return {
      kind: 'pg',
      async query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>> {
        const res = await pool.query(sql, params);
        return { rows: res.rows as T[], rowCount: res.rowCount ?? res.rows.length };
      },
      async exec(sql: string): Promise<void> {
        await pool.query(sql);
      },
      async transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const tx: DbExecutor = {
            async query<R = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<R>> {
              const res = await client.query(sql, params);
              return { rows: res.rows as R[], rowCount: res.rowCount ?? res.rows.length };
            },
            async exec(sql: string): Promise<void> {
              await client.query(sql);
            },
          };
          const out = await fn(tx);
          await client.query('COMMIT');
          return out;
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        } finally {
          client.release();
        }
      },
      async close(): Promise<void> {
        await pool.end();
      },
    };
  }

  let dataDir: string | undefined;
  if (normalized === 'memory://' || normalized === ':memory:') {
    dataDir = undefined;
  } else if (normalized.startsWith('pglite://')) {
    const rawPath = normalized.slice('pglite://'.length);
    dataDir = path.resolve(process.cwd(), rawPath || './data/cinematch-pg');
  } else {
    dataDir = path.resolve(process.cwd(), normalized || './data/cinematch-pg');
  }

  if (dataDir) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  const pglite = dataDir ? new PGlite(dataDir) : new PGlite();
  await pglite.waitReady;

  return {
    kind: 'pglite',
    async query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>> {
      const res = await pglite.query<T>(sql, params);
      return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
    },
    async exec(sql: string): Promise<void> {
      await pglite.exec(sql);
    },
    async transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      return pglite.transaction(async (rawTx) => {
        const tx: DbExecutor = {
          async query<R = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<R>> {
            const res = await rawTx.query<R>(sql, params);
            return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
          },
          async exec(sql: string): Promise<void> {
            await rawTx.exec(sql);
          },
        };
        return fn(tx);
      });
    },
    async close(): Promise<void> {
      await pglite.close();
    },
  };
}
