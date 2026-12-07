// Neon Postgres (sql.query(text, params) -> rows), the same shape the API uses.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HERE } from "./env.js";

export async function makeQuery(databaseUrl) {
  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(databaseUrl);
  return (text, params = []) => sql.query(text, params);
}

export const SCHEMA = () => readFileSync(join(HERE, "..", "schema.sql"), "utf8");

/** Runs schema.sql statement by statement (Neon's HTTP driver takes one statement per call). */
export async function applySchema(q) {
  const stmts = SCHEMA().replace(/--[^\n]*\n/g, "\n").split(/;\s*\n/).map((s) => s.trim()).filter(Boolean);
  for (const s of stmts) await q(s);
}

export async function kvSet(q, key, value) {
  await q(`insert into kv (key, value, updated_at) values ($1, $2::jsonb, now()) on conflict (key) do update set value = excluded.value, updated_at = now()`,
    [key, JSON.stringify(value)]);
}
export async function kvGet(q, key) {
  const r = await q(`select value from kv where key = $1`, [key]);
  return r[0]?.value ?? null;
}
