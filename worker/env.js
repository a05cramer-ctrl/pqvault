// Loads KEY=VALUE lines from ../SECRETS/worker.env (written by keys.ps1) into process.env without
// overriding variables already set. Secrets only ever live in that file or the real environment.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const HERE = dirname(fileURLToPath(import.meta.url));
export const ENV_FILE = process.env.PQV_ENV_FILE || join(HERE, "..", "SECRETS", "worker.env");

export function loadEnv(path = ENV_FILE, env = process.env) {
  if (!existsSync(path)) return false;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m || line.trim().startsWith("#")) continue;
    if (env[m[1]] === undefined || env[m[1]] === "") env[m[1]] = m[2].replace(/^"(.*)"$/, "$1");
  }
  return true;
}

const num = (v, d) => (v === undefined || v === "" || !Number.isFinite(Number(v)) ? d : Number(v));

export function workerConfig(env = process.env) {
  return {
    databaseUrl: env.DATABASE_URL || "",
    rpcUrl: env.SOLANA_RPC_URL || "",
    feeWallet: env.FEE_WALLET_PUBKEY || "",
    feeSecret: env.FEE_WALLET_SECRET || "",
    pqvMint: env.PQV_MINT || "",
    workDir: env.PQV_WORK_DIR || join(HERE, "..", "work"),
    // how the grind driver is started: GRIND_CMD is a command line with {job} and {max_usd}
    // (keys.ps1 writes the WSL one); empty = python3 grind/pqv_grind.py on this machine
    grindCmd: env.GRIND_CMD || "",
    verifyCmd: env.VERIFY_CMD || "",
    perRunMaxUsd: num(env.GRIND_MAX_USD_PER_RUN, 20),
    jobMaxUsd: num(env.GRIND_MAX_USD_PER_JOB, 40),
    retryMin: num(env.GRIND_RETRY_MIN, 5),
    tickSec: num(env.TICK_SEC, 20),
    vaultCheckMin: num(env.VAULT_CHECK_MIN, 10),
    crankMin: num(env.CRANK_INTERVAL_MIN, 30),
    feeReserveLamports: Math.round(num(env.FEE_RESERVE_SOL, 0.05) * 1e9),
    burnPct: Math.min(100, Math.max(0, num(env.BURN_PCT, 100))),
    burnMinLamports: Math.round(num(env.BURN_MIN_SOL, 0.05) * 1e9),
    burnSlippagePct: num(env.BURN_SLIPPAGE_PCT, 5),
    priorityMicroLamports: num(env.CRANK_CU_PRICE, 50_000),
    paused: env.JOBS_PAUSED === "1",
    mempool: { main: env.MEMPOOL_MAIN || "https://mempool.space/api", testnet4: env.MEMPOOL_TESTNET4 || "https://mempool.space/testnet4/api" },
  };
}
