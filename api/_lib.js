// PQVAULT site API: shared code (Vercel skips files that start with "_"). Neon Postgres via
// DATABASE_URL. Everything here is public data; no endpoint ever takes or returns a secret.
// Response shapes: api/CONTRACT.md.
import { createHash, randomBytes } from "node:crypto";

export class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

let sqlPromise = null;
export function getQuery(env = process.env) {
  if (!sqlPromise) {
    sqlPromise = (async () => {
      if (!env.DATABASE_URL) throw new HttpError(503, "database not configured", "no_database");
      const { neon } = await import("@neondatabase/serverless");
      const sql = neon(env.DATABASE_URL);
      return (text, params = []) => sql.query(text, params);
    })();
  }
  return sqlPromise;
}

const MAX_BODY = 400_000;

/** Vercel handler around core(input, q, deps) -> { status, body, cache }. */
export function handler(core, { methods = ["GET"] } = {}) {
  return async function vercelHandler(req, res, overrides = {}) {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", [...methods, "OPTIONS"].join(", "));
    res.setHeader("Access-Control-Allow-Headers", "content-type");
    if (req.method === "OPTIONS") { res.statusCode = 204; return res.end(); }
    let out;
    try {
      if (!methods.includes(req.method)) throw new HttpError(405, "method not allowed", "method");
      const url = new URL(req.url || "/", "http://x");
      const query = req.query ?? Object.fromEntries(url.searchParams);
      let body = null;
      if (req.method === "POST") {
        body = typeof req.body === "string" ? (req.body.length > MAX_BODY ? tooBig() : JSON.parse(req.body)) : req.body;
        if (!body || typeof body !== "object") throw new HttpError(400, "expected a JSON body", "bad_body");
        if (JSON.stringify(body).length > MAX_BODY) tooBig();
      }
      const q = overrides.query ?? (await getQuery());
      out = await core({ method: req.method, query, body }, q, overrides.deps ?? defaultDeps());
    } catch (e) {
      const status = e instanceof HttpError ? e.status : e instanceof SyntaxError ? 400 : 500;
      if (status >= 500 && !(e instanceof HttpError)) console.error(e);
      out = { status, body: { error: e instanceof HttpError || e instanceof SyntaxError ? e.message : "internal error", code: e.code ?? (status === 400 ? "bad_body" : "internal") } };
    }
    res.statusCode = out.status ?? 200;
    res.setHeader("content-type", "application/json");
    res.setHeader("Cache-Control", out.cache ? `public, max-age=0, s-maxage=${out.cache}, stale-while-revalidate=${out.cache * 3}` : "no-store");
    res.end(JSON.stringify(out.body));
  };
}
function tooBig() { throw new HttpError(413, "request too large", "too_large"); }

export function defaultDeps(env = process.env) {
  return {
    env,
    fetch: (...a) => fetch(...a),
    now: () => Date.now(),
    newId: () => "pqv_" + randomBytes(12).toString("hex"),
  };
}

// ------------------------------------------------------------------------------------ helpers
export const NETWORKS = ["main", "testnet4"];
export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const HEX64 = /^[0-9a-f]{64}$/;
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const btc = (sats) => (sats === null || sats === undefined ? null : Number(sats) / 1e8);
export const iso = (d) => (d ? new Date(d).toISOString() : null);
export const txUrl = (network, txid) => (txid ? `https://mempool.space${network === "main" ? "" : "/testnet4"}/tx/${txid}` : null);

export function intParam(v, def, min, max) {
  if (v === undefined || v === "") return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, `expected an integer ${min}-${max}`, "bad_param");
  return n;
}
export function network(v, def = "main") {
  const n = v ?? def;
  if (!NETWORKS.includes(n)) throw new HttpError(400, "network must be main or testnet4", "bad_network");
  return n;
}
export function mintParam(v) {
  const m = v === undefined || v === "" || v === "SOL" ? "SOL" : String(v);
  if (m !== "SOL" && !B58.test(m)) throw new HttpError(400, "mint must be SOL or a token mint address", "bad_mint");
  return m === SOL_MINT ? "SOL" : m;
}

