// mempool.space (Esplora API), which answers browsers (CORS). Reads only: PQB transactions
// never go through it, because ordinary nodes refuse them (Slipstream takes them instead).
import type { Network } from './vault.js';

export const MEMPOOL: Record<Network, string> = {
  main: 'https://mempool.space/api',
  testnet4: 'https://mempool.space/testnet4/api',
};
export const EXPLORER: Record<Network, string> = {
  main: 'https://mempool.space',
  testnet4: 'https://mempool.space/testnet4',
};

export interface EsploraUtxo {
  txid: string; vout: number; value: number;
  status: { confirmed: boolean; block_height?: number; block_time?: number };
}
export interface Outspend { spent: boolean; txid?: string; vin?: number; status?: { confirmed: boolean; block_height?: number } }

type Fetch = typeof fetch;

export class Chain {
  readonly base: string;
  constructor(readonly network: Network, private readonly fetchFn: Fetch = (...a) => fetch(...a), base?: string) {
    this.base = base ?? MEMPOOL[network];
  }

  private async get(path: string, text = false): Promise<any> {
    const r = await this.fetchFn(this.base + path, { headers: { Accept: text ? 'text/plain' : 'application/json' } });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`mempool.space ${path}: HTTP ${r.status}`);
    return text ? (await r.text()).trim() : r.json();
  }

  addressUtxos(address: string): Promise<EsploraUtxo[]> { return this.get(`/address/${encodeURIComponent(address)}/utxo`).then((x) => x ?? []); }
  /** sha256(scriptPubKey), NOT reversed (lock.esploraScripthash) */
  scripthashUtxos(hash: string): Promise<EsploraUtxo[]> { return this.get(`/scripthash/${hash}/utxo`).then((x) => x ?? []); }
  scripthashTxs(hash: string): Promise<any[]> { return this.get(`/scripthash/${hash}/txs`).then((x) => x ?? []); }
  tx(txid: string): Promise<any | null> { return this.get(`/tx/${txid}`); }
  txHex(txid: string): Promise<string | null> { return this.get(`/tx/${txid}/hex`, true); }
  outspend(txid: string, vout: number): Promise<Outspend | null> { return this.get(`/tx/${txid}/outspend/${vout}`); }
  /** Ordinary (relayable) transactions only, e.g. a deposit refund. Vault transactions go to Slipstream. */
  async broadcast(txHex: string): Promise<string> {
    const r = await this.fetchFn(this.base + '/tx', { method: 'POST', body: txHex });
    const t = (await r.text()).trim();
    if (!r.ok) throw new Error(`mempool.space refused the transaction: ${t.slice(0, 200)}`);
    return t;
  }
  async tipHeight(): Promise<number> { return Number(await this.get('/blocks/tip/height', true)); }
  /** next-block sat/vB, or null */
  async nextBlockRate(): Promise<number | null> {
    const base = this.base.replace(/\/api$/, '/api/v1');
    const r = await this.fetchFn(base + '/fees/recommended').catch(() => null);
    if (!r || !r.ok) return null;
    const j = await r.json().catch(() => null);
    return typeof j?.fastestFee === 'number' ? j.fastestFee : null;
  }
}

/** Where a vault stands on chain, from its script hash alone. */
export interface VaultChainState {
  state: 'empty' | 'pending' | 'funded' | 'funded_twice' | 'spent';
  funding?: { txid: string; vout: number; value: number; confirmed: boolean; height?: number };
  outputs: number;
}

export async function vaultState(chain: Chain, esploraScripthash: string): Promise<VaultChainState> {
  const utxos = await chain.scripthashUtxos(esploraScripthash);
  if (utxos.length > 1) {
    // every payment to one script is its own output, and spending each needs its own witness:
    // a second witness is fatal for the post-quantum half. Say so loudly.
    const u = utxos[0];
    return { state: 'funded_twice', outputs: utxos.length, funding: { txid: u.txid, vout: u.vout, value: u.value, confirmed: u.status.confirmed, height: u.status.block_height } };
  }
  if (utxos.length === 1) {
    const u = utxos[0];
    return { state: u.status.confirmed ? 'funded' : 'pending', outputs: 1, funding: { txid: u.txid, vout: u.vout, value: u.value, confirmed: u.status.confirmed, height: u.status.block_height } };
  }
  const txs = await chain.scripthashTxs(esploraScripthash);
  return { state: txs.length ? 'spent' : 'empty', outputs: 0 };
}
