// Bitcoin side of the worker: mempool.space reads and MARA Slipstream (via @pqb/core's client).
import { Slipstream, slipstreamState } from "@pqb/core";

export class Esplora {
  constructor(base, fetchFn = (...a) => fetch(...a)) { this.base = base; this.fetch = fetchFn; }
  async get(path, text = false) {
    const r = await this.fetch(this.base + path);
    if (r.status === 404 || r.status === 400) return null;
    if (!r.ok) throw new Error(`mempool.space ${path}: HTTP ${r.status}`);
    return text ? (await r.text()).trim() : r.json();
  }
  utxos(scripthash) { return this.get(`/scripthash/${scripthash}/utxo`).then((x) => x ?? []); }
  txs(scripthash) { return this.get(`/scripthash/${scripthash}/txs`).then((x) => x ?? []); }
  tx(txid) { return this.get(`/tx/${txid}`); }
  outspend(txid, vout) { return this.get(`/tx/${txid}/outspend/${vout}`); }
}

export function chains(cfg, fetchFn) {
  return { main: new Esplora(cfg.mempool.main, fetchFn), testnet4: new Esplora(cfg.mempool.testnet4, fetchFn) };
}

export function slipstreams(fetchFn) {
  return { main: new Slipstream("main", fetchFn), testnet4: new Slipstream("testnet4", fetchFn) };
}

export { slipstreamState };

export const PQB_SCRIPT_BYTES = 4696;
