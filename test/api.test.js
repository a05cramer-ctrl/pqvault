// The site API on a real Postgres engine (PGlite) with schema.sql: vault registration, the board,
// opening a withdrawal from a real browser bundle, payment and signed-spend recording, and every
// refusal that keeps a vault to ONE withdrawal.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { freshDb, realBundle, fakeFetch, priceRoute } from "./helpers.js";
import { checkBundle, jobCore, jobsCore, parseLegacyTx, quoteCore, statsCore, txidOf, vaultsCore, handler } from "../api/_lib.js";

let db, B;
const env = { SPEND_PRICE_USD: "19", TESTNET_PRICE_USD: "1", FEE_WALLET_PUBKEY: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", QUOTE_TTL_MIN: "15" };
let ids = 0;
const deps = (over = {}) => ({ env, fetch: fakeFetch(priceRoute(140)), now: () => Date.parse("2026-12-06T12:00:00Z"), newId: () => "pqv_" + String(++ids).padStart(24, "0"), ...over });

before(async () => { db = await freshDb(); B = await realBundle(); });
after(async () => { await db.close(); });

test("bundle check accepts a real browser bundle and refuses tampering", () => {
  const b = B.bundle;
  const t = checkBundle(structuredClone(b));
  assert.equal(t.vin[0].txid, b.funding.txid);
  for (const mut of [
    (x) => { x.amount_sats += 1; },
    (x) => { x.fee_sats += 1; x.amount_sats -= 1; },
    (x) => { x.packets[0].tx_template = x.packets[0].tx_template.replace(/..$/, "01"); },
    (x) => { x.packets = x.packets.slice(0, 2); },
    (x) => { x.packets[1].contains_no_secret = false; },
    (x) => { x.network = "signet"; },
  ]) {
    const x = structuredClone(b); mut(x);
    assert.throws(() => checkBundle(x), /bundle|template|transaction/);
  }
});

test("vault registration, funding report, board", async () => {
  const h = B.bundle.script_sha256;
  let r = await vaultsCore({ method: "POST", body: { op: "register", network: "testnet4", script_sha256: h, deposit_address: B.vault.deposit.address, script_bytes: 4696 } }, db.q, deps());
  assert.equal(r.status, 200);
  await vaultsCore({ method: "POST", body: { op: "register", network: "testnet4", script_sha256: h } }, db.q, deps());   // idempotent
  await assert.rejects(vaultsCore({ method: "POST", body: { op: "register", network: "testnet4", script_sha256: h, script_bytes: 9923 } }, db.q, deps()), /not a PQB/);
  r = await vaultsCore({ method: "POST", body: { op: "funding", network: "testnet4", script_sha256: h, txid: B.bundle.funding.txid } }, db.q, deps());
  assert.equal(r.status, 200);
  // the board counts only what the worker confirmed on chain
  let s = await statsCore({ query: { network: "testnet4" } }, db.q, deps());
  assert.equal(s.body.vaults.created, 1);
  assert.equal(s.body.btc_locked, 0);
  await db.q(`update vaults set status = 'funded', funding_txid = $1, funding_vout = $2, sats = $3, funded_at = now(), funded_height = 100 where script_sha256 = $4`,
    [B.bundle.funding.txid, B.bundle.funding.vout, B.bundle.funding.value, h]);
  s = await statsCore({ query: { network: "testnet4" } }, db.q, deps());
  assert.equal(s.body.vaults.active, 1);
  assert.equal(s.body.btc_locked, 0.002);
  assert.equal(s.body.latest_vault_txids[0].txid, B.bundle.funding.txid);
  const list = await vaultsCore({ method: "GET", query: { network: "testnet4" } }, db.q, deps());
  assert.equal(list.body.vaults.length, 1);
  assert.equal(list.body.vaults[0].sats, 200000);
  const one = await vaultsCore({ method: "GET", query: { network: "testnet4", script_sha256: h } }, db.q, deps());
  assert.equal(one.body.vault.status, "funded");
});

test("quote: lamports from the USD price and Jupiter's SOL price", async () => {
  const r = await quoteCore({ query: { network: "main", mint: "SOL" } }, db.q, deps());
  assert.equal(r.body.price_usd, 19);
  assert.equal(r.body.price_lamports, Math.ceil((19 / 140) * 1e9));
  const t = await quoteCore({ query: { network: "testnet4" } }, db.q, deps());
  assert.equal(t.body.price_usd, 1);
  await assert.rejects(quoteCore({ query: { network: "main", mint: "not-a-mint" } }, db.q, deps()), /mint/);
});

let jobId;
test("open a withdrawal; one per vault", async () => {
  const r = await jobsCore({ body: { bundle: B.bundle, mint: "SOL" } }, db.q, deps());
  assert.equal(r.status, 200);
  jobId = r.body.job_id;
  assert.equal(r.body.quote.price_lamports, Math.ceil((1 / 140) * 1e9));
  // an unpaid quote is replaced by a new one (the old one expires) ...
  const r2 = await jobsCore({ body: { bundle: B.bundle, mint: "SOL" } }, db.q, deps());
  const [old] = await db.q(`select status from jobs where id = $1`, [jobId]);
  assert.equal(old.status, "expired");
  jobId = r2.body.job_id;
  // ... but once paid, never a second job
  await jobCore({ method: "POST", query: { id: jobId }, body: { op: "pay", signature: "5".repeat(88) } }, db.q, deps());
  await assert.rejects(jobsCore({ body: { bundle: B.bundle, mint: "SOL" } }, db.q, deps()), /already has a withdrawal/);
  // a bundle that spends some other outpoint is refused
  const other = structuredClone(B.bundle); other.script_sha256 = "00".repeat(32); other.packets.forEach((p) => { p.script_sha256 = other.script_sha256; });
  await assert.rejects(jobsCore({ body: { bundle: other } }, db.q, deps()), /register the vault/);
});

test("job view hides nothing secret and records payment once", async () => {
  const g = await jobCore({ method: "GET", query: { id: jobId } }, db.q, deps());
  assert.equal(g.body.status, "awaiting_payment");
  assert.equal(g.body.payment.signature, "5".repeat(88));
  assert.equal(g.body.bundle, undefined);
  const gb = await jobCore({ method: "GET", query: { id: jobId, bundle: "1" } }, db.q, deps());
  assert.equal(gb.body.bundle.script_sha256, B.bundle.script_sha256);
  await assert.rejects(jobCore({ method: "POST", query: { id: jobId }, body: { op: "pay", signature: "6".repeat(88) } }, db.q, deps()), /already recorded/);
});

test("signed spend: must spend the vault outpoint and pay the ground output; first one wins forever", async () => {
  const tpl = B.bundle.template_hex;
  // stand-in "signed" spend: the template with a scriptSig (the API only checks binding, the worker runs Core)
  const t = parseLegacyTx(tpl);
  assert.equal(t.vout[0].value, B.bundle.amount_sats);
  const withSig = (fill) => tpl.slice(0, 8 + 2 + 64 + 8) + "02" + fill + tpl.slice(8 + 2 + 64 + 8 + 2);
  const good = withSig("51ab");
  const other = withSig("52ab");
  await assert.rejects(jobCore({ method: "POST", query: { id: jobId }, body: { op: "sign", tx_hex: good } }, db.q, deps()), /job is awaiting_payment/);
  await db.q(`update jobs set status = 'solved' where id = $1`, [jobId]);
  const bad = tpl.replace(B.bundle.funding.txid.match(/../g).reverse().join(""), "cd".repeat(32));
  await assert.rejects(jobCore({ method: "POST", query: { id: jobId }, body: { op: "sign", tx_hex: bad } }, db.q, deps()), /outpoint/);
  const r = await jobCore({ method: "POST", query: { id: jobId }, body: { op: "sign", tx_hex: good } }, db.q, deps());
  assert.equal(r.body.txid, txidOf(good));
  const again = await jobCore({ method: "POST", query: { id: jobId }, body: { op: "sign", tx_hex: good } }, db.q, deps());
  assert.equal(again.body.txid, r.body.txid);
  await assert.rejects(jobCore({ method: "POST", query: { id: jobId }, body: { op: "sign", tx_hex: other } }, db.q, deps()), /only the first/);
});

test("vercel handler: CORS, methods, errors as JSON", async () => {
  const h = handler(statsCore);
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; } };
  await h({ method: "DELETE", url: "/api/stats" }, res, { query: db.q, deps: deps() });
  assert.equal(res.statusCode, 405);
  assert.equal(res.headers["Access-Control-Allow-Origin"], "*");
  const ok = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; } };
  await h({ method: "GET", url: "/api/stats?network=testnet4" }, ok, { query: db.q, deps: deps() });
  assert.equal(ok.statusCode, 200);
  assert.equal(JSON.parse(ok.body).network, "testnet4");
});
