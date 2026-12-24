import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll } from "vitest";
import { getPlatformProxy } from "wrangler";

const migration = readFileSync(
  fileURLToPath(new URL("../migrations/0001_init.sql", import.meta.url).href),
  "utf8",
);
const run = (db: D1Database, sql: string[]) => db.batch(sql.map((statement) => db.prepare(statement)));

/** Cloudflare's local D1, in memory and with the real tables. Call `reset` before each test. */
export async function testDatabase() {
  const { env, dispose } = await getPlatformProxy<{ DB: D1Database }>({ persist: false });
  afterAll(dispose);
  const db = env.DB;
  await run(db, migration.replace(/--.*$/gm, "").split(";").filter((sql) => sql.trim()));
  const tables = ["entries", "members", "leagues", "users", "schedule"];
  return { db, reset: () => run(db, tables.map((table) => `DELETE FROM ${table}`)) };
}
