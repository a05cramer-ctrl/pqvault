// The Solana payment: one unsigned v0 transaction; for tokens a Jupiter swap sized so its
// guaranteed minimum covers the price, then the transfer and the memo, all atomic.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import * as web3 from "@solana/web3.js";
import { freshDb, realBundle, fakeFetch, SOL_MINT } from "./helpers.js";
import { buildPayment, payCore, sizedQuote, MEMO_PROGRAM, memoText } from "../api/_pay.js";

const FEE = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const PAYER = web3.Keypair.generate().publicKey.toBase58();
const MINT = "Ez2zVjw85tZan1ycnJ5PywNNxR6Gm4jbXQtZKyQNu3Lv";
const JUP = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const env = { FEE_WALLET_PUBKEY: FEE, PAY_SLIPPAGE_BPS: "300" };
const conn = {
  async getLatestBlockhash() { return { blockhash: web3.Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1000 }; },
  async getTokenSupply() { return { value: { decimals: 6 } }; },
  async getAddressLookupTable() { return { value: null }; },
};
const jupIx = (n) => ({ programId: JUP, accounts: [{ pubkey: PAYER, isSigner: true, isWritable: true }], data: Buffer.from([n]).toString("base64") });

function jupiter({ rate = 1000n, priced = true } = {}) {
  // `rate` lamports out per whole token; min out = out * (1 - 3%)
  return fakeFetch((url, init) => {
    if (url.includes("/price/v3")) {
      if (url.includes(MINT)) return { json: priced ? { [MINT]: { usdPrice: 0.0002, decimals: 6 } } : {} };
      return { json: { [SOL_MINT]: { usdPrice: 140 } } };
    }
    if (url.includes("/swap/v1/quote")) {
      const amount = BigInt(new URL(url).searchParams.get("amount"));
      const out = (amount * rate) / 1_000_000n;
      return { json: { inAmount: String(amount), outAmount: String(out), otherAmountThreshold: String((out * 97n) / 100n), priceImpactPct: "0.01" } };
    }
    if (url.includes("/swap/v1/swap-instructions")) {
      const body = JSON.parse(init.body);
      assert.equal(body.userPublicKey, PAYER);
      assert.equal(body.wrapAndUnwrapSol, true);
      return { json: { computeBudgetInstructions: [jupIx(1)], setupInstructions: [jupIx(2)], swapInstruction: jupIx(3), cleanupInstruction: jupIx(4), addressLookupTableAddresses: [] } };
    }
  });
}

const job = (over = {}) => ({ id: "pqv_" + "1".repeat(24), pay_mint: "SOL", price_lamports: "135714286", sol_usd: "140", ...over });
const decode = (b64) => web3.VersionedTransaction.deserialize(Buffer.from(b64, "base64"));
const ixs = (tx) => tx.message.compiledInstructions.map((ix) => ({ program: tx.message.staticAccountKeys[ix.programIdIndex].toBase58(), data: Buffer.from(ix.data) }));

test("SOL: transfer of exactly the price to the fee wallet, memo naming the job", async () => {
  const r = await buildPayment({ job: job(), payer: PAYER, deps: { env, fetch: jupiter() }, conn, web3 });
  const tx = decode(r.tx_base64);
  assert.equal(tx.message.staticAccountKeys[0].toBase58(), PAYER);
  const list = ixs(tx);
  const transfer = list.find((i) => i.program === web3.SystemProgram.programId.toBase58());
  assert.equal(transfer.data.readUInt32LE(0), 2);                          // SystemProgram::Transfer
  assert.equal(transfer.data.readBigUInt64LE(4), 135714286n);
  assert.ok(tx.message.staticAccountKeys.some((k) => k.toBase58() === FEE));
  const memo = list.find((i) => i.program === MEMO_PROGRAM);
  assert.equal(memo.data.toString(), memoText(job().id));
  assert.equal(tx.signatures.length, 1);
});

test("token: swap sized so the minimum out covers the price; swap, unwrap, transfer, memo in order", async () => {
  const f = jupiter({ rate: 1000n });
  const r = await buildPayment({ job: job({ pay_mint: MINT }), payer: PAYER, deps: { env, fetch: f }, conn, web3 });
  assert.ok(BigInt(r.swap.min_out_lamports) >= 135714286n);
  const list = ixs(decode(r.tx_base64));
  const order = list.map((i) => (i.program === JUP ? `jup${i.data[0]}` : i.program === MEMO_PROGRAM ? "memo" : i.program === web3.SystemProgram.programId.toBase58() ? "transfer" : i.program));
  assert.deepEqual(order, ["jup1", "jup2", "jup3", "jup4", "transfer", "memo"]);
});

test("token without a price: sized from a 1-token probe, then corrected", async () => {
  const q = await sizedQuote({ env, fetch: jupiter({ rate: 777n, priced: false }) }, MINT, 135714286n, 6);
  assert.ok(BigInt(q.otherAmountThreshold) >= 135714286n);
  assert.ok(BigInt(q.otherAmountThreshold) < 135714286n * 110n / 100n, "not wildly oversized");
});

let db;
before(async () => { db = await freshDb(); });
after(async () => { await db.close(); });

test("payCore: only for an unpaid, unexpired job", async () => {
  const B = await realBundle();
  const id = "pqv_" + "2".repeat(24);
  await db.q(`insert into jobs (id, network, script_sha256, status, bundle, destination, amount_sats, fee_sats, fee_rate, funding_txid, funding_vout, funding_sats, pay_mint, price_usd, sol_usd, price_lamports, quote_expires_at)
    values ($1,'main',$2,'awaiting_payment',$3::jsonb,'x',1,1,2,$4,1,2,'SOL',19,140,135714286,$5)`, [id, B.bundle.script_sha256, JSON.stringify(B.bundle), "ab".repeat(32), "2026-12-06T12:15:00Z"]);
  const deps = { env, fetch: jupiter(), now: () => Date.parse("2026-12-06T12:00:00Z"), conn, web3 };
  const r = await payCore({ body: { job_id: id, payer: PAYER } }, db.q, deps);
  assert.ok(r.body.tx_base64);
  await assert.rejects(payCore({ body: { job_id: id, payer: PAYER } }, db.q, { ...deps, now: () => Date.parse("2026-12-06T13:00:00Z") }), /expired/);
  await db.q(`update jobs set pay_signature = 'x' where id = $1`, [id]);
  await assert.rejects(payCore({ body: { job_id: id, payer: PAYER } }, db.q, deps), /payment recorded/);
});