export function config(env) {
  const num = (v, d) => (v === undefined || v === "" || !Number.isFinite(Number(v)) ? d : Number(v));
  return {
    priceUsd: num(env.SPEND_PRICE_USD, 19),
    testnetPriceUsd: num(env.TESTNET_PRICE_USD, 1),
    quoteTtlMin: num(env.QUOTE_TTL_MIN, 15),
    feeWallet: env.FEE_WALLET_PUBKEY || "",
    slippageBps: num(env.PAY_SLIPPAGE_BPS, 300),
    jupiter: env.JUPITER_API || "https://lite-api.jup.ag",
    paused: env.JOBS_PAUSED === "1",
  };
}

// ------------------------------------------------------------------------------------ prices
export async function solUsd(deps) {
  const { jupiter } = config(deps.env);
  const r = await deps.fetch(`${jupiter}/price/v3?ids=${SOL_MINT}`);
  if (!r.ok) throw new HttpError(503, "SOL price unavailable", "no_price");
  const j = await r.json();
  const p = Number(j?.[SOL_MINT]?.usdPrice);
  if (!(p > 0)) throw new HttpError(503, "SOL price unavailable", "no_price");
  return p;
}

export async function tokenInfo(deps, mint) {
  const { jupiter } = config(deps.env);
  const r = await deps.fetch(`${jupiter}/price/v3?ids=${mint}`).catch(() => null);
  const j = r && r.ok ? await r.json().catch(() => null) : null;
  const e = j?.[mint];
  return { usdPrice: Number(e?.usdPrice) > 0 ? Number(e.usdPrice) : null, decimals: Number.isInteger(e?.decimals) ? e.decimals : null };
}

/** What one withdrawal costs now, in USD and lamports (mainnet: SPEND_PRICE_USD; testnet4: TESTNET_PRICE_USD). */
export async function priceNow(deps, net) {
  const c = config(deps.env);
  const usd = net === "main" ? c.priceUsd : c.testnetPriceUsd;
  const sol = await solUsd(deps);
  return { usd, sol_usd: sol, lamports: Math.ceil((usd / sol) * 1e9) };
}

// ------------------------------------------------------------------------------------ bitcoin bytes
/** A legacy (non-witness) one-input transaction's outpoint and outputs: enough to bind a
 *  template or a finished spend to its vault outpoint and destination. */
export function parseLegacyTx(hexStr) {
  if (!/^([0-9a-f]{2})+$/.test(hexStr)) throw new HttpError(400, "transaction must be hex", "bad_tx");
  const b = Buffer.from(hexStr, "hex");
  let o = 0;
  const need = (n) => { if (o + n > b.length) throw new HttpError(400, "truncated transaction", "bad_tx"); };
  const u32 = () => { need(4); const v = b.readUInt32LE(o); o += 4; return v; };
  const vi = () => {
    need(1); const x = b[o++];
    if (x < 0xfd) return x;
    if (x === 0xfd) { need(2); const v = b.readUInt16LE(o); o += 2; return v; }
    if (x === 0xfe) return u32();
    throw new HttpError(400, "varint too large", "bad_tx");
  };
  const version = u32();
  if (b[o] === 0x00) throw new HttpError(400, "a vault spend is a legacy transaction (no witness)", "bad_tx");
  const nin = vi();
  const vin = [];
  for (let i = 0; i < nin; i++) {
    need(36);
    const txid = Buffer.from(b.subarray(o, o + 32)).reverse().toString("hex"); o += 32;
    const vout = u32();
    const sl = vi(); need(sl); o += sl;
    const sequence = u32();
    vin.push({ txid, vout, scriptSigBytes: sl, sequence });
  }
  const nout = vi();
  const vout = [];
  for (let i = 0; i < nout; i++) {
    need(8); const value = Number(b.readBigUInt64LE(o)); o += 8;
    const sl = vi(); need(sl);
    vout.push({ value, script: b.subarray(o, o + sl).toString("hex") }); o += sl;
  }
  const locktime = u32();
  if (o !== b.length) throw new HttpError(400, "trailing bytes", "bad_tx");
  return { version, vin, vout, locktime, size: b.length };
}

