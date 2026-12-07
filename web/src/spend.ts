// Withdrawing from a vault, browser side.
//
//   1. exportBundle(): the exact spend (destination, amount, fee, all FINAL: a PQB spend cannot be
//      fee-bumped) and the public work packets for its three puzzle stages. Packets hold curve
//      points, never scalars; no preimage, menu scalar, seed or co-signing key is in them.
//   2. PQVAULT's worker grinds them on rented GPUs and publishes each stage's solution (five
//      small integers and a digest).
//   3. finishSpend(): THIS browser rebuilds every packet from its own lock, re-derives each
//      solution (one key recovery and one hash), and only then signs: HORS openings + the ECDSA
//      co-signature. A wrong or lying solution is refused here, before any secret is touched.
import {
  PIN_NONCE_SPACE, assemble, fromHex, hex, packetsForLock, pinFields, stagesFromLock, toScript,
  witnessPlan, type Lock, type Packet, type SolvedStage,
} from '@pqb/core';
import type { Network, OpenVault } from './vault.js';

export { PIN_NONCE_SPACE };

// ------------------------------------------------------------------------- tx bytes
const u32 = (n: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n >>> 0, true); return b; };
const u64 = (n: bigint) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, n, true); return b; };
function varint(n: number): Uint8Array {
  if (n < 0xfd) return Uint8Array.of(n);
  if (n <= 0xffff) return Uint8Array.of(0xfd, n & 0xff, n >> 8);
  return Uint8Array.of(0xfe, ...u32(n));
}
function cat(...a: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(a.reduce((s, x) => s + x.length, 0));
  let o = 0; for (const x of a) { out.set(x, o); o += x.length; }
  return out;
}

export interface Funding { txid: string; vout: number; value: number }

/** The transaction the grind is bound to, at pinning nonce 0: version 2, the vault outpoint, one
 *  output (pqb's `_grind_tx_hex`). Every packet hashes this; change it and the work is void. */
export function templateHex(funding: Funding, outScript: Uint8Array, feeSats: number): string {
  if (!/^[0-9a-f]{64}$/.test(funding.txid)) throw new Error('bad funding txid');
  const value = funding.value - feeSats;
  if (!(feeSats > 0) || value <= 0) throw new Error(`fee ${feeSats} vs vault ${funding.value}`);
  if (value < 546) throw new Error('what is left after the fee would be dust');
  const [lt, seq] = pinFields(0n);
  return hex(cat(u32(2), varint(1), fromHex(funding.txid).reverse(), u32(funding.vout), varint(0), u32(seq),
    varint(1), u64(BigInt(value)), varint(outScript.length), outScript, u32(lt)));
}

// ------------------------------------------------------------------------- size bound
/** Push length (bytes on the wire) of each item of a push-only script. */
function pushLengths(s: Uint8Array): number[] {
  const out: number[] = [];
  let pc = 0;
  while (pc < s.length) {
    const start = pc; const op = s[pc++];
    let len = -1;
    if (op < 0x4c) len = op;
    else if (op === 0x4c) len = s[pc++];
    else if (op === 0x4d) { len = s[pc] | (s[pc + 1] << 8); pc += 2; }
    else if (op === 0x4e) { len = new DataView(s.buffer, s.byteOffset + pc, 4).getUint32(0, true); pc += 4; }
    if (len > 0) pc += len;
    out.push(pc - start);
  }
  return out;
}
const isIndexSlot = (s: string) => (s.startsWith('i') && s.includes('_')) || s === 'menu_idx' || s.startsWith('midx');

/** An upper bound on the vsize of ANY spend of `lock` paying `outScript` (pqb's
 *  `Spend.vsize_bound` without its menu-index tightening, so it can only be larger): a stand-in
 *  spend, plus each variable slot's worst push. The fee is fixed before the grind, so it must
 *  cover the largest witness the grind can produce. */
