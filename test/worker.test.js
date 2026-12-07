// Worker: chain checks, payment verification, the grind driver's events, Core verification and
// Slipstream submission, tracking to "mined". Plus one end-to-end run through every real component
// that works offline (browser module -> API -> worker -> pqb driver -> browser signs -> Bitcoin
// Core's VerifyScript -> Slipstream stand-in) on a rehearsal (elided-puzzle) vault.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { freshDb, realBundle, fakeFetch, priceRoute } from "./helpers.js";
import { vaultChainState, checkVaults } from "../worker/vaults.js";
import { verifyPayment, memoText } from "../worker/payments.js";
import { checkPayments, grindNext, submitSigned, trackSubmitted, expireQuotes } from "../worker/jobs.js";
import { toWslPath, splitArgs, grindArgv } from "../worker/grind.js";
import { burnBudget } from "../worker/crank.js";
import { workerConfig } from "../worker/env.js";
import { exposedFigure } from "../worker/worker.js";
import { jobCore, jobsCore, vaultsCore } from "../api/_lib.js";

const wreq = createRequire(new URL("../worker/package.json", import.meta.url));
const { PublicKey, Keypair } = wreq("@solana/web3.js");
const SPK = "ab".repeat(4696);
const FEE = Keypair.generate().publicKey.toBase58();

function fakeChain(over = {}) {
  return {
    utxos: async () => [], txs: async () => [], tx: async () => null, outspend: async () => ({ spent: false }), ...over,
  };
}

test("vault chain state: funded, pending, twice, spent, not-PQB", async () => {
  const u = (txid, conf = true) => ({ txid, vout: 0, value: 50_000, status: { confirmed: conf, block_height: conf ? 10 : undefined, block_time: 1_790_000_000 } });
  const tx = (spk) => ({ vout: [{ scriptpubkey: spk, value: 50_000 }] });
  assert.equal((await vaultChainState(fakeChain({ utxos: async () => [u("aa")], tx: async () => tx(SPK) }), "h")).state, "funded");
  assert.equal((await vaultChainState(fakeChain({ utxos: async () => [u("aa", false)], tx: async () => tx(SPK) }), "h")).state, "funding_seen");
  assert.equal((await vaultChainState(fakeChain({ utxos: async () => [u("aa"), u("bb")], tx: async () => tx(SPK) }), "h")).state, "funded_twice");
  assert.equal((await vaultChainState(fakeChain({ utxos: async () => [u("aa")], tx: async () => tx("0014" + "00".repeat(20)) }), "h")).pqb, false);
  const spent = await vaultChainState(fakeChain({ txs: async () => [{ txid: "aa", vout: [{ scriptpubkey: SPK, value: 50_000, scriptpubkey_type: "nonstandard" }], status: { block_height: 9 } }],
    outspend: async () => ({ spent: true, txid: "cc", status: { block_height: 12 } }) }), "h");
  assert.equal(spent.state, "spent");
  assert.equal(spent.spent.txid, "cc");
});

let db;
before(async () => { db = await freshDb(); });
after(async () => { await db.close(); });

test("checkVaults: a reported funding becomes funded with the chain's numbers", async () => {
  const h = "12".repeat(32);
  await db.q(`insert into vaults (network, script_sha256, status, funding_reported_txid) values ('main', $1, 'funding_seen', $2)`, [h, "aa".repeat(32)]);
  const chain = fakeChain({ utxos: async () => [{ txid: "aa".repeat(32), vout: 0, value: 61_000, status: { confirmed: true, block_height: 978_900, block_time: 1_796_000_000 } }],
    tx: async () => ({ vout: [{ scriptpubkey: SPK, value: 61_000 }] }) });
  const ch = await checkVaults({ q: db.q, chains: { main: chain, testnet4: chain }, cfg: workerConfig({}) });
  assert.deepEqual(ch.map((c) => c.to), ["funded"]);
  const [v] = await db.q(`select * from vaults where script_sha256 = $1`, [h]);
  assert.equal(Number(v.sats), 61_000);
  assert.equal(v.funded_height, 978_900);
});

function solTx({ jobId, gained = 200_000_000, err = null, memo = true }) {
  const payer = Keypair.generate().publicKey;
  return {
    slot: 5, blockTime: 1,
    transaction: { message: { staticAccountKeys: [payer, new PublicKey(FEE)] } },
    meta: { err, preBalances: [5e9, 1e9], postBalances: [5e9 - gained - 5000, 1e9 + gained], logMessages: memo ? [`Program log: Memo (len 28): "${memoText(jobId)}"`] : [], loadedAddresses: { writable: [], readonly: [] } },
  };
}

