// PQVAULT's own API (Vercel functions). Only public data crosses it: script hashes, txids,
// work packets (curve points), solutions, and the finished spend. See api/CONTRACT.md.
import type { SpendBundle } from './spend.js';
import type { VaultPublic } from './vault.js';

type Fetch = typeof fetch;

export class PqvApi {
  constructor(readonly base = '', private readonly fetchFn: Fetch = (...a) => fetch(...a)) {}

  private async call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<any> {
    const r = await this.fetchFn(this.base + path, {
      method, headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
    if (!r.ok) throw Object.assign(new Error(j.error ?? `HTTP ${r.status}`), { status: r.status, code: j.code });
    return j;
  }

  stats() { return this.call('GET', '/api/stats'); }
  vaults(limit = 50) { return this.call('GET', `/api/vaults?limit=${limit}`); }
  quote(network: string, mint = 'SOL') { return this.call('GET', `/api/quote?network=${network}&mint=${encodeURIComponent(mint)}`); }
  job(id: string) { return this.call('GET', `/api/job/${encodeURIComponent(id)}`); }

  /** Count a vault made here on the board. Public facts only. */
  registerVault(v: VaultPublic) { return this.call('POST', '/api/vaults', { op: 'register', ...v }); }
  /** The funding (sweep or PSBT) txid this browser handed to Slipstream. The worker checks the chain. */
  reportFunding(network: string, script_sha256: string, txid: string) {
    return this.call('POST', '/api/vaults', { op: 'funding', network, script_sha256, txid });
  }
  /** Open a withdrawal: the bundle (public packets) and how the user will pay. */
  createJob(bundle: SpendBundle, mint = 'SOL') { return this.call('POST', '/api/jobs', { bundle, mint }); }
  /** An unsigned Solana transaction paying the job's quote from `payer` (swap included for tokens). */
  buildPayment(jobId: string, payer: string) { return this.call('POST', '/api/pay', { job_id: jobId, payer }); }
  reportPayment(jobId: string, signature: string) { return this.call('POST', `/api/job/${encodeURIComponent(jobId)}`, { op: 'pay', signature }); }
  /** The finished, signed spend. The worker checks it with Bitcoin Core's VerifyScript, then Slipstream. */
  submitSpend(jobId: string, txHex: string) { return this.call('POST', `/api/job/${encodeURIComponent(jobId)}`, { op: 'sign', tx_hex: txHex }); }
}

/** Broadcast-once, on this device: the first finished spend of a vault is remembered, and any
 *  different one refused. (A second witness is fatal for the post-quantum half.) */
export interface KV { getItem(k: string): string | null; setItem(k: string, v: string): void }

export function armSpend(store: KV, scriptSha256: string, txHex: string): void {
  const key = `pqvault:spend:${scriptSha256}`;
  const prev = store.getItem(key);
  if (prev && prev !== txHex) throw new Error('this vault already produced a different withdrawal; only the first may ever be sent');
  store.setItem(key, txHex);
}
export const armedSpend = (store: KV, scriptSha256: string) => store.getItem(`pqvault:spend:${scriptSha256}`);