export function vsizeBound(lock: Lock, outScript: Uint8Array): number {
  const res = lock.detail;
  const probe = assemble(lock, { txid: '11'.repeat(32), vout: 0, amount: 100_000 }, [[90_000, outScript]], { pinNonce: 0n });
  const lens = pushLengths(probe.scriptSig);
  if (lens.length !== res.slots.length) throw new Error('scriptSig does not match the slot layout');
  const worst: Record<string, number> = {};
  for (const st of stagesFromLock(lock)) worst[st.index === 0 ? 'knpin' : `kn${st.index - 1}`] = st.only33 ? 33 : 65;
  worst.cosig_sig = 72;
  worst.menu_sig = Math.max(...res.menu!.sigs.map((x) => x.length));
  res.rmenu.forEach((m, r) => { if (m) worst[`msig${r}`] = Math.max(...m.sigs.map((x) => x.length)); });
  for (const s of res.slots) if (isIndexSlot(s)) worst[s] = 2;      // scriptnum(999): OP_PICK/ROLL depth < 1000
  let extra = 0;
  res.slots.forEach((s, i) => { if (s in worst) extra += Math.max(0, 1 + worst[s] - lens[i]); });
  const ss = probe.scriptSig.length;
  const cs = (n: number) => (n < 0xfd ? 1 : n <= 0xffff ? 3 : 5);
  return probe.raw.length + extra + (cs(ss + extra) - cs(ss));
}

// ------------------------------------------------------------------------- the bundle
export interface SpendBundle {
  pqvault_bundle: 1;
  network: Network;
  script_sha256: string;
  funding: Funding;
  destination: string;
  dest_script: string;
  amount_sats: number;
  fee_sats: number;
  fee_rate: number;
  vsize_bound: number;
  template_hex: string;
  /** stage 0 searchable now; stages 1..R as skeletons (pin 0, nothing used): the worker re-pins
   *  them to the solved nonce and prior selections. Every field is public. */
  packets: Packet[];
}

export function exportBundle(v: OpenVault, funding: Funding, destination: string, feeRate: number): SpendBundle {
  const outScript = toScript(destination, v.network);
  const bound = vsizeBound(v.lock, outScript);
  const fee = Math.ceil(bound * feeRate);
  const tpl = templateHex(funding, outScript, fee);
  const R = v.lock.detail.tl.length;
  const packets = packetsForLock(v.lock, tpl, { pinNonce: 0n, priorSelections: Array.from({ length: R }, () => []) });
  if (packets.length !== R + 1) throw new Error('could not export every stage');
  for (const p of packets) assertNoSecret(v, p);
  return {
    pqvault_bundle: 1, network: v.network, script_sha256: v.lock.sha256, funding, destination,
    dest_script: hex(outScript), amount_sats: funding.value - fee, fee_sats: fee, fee_rate: feeRate,
    vsize_bound: bound, template_hex: tpl, packets: JSON.parse(JSON.stringify(packets)),
  };
}

/** Belt and braces: no seed-derived secret byte string may appear in anything that leaves. */
export function assertNoSecret(v: OpenVault, p: unknown): void {
  const text = JSON.stringify(p).toLowerCase();
  const d = v.lock.detail;
  const secrets: Uint8Array[] = [v.seed, ...d.wit.flat(), ...(d.ladU.flat(2) as Uint8Array[])];
  if (d.menu) secrets.push(...d.menu.sigs.filter((x) => x.length >= 16));
  for (const m of d.rmenu) if (m) secrets.push(...m.sigs.filter((x) => x.length >= 16));
  for (const s of secrets) if (s.length >= 16 && text.includes(hex(s))) throw new Error('a secret would leave this device: refusing');
  const scal = [d.cosig.d, ...(d.menu?.s ?? []), ...d.rmenu.flatMap((m) => m?.s ?? [])];
  for (const k of scal) if (text.includes(k.toString()) || text.includes(k.toString(16).padStart(64, '0'))) throw new Error('a secret scalar would leave this device: refusing');
}