test("verifyPayment: amount, memo, success", async () => {
  const job = { id: "pqv_" + "a".repeat(24), pay_signature: "s", price_lamports: 150_000_000 };
  const conn = (t) => ({ getTransaction: async () => t });
  assert.equal((await verifyPayment(conn(solTx({ jobId: job.id })), job, FEE)).state, "ok");
  assert.equal((await verifyPayment(conn(solTx({ jobId: job.id, gained: 1 })), job, FEE)).state, "failed");
  assert.equal((await verifyPayment(conn(solTx({ jobId: "pqv_other" })), job, FEE)).state, "failed");
  assert.equal((await verifyPayment(conn(solTx({ jobId: job.id, err: { InstructionError: [0, "x"] } })), job, FEE)).state, "failed");
  assert.equal((await verifyPayment(conn(null), job, FEE)).state, "pending");
});

// ---------------------------------------------------------------------------------- the grind
function fakeSpawn(lines, code = 0) {
  const calls = [];
  const fn = (cmd, args) => {
    calls.push([cmd, ...args]);
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough();
    setImmediate(() => {
      for (const l of (typeof lines === "function" ? lines(cmd, args) : lines)) child.stdout.write(JSON.stringify(l) + "\n");
      child.stdout.end(); child.stderr.end();
      setImmediate(() => child.emit("close", code));
    });
    return child;
  };
  fn.calls = calls;
  return fn;
}

const sol = (stage) => ({ nonce: 1000 + stage, variant: 0, menu_index: 1, encoding: 0, ladder: 0, digest: "30" + "1d".repeat(31) });

async function paidJob(q, B, net = "testnet4") {
  const id = "pqv_" + Math.random().toString(16).slice(2).padEnd(24, "0").slice(0, 24);
  await q(`insert into jobs (id, network, script_sha256, status, bundle, destination, amount_sats, fee_sats, fee_rate, funding_txid, funding_vout, funding_sats, pay_mint, price_usd, sol_usd, price_lamports, quote_expires_at, paid_at)
    values ($1,$2,$3,'paid',$4::jsonb,$5,$6,$7,$8,$9,$10,$11,'SOL',1,140,1,now(),now())`,
    [id, net, B.bundle.script_sha256 + "", JSON.stringify(B.bundle), B.bundle.destination, B.bundle.amount_sats, B.bundle.fee_sats, B.bundle.fee_rate, B.bundle.funding.txid, B.bundle.funding.vout, B.bundle.funding.value]);
  return id;
}

test("grindNext: driver events -> progress, solutions (re-pin aware), solved", async () => {
  const B = await realBundle();
  await db.q(`delete from jobs`);
  const id = await paidJob(db.q, B);
  const spawnFn = fakeSpawn([
    { event: "plan", stage: 0, gpus: 21.5, usd_per_hour: 8.4, cap_usd: 20 },
    { event: "progress", stage: 0, track: "pin", gpus: 21, rate: 1.2e11, spent_usd: 0.4, cap_usd: 20, kind: "status" },
    { event: "solved", stage: 0, result: { solution: sol(0) } },
    { event: "solved", stage: 1, result: { solution: sol(1) } },
    { event: "solved", stage: 0, result: { solution: { ...sol(0), nonce: 77 } } },     // re-pin: stage 1 void
    { event: "solved", stage: 1, result: { solution: sol(1) } },
    { event: "solved", stage: 2, result: { solution: sol(2) } },
    { event: "done", outcome: "solved", spent_usd: 2.37, solved: 3, of: 3, solutions: [0, 1, 2].map((s) => ({ stage: s, ...sol(s), nonce: String(s ? sol(s).nonce : 77) })) },
  ]);
  const cfg = { ...workerConfig({}), workDir: mkdtempSync(join(tmpdir(), "pqvw-")) };
  const chain = fakeChain();
  const r = await grindNext({ q: db.q, chains: { main: chain, testnet4: chain }, cfg, spawnFn });
  assert.equal(r.id, id);
  assert.ok(spawnFn.calls[0].includes("grind"));
  const [j] = await db.q(`select * from jobs where id = $1`, [id]);
  assert.equal(j.status, "solved");
  assert.equal(j.stages_solved, 3);
  assert.equal(j.solutions[0].nonce, "77");
  assert.equal(Number(j.gpu_usd), 2.37);
  assert.ok(existsSync(join(cfg.workDir, id, "bundle.json")));
});

