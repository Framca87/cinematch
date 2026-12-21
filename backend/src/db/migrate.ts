import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDbClient, type DbClient } from './client.js';
import { config } from '../config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, 'migrations');

export async function runMigrations(db: DbClient): Promise<string[]> {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const appliedRes = await db.query<{ id: string }>('SELECT id FROM schema_migrations');
  const applied = new Set(appliedRes.rows.map((r) => r.id));

  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const executed: string[] = [];

  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    await db.transaction(async (tx) => {
      await tx.exec(sql);
      await tx.query('INSERT INTO schema_migrations (id) VALUES ($1)', [file]);
    });
    executed.push(file);
  }

  return executed;
}

const isCli =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCli) {
  const db = await createDbClient(config.databaseUrl);
  try {
    const executed = await runMigrations(db);
    console.log(
      executed.length > 0
        ? `Migraciones aplicadas: ${executed.join(', ')}`
        : 'Base de datos al día. No hay migraciones pendientes.'
    );
  } finally {
    await db.close();
  }
}
