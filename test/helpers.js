// Test helpers: a real Postgres engine in-process (PGlite) running schema.sql, and fixtures.
import { PGlite } from "@electric-sql/pglite";
import { applySchema } from "../worker/db.js";

export async function freshDb() {
  const db = new PGlite();
  const q = async (text, params = []) => (await db.query(text, params)).rows;
  await applySchema(q);
  return { q, close: () => db.close() };
}

/** A real SpendBundle for a real (full-puzzle) PQB vault, from the browser module. */
export async function realBundle(seedHex = Buffer.from(Array.from({ length: 32 }, (_, i) => 100 + i)).toString("hex")) {
  const fx = await import("../web/dist-node/test/fixture.js");
  const { exportBundle } = await import("../web/dist-node/src/spend.js");
  const v = fx.testVault("real", seedHex);
  return { bundle: exportBundle(v, fx.FUNDING, fx.DEST, 2), vault: v, fx };
}

/** fetch stand-in: route(url, init) -> {status, json} | undefined (404). Records calls. */
export function fakeFetch(route) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url: String(url), init });
    const r = await route(String(url), init);
    if (!r) return new Response("not found", { status: 404 });
    return new Response(typeof r.body === "string" ? r.body : JSON.stringify(r.json ?? r.body ?? {}), { status: r.status ?? 200 });
  };
  f.calls = calls;
  return f;
}

export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const priceRoute = (solUsd = 140) => (url) => (url.includes("/price/v3") ? { json: { [SOL_MINT]: { usdPrice: solUsd } } } : undefined);