test("grindNext: a spent vault output fails the job before anything is rented", async () => {
  const B = await realBundle();
  await db.q(`delete from jobs`);
  const id = await paidJob(db.q, B);
  const spawnFn = fakeSpawn([]);
  const chain = fakeChain({ outspend: async () => ({ spent: true, txid: "ff".repeat(32) }) });
  await grindNext({ q: db.q, chains: { main: chain, testnet4: chain }, cfg: workerConfig({}), spawnFn });
  const [j] = await db.q(`select status, error from jobs where id = $1`, [id]);
  assert.equal(j.status, "failed");
  assert.equal(spawnFn.calls.length, 0);
});

function fakeSlip({ floor = 2, accept = true, state = "queued" } = {}) {
  const sent = [];
  return { sent, rate: async () => floor, submit: async (hex) => { sent.push(hex); return { accepted: accept, message: accept ? "ok" : "rejected: x" }; }, track: async (txid) => ({ state, txid }) };
}

test("submitSigned: Core verify first; mainnet never sent without it; refusal keeps the bytes", async () => {
  const B = await realBundle();
  await db.q(`delete from jobs`);
  const id = await paidJob(db.q, B);
  const hex = "aa".repeat(1500);
  await db.q(`update jobs set status = 'signed', spend_hex = $2, spend_txid = $3 where id = $1`, [id, hex, "cc".repeat(32)]);
  const slips = { main: fakeSlip(), testnet4: fakeSlip() };
  await submitSigned({ q: db.q, slips, cfg: workerConfig({}), spawnFn: fakeSpawn([{ event: "verify", ok: false, error: "SCRIPT_ERR_EVAL_FALSE" }]) });
  let [j] = await db.q(`select * from jobs where id = $1`, [id]);
  assert.equal(j.status, "failed");
  assert.equal(slips.testnet4.sent.length, 0);

  await db.q(`update jobs set status = 'signed', network = 'main', error = null where id = $1`, [id]);
  await submitSigned({ q: db.q, slips, cfg: workerConfig({}), spawnFn: fakeSpawn([{ event: "verify", ok: null, error: "no linked Core oracle" }]) });
  [j] = await db.q(`select * from jobs where id = $1`, [id]);
  assert.equal(j.status, "signed");
  assert.match(j.error, /VerifyScript/);
  assert.equal(slips.main.sent.length, 0);

  await submitSigned({ q: db.q, slips, cfg: workerConfig({}), spawnFn: fakeSpawn([{ event: "verify", ok: true, oracle: "core-linked" }]) });
  [j] = await db.q(`select * from jobs where id = $1`, [id]);
  assert.equal(j.status, "submitted");
  assert.deepEqual(slips.main.sent, [hex]);

  // mined: watched by outpoint (the spend's txid is malleable)
  await db.q(`insert into vaults (network, script_sha256, status) values ('main', $1, 'funded') on conflict do nothing`, [j.script_sha256]);
  const chain = fakeChain({ outspend: async () => ({ spent: true, txid: "dd".repeat(32), status: { confirmed: true, block_height: 979_000 } }) });
  await trackSubmitted({ q: db.q, chains: { main: chain, testnet4: chain }, slips });
  [j] = await db.q(`select * from jobs where id = $1`, [id]);
  assert.equal(j.status, "mined");
  assert.equal(j.mined_height, 979_000);
  const [v] = await db.q(`select status, spent_txid from vaults where script_sha256 = $1 and network = 'main'`, [j.script_sha256]);
  assert.equal(v.status, "spent");
});

test("payments: verified -> paid; quotes expire", async () => {
  const B = await realBundle();
  await db.q(`delete from jobs`);
  const id = await paidJob(db.q, B);
  await db.q(`update jobs set status = 'awaiting_payment', pay_signature = 'sig1', price_lamports = 150000000 where id = $1`, [id]);
  await checkPayments({ q: db.q, conn: { getTransaction: async () => solTx({ jobId: id }) }, cfg: { feeWallet: FEE } });
  const [j] = await db.q(`select status, paid_lamports from jobs where id = $1`, [id]);
  assert.equal(j.status, "paid");
  assert.equal(Number(j.paid_lamports), 200_000_000);
  await db.q(`update jobs set status = 'awaiting_payment', pay_signature = null, quote_expires_at = '2026-01-01' where id = $1`, [id]);
  const ex = await expireQuotes(db.q);
  assert.equal(ex.length, 1);
});

