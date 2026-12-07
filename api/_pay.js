// The Solana payment for a withdrawal, built server-side so the RPC key never reaches a browser.
// One unsigned v0 transaction the user signs once in Phantom:
//   SOL:    [compute budget] transfer(price -> fee wallet) memo("pqvault:<job>")
//   token:  [Jupiter compute budget + setup] swap(token -> SOL, ExactIn, sized so the GUARANTEED
//           minimum out covers the price) [cleanup: unwrap] transfer(price -> fee wallet) memo
// The swap and the transfer are in the same transaction: if the swap returns less than the
// price, the transfer fails and nothing happens. Any surplus above the price stays with the user.
import { HttpError, SOL_MINT, config, tokenInfo } from "./_lib.js";

export const MEMO_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const memoText = (jobId) => `pqvault:${jobId}`;

function ixFromJup(web3, ix) {
  return new web3.TransactionInstruction({
    programId: new web3.PublicKey(ix.programId),
    keys: ix.accounts.map((a) => ({ pubkey: new web3.PublicKey(a.pubkey), isSigner: a.isSigner, isWritable: a.isWritable })),
    data: Buffer.from(ix.data, "base64"),
  });
}

async function jup(deps, path, init) {
  const { jupiter } = config(deps.env);
  const r = await deps.fetch(`${jupiter}${path}`, init);
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || j.error) throw new HttpError(502, `Jupiter: ${j?.error ?? `HTTP ${r.status}`}`, "jupiter");
  return j;
}

/** A Jupiter ExactIn quote for `mint` -> SOL whose otherAmountThreshold (the minimum out after
 *  slippage) is at least `lamports`. Sized from the token's price, else from a 1-token probe. */
export async function sizedQuote(deps, mint, lamports, decimals) {
  const { slippageBps } = config(deps.env);
  const one = 10n ** BigInt(decimals);
  const q = (amount) => jup(deps, `/swap/v1/quote?inputMint=${mint}&outputMint=${SOL_MINT}&amount=${amount}&slippageBps=${slippageBps}&swapMode=ExactIn&restrictIntermediateTokens=true`);
  let amount;
  const t = await tokenInfo(deps, mint);
  const solUsd = deps.solUsd;
  if (t.usdPrice && solUsd) {
    const ui = (Number(lamports) / 1e9) * solUsd / t.usdPrice;
    amount = BigInt(Math.ceil(ui * 1.04 * Number(one)));
  } else {
    const probe = await q(one);
    const out = BigInt(probe.outAmount);
    if (out <= 0n) throw new HttpError(502, "no route from this token to SOL", "no_route");
    amount = (BigInt(lamports) * one * 104n) / (out * 100n) + 1n;
  }
  for (let i = 0; i < 4; i++) {
    const quote = await q(amount);
    const min = BigInt(quote.otherAmountThreshold);
    if (min >= BigInt(lamports)) return quote;
    amount = (amount * BigInt(lamports) * 102n) / (min * 100n || 1n) + 1n;
  }
  throw new HttpError(502, "could not size a swap that covers the price (thin liquidity?)", "no_route");
}

export async function buildPayment({ job, payer, deps, conn, web3 }) {
  const c = config(deps.env);
  if (!c.feeWallet) throw new HttpError(503, "no fee wallet configured", "paused");
  const user = new web3.PublicKey(payer);
  const fee = new web3.PublicKey(c.feeWallet);
  const price = BigInt(job.price_lamports);
  const ixs = [];
  let alts = [];
  let swap = null;
  if (job.pay_mint === "SOL") {
    ixs.push(web3.ComputeBudgetProgram.setComputeUnitLimit({ units: 30_000 }),
      web3.ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }));
  } else {
    const mint = new web3.PublicKey(job.pay_mint);
    const supply = await conn.getTokenSupply(mint).catch(() => null);
    if (!supply) throw new HttpError(400, "unknown token mint", "bad_mint");
    deps.solUsd = Number(job.sol_usd);
    const quote = await sizedQuote(deps, job.pay_mint, price, supply.value.decimals);
    const si = await jup(deps, "/swap/v1/swap-instructions", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ quoteResponse: quote, userPublicKey: payer, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true,
        prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: 200_000, priorityLevel: "high" } } }),
    });
    for (const ix of si.computeBudgetInstructions ?? []) ixs.push(ixFromJup(web3, ix));
    for (const ix of si.setupInstructions ?? []) ixs.push(ixFromJup(web3, ix));
    ixs.push(ixFromJup(web3, si.swapInstruction));
    if (si.cleanupInstruction) ixs.push(ixFromJup(web3, si.cleanupInstruction));
    alts = (await Promise.all((si.addressLookupTableAddresses ?? []).map((a) => conn.getAddressLookupTable(new web3.PublicKey(a)).then((r) => r.value))))
      .filter(Boolean);
    swap = { in_amount: quote.inAmount, min_out_lamports: quote.otherAmountThreshold, out_lamports: quote.outAmount, price_impact_pct: quote.priceImpactPct ?? null };
  }
  ixs.push(web3.SystemProgram.transfer({ fromPubkey: user, toPubkey: fee, lamports: price }));
  ixs.push(new web3.TransactionInstruction({ programId: new web3.PublicKey(MEMO_PROGRAM), keys: [], data: Buffer.from(memoText(job.id)) }));
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const msg = new web3.TransactionMessage({ payerKey: user, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message(alts);
  const tx = new web3.VersionedTransaction(msg);
  const bytes = tx.serialize();
  if (bytes.length > 1232) throw new HttpError(502, "the payment transaction is too large; pay in SOL", "too_large");
  return { tx_base64: Buffer.from(bytes).toString("base64"), last_valid_block_height: lastValidBlockHeight, price_lamports: Number(price), fee_wallet: c.feeWallet, memo: memoText(job.id), swap };
}

export async function payCore({ body }, q, deps) {
  const id = String(body.job_id ?? "");
  if (!/^pqv_[0-9a-f]{24}$/.test(id)) throw new HttpError(400, "bad job id", "bad_param");
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(String(body.payer ?? ""))) throw new HttpError(400, "payer must be a Solana address", "bad_param");
  const [job] = await q(`select * from jobs where id = $1`, [id]);
  if (!job) throw new HttpError(404, "unknown job", "not_found");
  if (job.status !== "awaiting_payment" || job.pay_signature) throw new HttpError(409, `job is ${job.status}${job.pay_signature ? " (payment recorded)" : ""}`, "bad_state");
  if (Date.parse(job.quote_expires_at) < deps.now()) throw new HttpError(410, "the quote expired; open the withdrawal again for a fresh one", "quote_expired");
  const web3 = deps.web3 ?? (await import("@solana/web3.js"));
  const conn = deps.conn ?? new web3.Connection(deps.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com", "confirmed");
  const out = await buildPayment({ job, payer: body.payer, deps, conn, web3 });
  return { status: 200, body: out };
}
