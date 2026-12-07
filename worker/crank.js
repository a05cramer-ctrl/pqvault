// Buy + burn: the fee wallet's SOL above FEE_RESERVE_SOL (times BURN_PCT) buys $PQV on the pump.fun
// bonding curve, or on PumpSwap after graduation, and every token bought is burned. Off until
// PQV_MINT and FEE_WALLET_SECRET are set.   node crank.js [--dry]
import { createRequire } from "node:module";
import { ComputeBudgetProgram, Keypair, PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { NATIVE_MINT, TOKEN_2022_PROGRAM_ID, createBurnInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import bs58 from "bs58";

const require = createRequire(import.meta.url);

export function keypairFromSecret(s) {
  if (!s) return null;
  const t = s.trim();
  return Keypair.fromSecretKey(t.startsWith("[") ? Uint8Array.from(JSON.parse(t)) : bs58.decode(t));
}

/** How many lamports this pass may spend: (balance - reserve) * BURN_PCT, if over BURN_MIN. */
export function burnBudget(balance, cfg) {
  const free = balance - cfg.feeReserveLamports;
  if (free <= 0) return 0;
  const spend = Math.floor((free * cfg.burnPct) / 100);
  return spend >= cfg.burnMinLamports ? spend : 0;
}

async function send(conn, payer, ixs, { dry }) {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message());
  tx.sign([payer]);
  if (dry) {
    const r = await conn.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true });
    return { simulated: true, err: r.value.err, logs: (r.value.logs || []).slice(-6) };
  }
  const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false });
  await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  return { signature: sig };
}

export async function buyAndBurn({ conn, cfg, q = null, dry = false, sdk = null }) {
  if (!cfg.pqvMint) return { skipped: "PQV_MINT not set yet" };
  const wallet = keypairFromSecret(cfg.feeSecret);
  if (!wallet) return { skipped: "FEE_WALLET_SECRET not set" };
  const pump = sdk?.pump ?? require("@pump-fun/pump-sdk");
  const swap = sdk?.swap ?? require("@pump-fun/pump-sdk/swap");
  const BN = require("bn.js");
  const mint = new PublicKey(cfg.pqvMint);
  const mintInfo = await conn.getAccountInfo(mint);
  if (!mintInfo) throw new Error(`PQV_MINT ${cfg.pqvMint} not found`);
  const tokenProgram = mintInfo.owner;
  const balance = await conn.getBalance(wallet.publicKey);
  const spend = burnBudget(balance, cfg);
  if (!spend) return { skipped: `fee wallet has ${balance / 1e9} SOL; burns start above ${(cfg.feeReserveLamports + cfg.burnMinLamports) / 1e9}` };
  const solAmount = new BN(spend);
  const budget = [ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cfg.priorityMicroLamports })];
  const online = new pump.OnlinePumpSdk(conn);
  const state = await online.fetchBuyState(mint, wallet.publicKey, tokenProgram);
  let ixs, route;
  if (state.bondingCurve && !state.bondingCurve.complete) {
    const [global, feeConfig] = await Promise.all([online.fetchGlobal(), online.fetchFeeConfig()]);
    const amount = pump.getBuyTokenAmountFromSolAmount({ global, feeConfig, mintSupply: state.bondingCurve.tokenTotalSupply, bondingCurve: state.bondingCurve, amount: solAmount, quoteMint: NATIVE_MINT });
    ixs = await pump.PUMP_SDK.buyInstructions({ ...state, global, mint, user: wallet.publicKey, amount, solAmount, slippage: cfg.burnSlippagePct, tokenProgram });
    route = "bonding-curve";
  } else {
    const amm = new swap.OnlinePumpAmmSdk(conn);
    const st = await amm.swapSolanaState(pump.canonicalPumpPoolPda(mint), wallet.publicKey);
    ixs = await swap.PUMP_AMM_SDK.buyQuoteInput(st, solAmount, cfg.burnSlippagePct);
    route = "pumpswap";
  }
  const buy = await send(conn, wallet, [...budget, ...ixs], { dry });
  if (dry) return { bought: "simulated", route, spendLamports: spend, ...buy };
  const ata = getAssociatedTokenAddressSync(mint, wallet.publicKey, false, tokenProgram);
  const tokens = (await conn.getTokenAccountBalance(ata)).value.amount;
  const burn = await send(conn, wallet, [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cfg.priorityMicroLamports }),
    createBurnInstruction(ata, mint, wallet.publicKey, BigInt(tokens), [], tokenProgram)], { dry: false });
  const rec = { spendLamports: spend, route, buySignature: buy.signature, burnedRaw: tokens, burnSignature: burn.signature,
    tokenProgram: tokenProgram.equals(TOKEN_2022_PROGRAM_ID) ? "token-2022" : "spl-token" };
  if (q) {
    await q(`insert into burns (spend_lamports, tokens_raw, buy_signature, burn_signature, route) values ($1, $2, $3, $4, $5)`, [spend, tokens, buy.signature, burn.signature, route]);
    await q(`insert into kv (key, value) values ('pqv_burned', jsonb_build_object('raw', $1::text)) on conflict (key) do update
      set value = jsonb_build_object('raw', ((coalesce(kv.value->>'raw','0'))::numeric + $1::numeric)::text), updated_at = now()`, [tokens]);
  }
  return rec;
}

import { fileURLToPath } from "node:url";
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { loadEnv, workerConfig } = await import("./env.js");
  loadEnv();
  const cfg = workerConfig();
  const { Connection } = await import("@solana/web3.js");
  const { makeQuery } = await import("./db.js");
  const q = cfg.databaseUrl ? await makeQuery(cfg.databaseUrl) : null;
  const r = await buyAndBurn({ conn: new Connection(cfg.rpcUrl, "confirmed"), cfg, q, dry: process.argv.includes("--dry") });
  console.log(JSON.stringify(r, null, 2));
}