test("helpers: WSL paths, argv splitting, burn budget, exposed figure", () => {
  assert.equal(toWslPath("C:\\Users\\a05cr\\Desktop\\pqvault\\work\\pqv_1"), "/mnt/c/Users/a05cr/Desktop/pqvault/work/pqv_1");
  assert.deepEqual(splitArgs('wsl.exe -d Ubuntu -- "/home/u/run grind.sh" grind --job x'), ["wsl.exe", "-d", "Ubuntu", "--", "/home/u/run grind.sh", "grind", "--job", "x"]);
  const cfg = workerConfig({ GRIND_CMD: "wsl.exe -- ~/pqvault-grind/run.sh grind --job {job} --max-usd {max_usd}" });
  assert.deepEqual(grindArgv(cfg, "grind", { job: "/mnt/c/w/x", max_usd: "20.00" }).slice(-4), ["--job", "/mnt/c/w/x", "--max-usd", "20.00"]);
  const c = workerConfig({ FEE_RESERVE_SOL: "0.05", BURN_PCT: "100", BURN_MIN_SOL: "0.05" });
  assert.equal(burnBudget(0.08e9, c), 0);
  assert.equal(burnBudget(0.2e9, c), 0.15e9);
  assert.equal(burnBudget(0.2e9, { ...c, burnPct: 50 }), 0.075e9);
  assert.equal(exposedFigure({}).btc, 1_920_000);
});

// ---------------------------------------------------------------------------------- end to end
const PY = process.env.PQV_TEST_PYTHON || "/home/claude/pqv/.venv/bin/python";
test("end to end on a rehearsal vault: browser -> API -> worker + pqb driver -> browser signs -> Core -> Slipstream", { skip: !existsSync(PY) && "no python with pqb (set PQV_TEST_PYTHON)" }, async () => {
  const fx = await import("../web/dist-node/test/fixture.js");
  const { exportBundle, finishSpend } = await import("../web/dist-node/src/spend.js");
  const seedHex = Buffer.from(Array.from({ length: 32 }, (_, i) => 7 + i)).toString("hex");
  const v = fx.testVault("rehearsal", seedHex);
  const bundle = exportBundle(v, fx.FUNDING, fx.DEST, 2);
  await db.q(`delete from jobs`);
  const env = { SPEND_PRICE_USD: "19", TESTNET_PRICE_USD: "1", FEE_WALLET_PUBKEY: FEE };
  const deps = { env, fetch: fakeFetch(priceRoute(140)), now: () => Date.now(), newId: () => "pqv_" + "e".repeat(24) };
  // 1. browser registers the vault; the worker saw it funded
  await vaultsCore({ method: "POST", body: { op: "register", network: "testnet4", script_sha256: bundle.script_sha256, script_bytes: 4696 } }, db.q, deps);
  await db.q(`update vaults set status = 'funded', funding_txid = $2, funding_vout = $3, sats = $4 where script_sha256 = $1`, [bundle.script_sha256, fx.FUNDING.txid, fx.FUNDING.vout, fx.FUNDING.value]);
  // 2. browser opens the withdrawal; payment confirmed
  const { body: { job_id: id } } = await jobsCore({ body: { bundle, mint: "SOL" } }, db.q, deps);
  await db.q(`update jobs set status = 'paid', paid_at = now() where id = $1`, [id]);
  // 3. the worker grinds with the real pqb driver (CPU partial solves: a rehearsal vault)
  const grindPy = new URL("../grind/pqv_grind.py", import.meta.url).pathname;
  const cfg = { ...workerConfig({}), workDir: mkdtempSync(join(tmpdir(), "pqv-e2e-")),
    grindCmd: `${PY} -I ${grindPy} local --job {job} --partial 2`, verifyCmd: `${PY} -I ${grindPy} verify --tx {tx} --spk {spk} --amount {amount}` };
  const chain = fakeChain();
  const g = await grindNext({ q: db.q, chains: { main: chain, testnet4: chain }, cfg });
  assert.ok(g.done, JSON.stringify(g));
  let job = (await jobCore({ method: "GET", query: { id } }, db.q, deps)).body;
  assert.equal(job.status, "solved");
  assert.equal(job.solutions.length, 3);
  // 4. the browser re-derives every solution from its own lock and signs
  const s = finishSpend(v, bundle, job.solutions, { requireFull: false });
  await jobCore({ method: "POST", query: { id }, body: { op: "sign", tx_hex: s.hex } }, db.q, deps);
  // 5. the worker: Bitcoin Core's VerifyScript, then Slipstream (stand-in)
  const slips = { main: fakeSlip(), testnet4: fakeSlip({ floor: 1 }) };
  await submitSigned({ q: db.q, slips, cfg });
  job = (await jobCore({ method: "GET", query: { id } }, db.q, deps)).body;
  if (job.spend.verify?.ok === null && !process.env.PQV_REQUIRE_ORACLE) return;   // no linked oracle on this machine
  assert.equal(job.spend.verify.ok, true, JSON.stringify(job));
  assert.equal(job.status, "submitted");
  assert.deepEqual(slips.testnet4.sent, [s.hex]);
});