export function txidOf(hexStr) {
  const h1 = createHash("sha256").update(Buffer.from(hexStr, "hex")).digest();
  return Buffer.from(createHash("sha256").update(h1).digest()).reverse().toString("hex");
}

/** The bundle a browser sends to open a withdrawal: shape, sizes and self-consistency. The
 *  worker re-checks it against the chain and pqb's own packet code before any GPU is rented. */
export function checkBundle(b) {
  const bad = (m) => { throw new HttpError(400, `bundle: ${m}`, "bad_bundle"); };
  if (!b || b.pqvault_bundle !== 1) bad("not a PQVAULT bundle");
  if (!NETWORKS.includes(b.network)) bad("network");
  if (!HEX64.test(b.script_sha256 ?? "")) bad("script_sha256");
  const f = b.funding;
  if (!f || !HEX64.test(f.txid ?? "") || !Number.isInteger(f.vout) || f.vout < 0 || !Number.isSafeInteger(f.value) || f.value <= 0) bad("funding");
  if (typeof b.destination !== "string" || b.destination.length > 100) bad("destination");
  if (!/^[0-9a-f]{4,84}$/.test(b.dest_script ?? "")) bad("dest_script");
  if (!Number.isSafeInteger(b.amount_sats) || !Number.isSafeInteger(b.fee_sats) || b.fee_sats <= 0 || b.amount_sats + b.fee_sats !== f.value) bad("amounts");
  if (!(Number(b.fee_rate) > 0) || b.fee_rate > 1000) bad("fee_rate");
  if (!Number.isInteger(b.vsize_bound) || b.vsize_bound < 1000 || b.vsize_bound > 4000) bad("vsize_bound");
  if (Math.ceil(b.vsize_bound * b.fee_rate) !== b.fee_sats) bad("fee does not match rate x bound");
  const t = parseLegacyTx(b.template_hex ?? "");
  if (t.vin.length !== 1 || t.vin[0].txid !== f.txid || t.vin[0].vout !== f.vout || t.vin[0].scriptSigBytes !== 0) bad("template input");
  if (t.vout.length !== 1 || t.vout[0].value !== b.amount_sats || t.vout[0].script !== b.dest_script) bad("template output");
  if (!Array.isArray(b.packets) || b.packets.length !== 3) bad("packets");
  b.packets.forEach((p, i) => {
    if (p?.stage !== i || p.script_sha256 !== b.script_sha256 || p.contains_no_secret !== true) bad(`packet ${i}`);
    if (i === 0 && (p.kind !== "pinning" || p.tx_template !== b.template_hex)) bad("packet 0 template");
    if (i > 0 && p.kind !== "round") bad(`packet ${i} kind`);
  });
  return t;
}

// ------------------------------------------------------------------------------------ views
const ALIVE_SEC = 180;
function heartbeat(v, now) {
  if (!v) return null;
  const age = Math.round((now - Date.parse(v.at)) / 1000);
  return { ...v, age_sec: age, alive: age <= ALIVE_SEC };
}

export async function statsCore({ query }, q, deps) {
  const net = network(query.network);
  const now = deps.now();
  const [v] = await q(`select
      count(*)::int as created,
      count(*) filter (where status in ('funded','funded_twice','spent'))::int as funded_ever,
      count(*) filter (where status in ('funded','funded_twice'))::int as active,
      coalesce(sum(sats) filter (where status in ('funded','funded_twice')), 0)::bigint as locked_sats,
      count(*) filter (where status = 'spent')::int as spent
    from vaults where network = $1`, [net]);
  const [j] = await q(`select
      count(*) filter (where status = 'mined')::int as withdrawals,
      count(*) filter (where status in ('paid','grinding','solved','signed','submitted','held'))::int as in_progress,
      coalesce(sum(gpu_usd), 0)::float as gpu_usd
    from jobs where network = $1`, [net]);
  const [b] = await q(`select count(*)::int as n, coalesce(sum(spend_lamports), 0)::bigint as lamports from burns where burn_signature is not null`);
  const kv = Object.fromEntries((await q(`select key, value from kv where key = any($1::text[])`, [["exposed_btc", "heartbeat:worker", "heartbeat:backstop", "pqv_burned"]])).map((r) => [r.key, r.value]));
  const latest = await q(`select funding_txid, sats, funded_at from vaults where network = $1 and funding_txid is not null order by funded_at desc nulls last, id desc limit 5`, [net]);
  return {
    status: 200, cache: 10,
    body: {
      network: net,
      vaults: { created: v.created, funded: v.funded_ever, active: v.active, spent: v.spent },
      btc_locked: btc(v.locked_sats), sats_locked: Number(v.locked_sats),
      withdrawals: { mined: j.withdrawals, in_progress: j.in_progress },
      gpu_usd_spent: Math.round(j.gpu_usd * 100) / 100,
      pqv_burn: { burns: b.n, sol_spent: Number(b.lamports) / 1e9, tokens_burned_raw: kv.pqv_burned?.raw ?? null },
      quantum_exposed_btc: kv.exposed_btc ?? null,
      latest_vault_txids: latest.map((r) => ({ txid: r.funding_txid, url: txUrl(net, r.funding_txid), btc: btc(r.sats), funded_at: iso(r.funded_at) })),
      worker: heartbeat(kv["heartbeat:worker"], now),
      backstop: heartbeat(kv["heartbeat:backstop"], now),
      now: new Date(now).toISOString(),
    },
  };
}

