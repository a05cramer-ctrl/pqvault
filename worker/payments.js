// A withdrawal's Solana payment, checked on chain before any GPU is rented: the transaction
// succeeded, the fee wallet gained at least the quoted lamports in it, and its memo names the job.
export const MEMO_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const memoText = (jobId) => `pqvault:${jobId}`;

export async function verifyPayment(conn, job, feeWallet) {
  const tx = await conn.getTransaction(job.pay_signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
  if (!tx) return { state: "pending" };
  if (tx.meta?.err) return { state: "failed", reason: `the payment transaction failed: ${JSON.stringify(tx.meta.err)}` };
  const msg = tx.transaction.message;
  const keys = [
    ...(msg.staticAccountKeys ?? msg.accountKeys).map((k) => k.toBase58()),
    ...(tx.meta?.loadedAddresses?.writable ?? []).map((k) => (typeof k === "string" ? k : k.toBase58())),
    ...(tx.meta?.loadedAddresses?.readonly ?? []).map((k) => (typeof k === "string" ? k : k.toBase58())),
  ];
  const i = keys.indexOf(feeWallet);
  if (i < 0) return { state: "failed", reason: "the transaction does not touch the fee wallet" };
  const gained = BigInt(tx.meta.postBalances[i]) - BigInt(tx.meta.preBalances[i]);
  const memo = memoText(job.id);
  const memoOk = (tx.meta.logMessages ?? []).some((l) => l.includes(memo));
  if (!memoOk) return { state: "failed", reason: "the transaction's memo does not name this job" };
  if (gained < BigInt(job.price_lamports)) return { state: "failed", reason: `paid ${gained} lamports, the quote was ${job.price_lamports}` };
  return { state: "ok", lamports: Number(gained), payer: keys[0], slot: tx.slot, blockTime: tx.blockTime ?? null };
}
