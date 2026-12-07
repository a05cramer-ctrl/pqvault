// Paying for a withdrawal from Phantom: one signature. PQVAULT's API builds the transaction
// (for a token: Jupiter's swap to SOL, then the SOL transfer to the fee wallet, both in the SAME
// transaction, so either all of it lands or none of it); Phantom signs and sends it; the worker
// checks it on chain before any GPU is rented.
import { VersionedTransaction } from '@solana/web3.js';
import { PqvApi } from './api.js';

export { PqvApi };

function phantom(): any {
  const g = globalThis as any;
  const p = g.phantom?.solana ?? g.solana;
  if (!p?.isPhantom) throw new Error('Phantom is not installed');
  return p;
}

export function decodeTx(b64: string): VersionedTransaction {
  return VersionedTransaction.deserialize(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
}

export async function payWithPhantom(api: PqvApi, jobId: string): Promise<string> {
  const p = phantom();
  const { publicKey } = await p.connect();
  const built = await api.buildPayment(jobId, publicKey.toString());
  const tx = decodeTx(built.tx_base64);
  const { signature } = await p.signAndSendTransaction(tx);
  await api.reportPayment(jobId, signature);
  return signature;
}
