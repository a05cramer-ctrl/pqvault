// Confirms on chain what browsers report: a registered vault's funding, its amount, and its spend.
// Only outputs whose script is a 4,696-byte PQB script (sha256 = the registered hash) count, so the
// board's "BTC locked" is what the chain says, never what a browser said.
import { PQB_SCRIPT_BYTES } from "./btc.js";

const iso = (sec) => (sec ? new Date(sec * 1000).toISOString() : null);

/** Where one vault stands, from mempool.space alone. */
export async function vaultChainState(chain, scripthash) {
  const utxos = await chain.utxos(scripthash);
  if (utxos.length) {
    const u = [...utxos].sort((a, b) => (a.status.block_height ?? 1e9) - (b.status.block_height ?? 1e9))[0];
    const tx = await chain.tx(u.txid);
    const out = tx?.vout?.[u.vout];
    const pqb = !!out && out.scriptpubkey.length === PQB_SCRIPT_BYTES * 2;
    const state = utxos.length > 1 ? "funded_twice" : u.status.confirmed ? "funded" : "funding_seen";
    return { state, pqb, funding: { txid: u.txid, vout: u.vout, sats: u.value, height: u.status.block_height ?? null, time: iso(u.status.block_time) }, outputs: utxos.length };
  }
  const txs = await chain.txs(scripthash);
  if (!txs.length) return { state: "empty", outputs: 0 };
  // funded once and spent: find the funding output and who spent it
  for (const tx of txs) {
    const i = tx.vout.findIndex((o) => o.scriptpubkey_type !== "op_return" && o.scriptpubkey.length === PQB_SCRIPT_BYTES * 2);
    if (i < 0) continue;
    const sp = await chain.outspend(tx.txid, i);
    return { state: sp?.spent ? "spent" : "funding_seen", pqb: true, outputs: 0,
      funding: { txid: tx.txid, vout: i, sats: tx.vout[i].value, height: tx.status?.block_height ?? null, time: iso(tx.status?.block_time) },
      spent: sp?.spent ? { txid: sp.txid, height: sp.status?.block_height ?? null } : null };
  }
  return { state: "empty", outputs: 0 };
}

/** One pass over the vaults that need looking at. Returns what changed. */
export async function checkVaults({ q, chains, cfg, now = Date.now(), limit = 40 }) {
  const rows = await q(`select * from vaults where
      (status = 'funding_seen')
      or (status = 'created' and funding_reported_txid is not null)
      or (status = 'created' and created_at > now() - interval '2 days' and (checked_at is null or checked_at < now() - interval '15 minutes'))
      or (status in ('funded','funded_twice') and (checked_at is null or checked_at < now() - ($1 || ' minutes')::interval))
    order by checked_at nulls first limit $2`, [String(cfg.vaultCheckMin), limit]);
  const changed = [];
  for (const v of rows) {
    let st;
    try { st = await vaultChainState(chains[v.network], v.script_sha256); } catch (e) { changed.push({ id: Number(v.id), error: e.message }); continue; }
    if (st.state === "empty" || st.pqb === false) {
      await q(`update vaults set checked_at = now() where id = $1`, [v.id]);
      continue;
    }
    const f = st.funding;
    await q(`update vaults set status = $2, funding_txid = $3, funding_vout = $4, sats = $5, funded_height = $6,
        funded_at = coalesce(funded_at, $7::timestamptz), spent_txid = $8, spent_at = case when $8::text is not null then coalesce(spent_at, now()) else spent_at end,
        checked_at = now() where id = $1`,
      [v.id, st.state, f.txid, f.vout, f.sats, f.height, f.time ?? (st.state === "funded" ? new Date(now).toISOString() : null), st.spent?.txid ?? null]);
    if (st.state !== v.status) changed.push({ id: Number(v.id), from: v.status, to: st.state, txid: f.txid });
  }
  return changed;
}
