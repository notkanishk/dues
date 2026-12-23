import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

// One pool per process. connectionTimeoutMillis keeps /api/health from hanging when Postgres is gone (2s). CI sets
// DB_CONNECT_TIMEOUT_MS higher: under a loaded runner the admin property test waited past 2s for a client (main d68b12c).
export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: Number(process.env.DB_CONNECT_TIMEOUT_MS) || 2000,
});

export const db = drizzle(pool);