// ------------------------------------------------------------------------- finishing
/** A stage solution as the worker publishes it (pqb's result file `solution`). */
export interface StageSolution { stage: number; nonce: string | number; variant: number; menu_index: number; encoding: number; ladder: number; digest: string }

export interface FinishedSpend { hex: string; txid: string; vsize: number; fee: number; amount: number; destination: string; pinNonce: string; selection: number[][] }

/** Rebuild every packet from OUR lock and template, re-derive each solution, then sign. */
export function finishSpend(v: OpenVault, bundle: SpendBundle, solutions: StageSolution[],
  o: { requireFull?: boolean } = {}): FinishedSpend {
  // requireFull: false is for rehearsal (elided-puzzle) locks in tests only, NEVER a real spend
  const opt = { requireFull: o.requireFull !== false };
  if (bundle.script_sha256 !== v.lock.sha256) throw new Error('this withdrawal is for another vault');
  const outScript = toScript(bundle.destination, v.network);
  if (hex(outScript) !== bundle.dest_script) throw new Error('destination mismatch');
  const fee = Math.ceil(vsizeBound(v.lock, outScript) * bundle.fee_rate);
  if (fee !== bundle.fee_sats || templateHex(bundle.funding, outScript, fee) !== bundle.template_hex)
    throw new Error('the bundle is not the spend this vault would make');
  const R = v.lock.detail.tl.length;
  const byStage = new Map(solutions.map((s) => [s.stage, s]));
  const packets = new Map<number, Packet>();
  const solved = new Map<number, SolvedStage>();
  let pin: bigint | null = null;
  const prior: number[][] = [];
  for (let stage = 0; stage <= R; stage++) {
    const s = byStage.get(stage);
    if (!s) throw new Error(`stage ${stage} is not solved yet`);
    const all = packetsForLock(v.lock, bundle.template_hex, stage === 0 ? {} : { pinNonce: pin, priorSelections: prior });
    const p = all.find((x) => x.stage === stage);
    if (!p) throw new Error(`cannot rebuild stage ${stage}`);
    packets.set(stage, p);
    const sol: SolvedStage = { stage, nonce: BigInt(s.nonce), variant: s.variant, menuIndex: s.menu_index,
      encoding: s.encoding, ladder: s.ladder, digest: fromHex(s.digest) };
    solved.set(stage, sol);
    const plan = witnessPlan(v.lock, packets, solved, opt);         // throws on anything that does not reproduce and solve
    pin = plan.pinNonce;
    if (stage > 0) prior.push(plan.selection[stage - 1]);
  }
  const plan = witnessPlan(v.lock, packets, solved, opt);
  if (!plan.complete || plan.pinNonce === null) throw new Error('the grind is not complete');
  const a = assemble(v.lock, { txid: bundle.funding.txid, vout: bundle.funding.vout, amount: bundle.funding.value },
    [[bundle.amount_sats, outScript]], {
      pinNonce: plan.pinNonce, selection: plan.selection, menuPick: plan.menuPick as any, hashPick: plan.hashPick,
      puzzleKeys: plan.puzzleKeys,
    });
  if (a.simError) throw new Error(`the assembled spend fails the script simulator: ${a.simError}`);
  a.selection.forEach((row, r) => {
    if (a.nfound[r + 1] !== row.length) throw new Error(`round ${r}: FindAndDelete removed ${a.nfound[r + 1]}, expected ${row.length}`);
  });
  if (a.raw.length > bundle.vsize_bound) throw new Error(`spend is ${a.raw.length} B, over its ${bundle.vsize_bound} B bound`);
  return { hex: a.hex, txid: a.txid, vsize: a.raw.length, fee, amount: bundle.amount_sats, destination: bundle.destination,
    pinNonce: plan.pinNonce.toString(), selection: plan.selection };
}