function vaultJson(r) {
  return {
    network: r.network, script_sha256: r.script_sha256, status: r.status,
    funding_txid: r.funding_txid ?? null, funding_vout: r.funding_vout ?? null, funding_url: txUrl(r.network, r.funding_txid),
    btc: btc(r.sats), sats: r.sats === null || r.sats === undefined ? null : Number(r.sats),
    funded_height: r.funded_height ?? null, funded_at: iso(r.funded_at),
    spent_txid: r.spent_txid ?? null, spent_url: txUrl(r.network, r.spent_txid), spent_at: iso(r.spent_at),
    created_at: iso(r.created_at),
  };
}

export async function vaultsCore({ method, query, body }, q, deps) {
  if (method === "POST") return vaultsPost(body, q, deps);
  const net = network(query.network);
  if (query.script_sha256 !== undefined) {
    const h = String(query.script_sha256).toLowerCase();
    if (!HEX64.test(h)) throw new HttpError(400, "script_sha256 must be 64 hex", "bad_param");
    const rows = await q(`select * from vaults where network = $1 and script_sha256 = $2`, [net, h]);
    if (!rows.length) return { status: 404, cache: 5, body: { error: "unknown vault", code: "not_found" } };
    const job = await q(`select id, status from jobs where network = $1 and script_sha256 = $2 and status <> 'expired' order by created_at desc limit 1`, [net, h]);
    return { status: 200, cache: 5, body: { vault: vaultJson(rows[0]), job: job[0] ? { id: job[0].id, status: job[0].status } : null } };
  }
  const limit = intParam(query.limit, 50, 1, 200);
  const rows = await q(`select * from vaults where network = $1 and status in ('funding_seen','funded','funded_twice','spent')
    order by coalesce(funded_at, created_at) desc, id desc limit $2`, [net, limit]);
  return { status: 200, cache: 10, body: { network: net, vaults: rows.map(vaultJson) } };
}

async function vaultsPost(body, q) {
  const net = network(body.network, null);
  const h = String(body.script_sha256 ?? "").toLowerCase();
  if (!HEX64.test(h)) throw new HttpError(400, "script_sha256 must be 64 hex", "bad_param");
  if (body.op === "register") {
    if (body.script_bytes !== undefined && body.script_bytes !== 4696) throw new HttpError(400, "not a PQB vault script", "bad_vault");
    const dep = body.deposit_address === undefined ? null : String(body.deposit_address);
    if (dep !== null && !/^(bc1q|tb1q)[0-9a-z]{38}$/.test(dep)) throw new HttpError(400, "deposit_address", "bad_param");
    await q(`insert into vaults (network, script_sha256, deposit_address) values ($1, $2, $3) on conflict (network, script_sha256) do nothing`, [net, h, dep]);
    return { status: 200, body: { ok: true } };
  }
  if (body.op === "funding") {
    const txid = String(body.txid ?? "").toLowerCase();
    if (!HEX64.test(txid)) throw new HttpError(400, "txid must be 64 hex", "bad_param");
    const r = await q(`update vaults set funding_reported_txid = $3, status = case when status = 'created' then 'funding_seen' else status end
      where network = $1 and script_sha256 = $2 and status in ('created','funding_seen') returning id`, [net, h, txid]);
    if (!r.length) throw new HttpError(404, "unknown vault, or it is already funded", "not_found");
    return { status: 200, body: { ok: true, note: "the worker confirms it on chain" } };
  }
  throw new HttpError(400, "op must be register or funding", "bad_op");
}

