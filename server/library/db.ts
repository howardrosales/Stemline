/**
 * Database connection for AI Studio. Enabling Cloud SQL (PostgreSQL) there injects
 * SQL_HOST / SQL_DB_NAME / SQL_USER / SQL_PASSWORD (plus SQL_ADMIN_* for creating
 * tables). Anywhere else, set DATABASE_URL.
 */
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { SCHEMA_SQL } from './schema';

function config(user?: string, password?: string): pg.PoolConfig | null {
  const env = process.env;
  const base: pg.PoolConfig = { max: 4, connectionTimeoutMillis: 20_000, idleTimeoutMillis: 30_000 };
  if (env.SQL_HOST) {
    return { ...base, host: env.SQL_HOST, database: env.SQL_DB_NAME, user, password };
  }
  return env.DATABASE_URL ? { ...base, connectionString: env.DATABASE_URL } : null;
}

export function connectLibraryDb() {
  const env = process.env;
  const runtime = config(env.SQL_USER, env.SQL_PASSWORD);
  if (!runtime) return null;
  const pool = new pg.Pool(runtime);
  // An idle connection dropped by a sleeping database must not crash the game server.
  pool.on('error', (error) => console.warn('[library] database connection dropped:', error.message));

  async function ensureSchema() {
    const adminUser = env.SQL_HOST ? env.SQL_ADMIN_USER : undefined;
    const admin = adminUser ? new pg.Pool({ ...config(adminUser, env.SQL_ADMIN_PASSWORD), max: 1 }) : null;
    const target = admin ?? pool;
    try {
      if (!admin) {
        // A limited user may not be allowed to run CREATE at all, even "IF NOT EXISTS".
        const { rows } = await pool.query(
          `SELECT to_regclass('library_songs') IS NOT NULL AND to_regclass('library_chunks') IS NOT NULL AS ready`
        );
        if (rows[0].ready) return;
      }
      for (const statement of SCHEMA_SQL) await target.query(statement);
      if (admin && env.SQL_USER && env.SQL_USER !== adminUser) {
        const role = `"${env.SQL_USER.replace(/"/g, '""')}"`;
        await admin.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON library_songs, library_chunks TO ${role}`);
      }
    } finally {
      await admin?.end();
    }
  }

  return { db: drizzle(pool), ensureSchema };
}
