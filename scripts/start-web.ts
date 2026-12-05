import { migrate } from "drizzle-orm/node-postgres/migrator";
import { authConfig } from "../src/claimants/config";
import { db, pool } from "../src/db";

// Image entry for the web process: apply migrations, then start the Next.js standalone server.
// Only web migrates; the worker waits for web to be healthy (deploy/compose.yaml).
// Sign-in settings first: web refuses to start with neither OIDC settings nor DUES_DEMO_LOGIN=1, or without APP_ORIGIN
// or a 32-byte SESSION_KEY.
authConfig(process.env);
// The shared pool carries connectionTimeoutMillis, so an unreachable Postgres fails fast instead of hanging.
await migrate(db, { migrationsFolder: "./drizzle" });
await pool.end();
console.log("web: migrations applied");

// Emitted by `next build` into the standalone folder; sits next to this file in the image.
// A variable keeps the bundler from resolving it at build time.
const server = "./server.js";
await import(server);