export async function quoteCore({ query }, q, deps) {
  const net = network(query.network);
  const mint = mintParam(query.mint);
  const p = await priceNow(deps, net);
  const c = config(deps.env);
  const out = { network: net, mint, price_usd: p.usd, sol_usd: p.sol_usd, price_lamports: p.lamports, price_sol: p.lamports / 1e9,
    ttl_minutes: c.quoteTtlMin, fee_wallet: c.feeWallet || null, accepting_jobs: !c.paused && !!c.feeWallet };
  if (mint !== "SOL") {
    const t = await tokenInfo(deps, mint);
    out.token = { usd_price: t.usdPrice, estimated_ui_amount: t.usdPrice ? Math.ceil((p.usd / t.usdPrice) * (1 + c.slippageBps / 1e4) * 1e6) / 1e6 : null,
      note: "the exact amount is set by Jupiter's quote when the payment is built" };
  }
  return { status: 200, cache: 15, body: out };
}

export async function jobsCore({ body }, q, deps) {
  const c = config(deps.env);
  if (c.paused || !c.feeWallet) throw new HttpError(503, "withdrawals are paused", "paused");
  const b = body.bundle;
  checkBundle(b);
  const mint = mintParam(body.mint);
  const [v] = await q(`select * from vaults where network = $1 and script_sha256 = $2`, [b.network, b.script_sha256]);
  if (!v) throw new HttpError(404, "register the vault first (POST /api/vaults)", "unknown_vault");
  if (v.status !== "funded") throw new HttpError(409, `the vault is ${v.status}; a withdrawal needs a confirmed, single funding`, "not_funded");
  if (v.funding_txid !== b.funding.txid || v.funding_vout !== b.funding.vout || Number(v.sats) !== b.funding.value)
    throw new HttpError(409, "the bundle does not spend the vault's confirmed funding output", "wrong_outpoint");
  const now = deps.now();
  // an unpaid quote may be replaced; anything else blocks a second withdrawal for good
  await q(`update jobs set status = 'expired', updated_at = now() where network = $1 and script_sha256 = $2 and status = 'awaiting_payment' and pay_signature is null`, [b.network, b.script_sha256]);
  const p = await priceNow(deps, b.network);
  const id = deps.newId();
  const expires = new Date(now + c.quoteTtlMin * 60_000).toISOString();
  try {
    await q(`insert into jobs (id, network, script_sha256, status, bundle, destination, amount_sats, fee_sats, fee_rate, funding_txid, funding_vout, funding_sats,
        pay_mint, price_usd, sol_usd, price_lamports, quote_expires_at)
      values ($1, $2, $3, 'awaiting_payment', $4::jsonb, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [id, b.network, b.script_sha256, JSON.stringify(b), b.destination, b.amount_sats, b.fee_sats, b.fee_rate, b.funding.txid, b.funding.vout, b.funding.value,
        mint, p.usd, p.sol_usd, p.lamports, expires]);
  } catch (e) {
    if (/jobs_one_per_vault|duplicate key/.test(String(e.message))) throw new HttpError(409, "this vault already has a withdrawal", "job_exists");
    throw e;
  }
  return { status: 200, body: { job_id: id, status: "awaiting_payment", quote: { mint, price_usd: p.usd, sol_usd: p.sol_usd, price_lamports: p.lamports, expires_at: expires, fee_wallet: c.feeWallet } } };
}

export function jobJson(r) {
  return {
    id: r.id, network: r.network, script_sha256: r.script_sha256, status: r.status,
    destination: r.destination, amount_sats: Number(r.amount_sats), fee_sats: Number(r.fee_sats), fee_rate: Number(r.fee_rate),
    funding: { txid: r.funding_txid, vout: r.funding_vout, sats: Number(r.funding_sats) },
    quote: { mint: r.pay_mint, price_usd: Number(r.price_usd), sol_usd: Number(r.sol_usd), price_lamports: Number(r.price_lamports), expires_at: iso(r.quote_expires_at) },
    payment: r.pay_signature ? { signature: r.pay_signature, payer: r.payer ?? null, lamports: r.paid_lamports === null || r.paid_lamports === undefined ? null : Number(r.paid_lamports), confirmed_at: iso(r.paid_at) } : null,
    grind: { stages_solved: r.stages_solved, stages_total: r.stages_total, progress: r.progress ?? null, gpu_usd: Math.round(Number(r.gpu_usd) * 100) / 100, runs: r.grind_runs, started_at: iso(r.grind_started_at) },
    solutions: r.solutions ?? [],
    spend: r.spend_txid ? { txid: r.spend_txid, url: txUrl(r.network, r.spend_txid), verify: r.verify ?? null, slipstream: r.slipstream ?? null,
      submitted_at: iso(r.submitted_at), mined_height: r.mined_height ?? null, mined_at: iso(r.mined_at) } : null,
    error: r.error ?? null,
    created_at: iso(r.created_at), updated_at: iso(r.updated_at),
  };
}

export async function jobCore({ method, query, body }, q, deps) {
  const id = String(query.id ?? "");
  if (!/^pqv_[0-9a-f]{24}$/.test(id)) throw new HttpError(400, "bad job id", "bad_param");
  const [r] = await q(`select * from jobs where id = $1`, [id]);
  if (!r) return { status: 404, body: { error: "unknown job", code: "not_found" } };
  if (method === "GET") {
    const out = jobJson(r);
    if (query.bundle === "1") out.bundle = r.bundle;
    return { status: 200, cache: 0, body: out };
  }
  if (body.op === "pay") {
    const sig = String(body.signature ?? "");
    if (!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(sig)) throw new HttpError(400, "signature", "bad_param");
    if (r.status !== "awaiting_payment" && r.status !== "expired") throw new HttpError(409, `job is ${r.status}`, "bad_state");
    if (r.pay_signature && r.pay_signature !== sig) throw new HttpError(409, "a payment is already recorded for this job", "already_paid");
    try {
      await q(`update jobs set pay_signature = $2, status = 'awaiting_payment', updated_at = now() where id = $1 and (pay_signature is null or pay_signature = $2)`, [id, sig]);
    } catch (e) {
      if (/duplicate key/.test(String(e.message))) throw new HttpError(409, "that signature paid another job", "sig_reused");
      throw e;
    }
    return { status: 200, body: { ok: true, note: "the worker confirms it on chain" } };
  }
  if (body.op === "sign") {
    const hex = String(body.tx_hex ?? "").toLowerCase();
    if (hex.length > 8000) throw new HttpError(400, "spend too large", "bad_tx");
    const t = parseLegacyTx(hex);
    if (t.vin.length !== 1 || t.vin[0].txid !== r.funding_txid || t.vin[0].vout !== r.funding_vout)
      throw new HttpError(400, "the spend does not spend this vault's outpoint", "bad_tx");
    if (t.vout.length !== 1 || t.vout[0].value !== Number(r.amount_sats) || t.vout[0].script !== r.bundle.dest_script)
      throw new HttpError(400, "the spend does not pay what the withdrawal was ground for", "bad_tx");
    if (r.spend_hex) {
      if (r.spend_hex !== hex) throw new HttpError(409, "a different spend was already recorded; only the first may ever be sent", "second_witness");
      return { status: 200, body: { ok: true, txid: r.spend_txid, status: r.status } };
    }
    if (r.status !== "solved") throw new HttpError(409, `job is ${r.status}`, "bad_state");
    const txid = txidOf(hex);
    await q(`update jobs set spend_hex = $2, spend_txid = $3, status = 'signed', updated_at = now() where id = $1 and spend_hex is null`, [id, hex, txid]);
    return { status: 200, body: { ok: true, txid, status: "signed" } };
  }
  throw new HttpError(400, "op must be pay or sign", "bad_op");
}
