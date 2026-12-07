// PQVAULT worker, on the owner's PC (hidden scheduled task, keys.ps1 installs it).
//   node worker.js            run forever: vaults, payments, grind, submissions, crank, heartbeat
//   node worker.js --once     one pass of everything except the grind
//   node worker.js resubmit <job id>   resend a failed submission's exact bytes
//   node worker.js schema     create / update the database tables
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { HERE, loadEnv, workerConfig } from "./env.js";
import { applySchema, kvGet, kvSet, makeQuery } from "./db.js";
import { chains as makeChains, slipstreams } from "./btc.js";
import { checkVaults } from "./vaults.js";
import { checkPayments, expireQuotes, grindNext, isGrinding, resubmit, submitSigned, trackSubmitted } from "./jobs.js";
import { buyAndBurn } from "./crank.js";

/** The board's "quantum-exposed BTC": a sourced public figure (no free live feed exists; computing
 *  it needs a full UTXO-set scan). Overridable with EXPOSED_BTC / EXPOSED_SOURCE / EXPOSED_AS_OF. */
export function exposedFigure(env = process.env) {
  return {
    btc: Number(env.EXPOSED_BTC || 1_920_000),
    what: env.EXPOSED_WHAT || "BTC in outputs whose public key is already on chain (early P2PK, P2MS, Taproot)",
    source: env.EXPOSED_SOURCE || "Glassnode via Cointelegraph, May 20 2026",
    url: env.EXPOSED_URL || "https://cointelegraph.com/news/nearly-10-bitcoin-supply-structurally-unsafe-quantum-breakthrough-glassnode",
    as_of: env.EXPOSED_AS_OF || "2026-05-20",
  };
}

function logger(file) {
  return (m) => {
    const line = `${new Date().toISOString()} ${m}`;
    console.log(line);
    try { appendFileSync(file, line + "\n"); } catch { /* log dir missing */ }
  };
}

export async function pass({ q, cfg, chains, slips, conn, log, grind = true, now = Date.now(), beat = "heartbeat:worker" }) {
  const out = {};
  const step = async (name, fn) => { try { out[name] = await fn(); } catch (e) { out[name] = { error: e.message }; log(`${name}: ${e.message}`); } };
  await step("expired", () => expireQuotes(q, now));
  await step("vaults", () => checkVaults({ q, chains, cfg, now }));
  if (conn && cfg.feeWallet) await step("payments", () => checkPayments({ q, conn, cfg, log }));
  await step("submitted", () => submitSigned({ q, slips, cfg, log }));
  await step("tracked", () => trackSubmitted({ q, chains, slips, log }));
  if (grind && !isGrinding()) grindNext({ q, chains, cfg, log }).catch((e) => log(`grind: ${e.message}`));
  await kvSet(q, beat, { at: new Date().toISOString(), grinding: isGrinding(), paused: cfg.paused });
  return out;
}

async function main() {
  loadEnv();
  const cfg = workerConfig();
  if (!cfg.databaseUrl) { console.error("DATABASE_URL is required (SECRETS\\worker.env)"); process.exit(1); }
  const q = await makeQuery(cfg.databaseUrl);
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === "schema") { await applySchema(q); await kvSet(q, "exposed_btc", exposedFigure()); console.log("schema ok"); return; }
  const slips = slipstreams();
  if (cmd === "resubmit") { console.log(JSON.stringify(await resubmit({ q, slips, id: arg }), null, 2)); return; }
  mkdirSync(join(HERE, "..", "logs"), { recursive: true });
  const log = logger(join(HERE, "..", "logs", "worker.log"));
  const chains = makeChains(cfg);
  let conn = null;
  if (cfg.rpcUrl) { const { Connection } = await import("@solana/web3.js"); conn = new Connection(cfg.rpcUrl, "confirmed"); }
  await kvSet(q, "exposed_btc", exposedFigure());
  if (cmd === "--once") { console.log(JSON.stringify(await pass({ q, cfg, chains, slips, conn, log, grind: false, beat: "heartbeat:backstop" }), null, 2)); return; }
  log(`worker up: fee wallet ${cfg.feeWallet || "(none)"}, PQV ${cfg.pqvMint || "(not set: no burns)"}, grind via ${cfg.grindCmd ? "GRIND_CMD" : "local python3"}`);
  let lastCrank = 0;
  for (;;) {
    await pass({ q, cfg, chains, slips, conn, log });
    if (conn && Date.now() - lastCrank > cfg.crankMin * 60_000) {
      lastCrank = Date.now();
      try { const r = await buyAndBurn({ conn, cfg, q }); if (!r.skipped) log(`burn: ${JSON.stringify(r)}`); } catch (e) { log(`burn: ${e.message}`); }
    }
    await new Promise((r) => setTimeout(r, cfg.tickSec * 1000));
  }
}

import { fileURLToPath } from "node:url";
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
export { kvGet };
