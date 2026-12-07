// Getting bitcoin into a vault. Both routes end in ONE transaction that pays the vault's bare
// 4,696-byte script exactly once. Ordinary nodes refuse such a transaction (`scriptpubkey`,
// nonstandard), so it goes to a miner directly: MARA Slipstream, which accepts PQB transactions.
//
//   A. Deposit address (any wallet, exchange or hardware wallet): pay an ordinary bc1q address
//      derived from the vault seed; once it confirms, THIS browser signs the sweep into the vault.
//   B. Wallet PSBT (Unisat, Xverse, Leather): we build the funding transaction from the wallet's
//      UTXOs, the wallet signs it WITHOUT broadcasting, we check it and hand it to Slipstream.
import { Transaction, p2wpkh as sp2wpkh, p2sh as sp2sh, NETWORK, TEST_NETWORK } from '@scure/btc-signer';
import { MIN_VAULT_SATS, Slipstream, autoFeeRate, checkFunding, fromHex, hex, sweep, toScript } from '@pqb/core';
import { Chain, vaultState, type EsploraUtxo } from './chain.js';
import type { Network, OpenVault } from './vault.js';

export { MIN_VAULT_SATS };
/** What pqb tells people to send to a deposit address: the vault minimum plus the ~4.8 kvB sweep. */
export const SUGGESTED_DEPOSIT_SATS = 40_000;

/** The sat/vB a vault transaction should pay (pqb's `auto_fee`): mainnet takes the higher of
 *  Slipstream's floor and the next-block rate, x1.5, at least 2; testnet4 the bare live rate. */
export function vaultFeeRate(network: Network, slipstreamFloor: number | null, nextBlock: number | null): number {
  if (network !== 'main') return Math.max(1, slipstreamFloor ?? 0, nextBlock ?? 0);
  return autoFeeRate(slipstreamFloor, nextBlock);
}

export async function liveFeeRate(network: Network, chain: Chain, slip = new Slipstream(network)): Promise<{ rate: number; floor: number | null; next: number | null }> {
  const [floor, next] = await Promise.all([slip.rate().catch(() => null), chain.nextBlockRate().catch(() => null)]);
  return { rate: vaultFeeRate(network, floor, next), floor, next };
}

/** A vault must never be paid twice: each payment is its own output, and spending each needs its
 *  own one-time witness. Refuse to fund one the chain already knows. */
export async function assertVaultUnused(chain: Chain, v: OpenVault): Promise<void> {
  const st = await vaultState(chain, v.lock.esploraScripthash);
  if (st.state !== 'empty') throw new Error(`this vault was already paid (${st.state}); never pay a vault twice`);
}

// ------------------------------------------------------------------------- A. deposit address
export interface DepositStatus { confirmed: EsploraUtxo[]; pending: EsploraUtxo[]; confirmedSats: number; pendingSats: number }

export async function depositStatus(chain: Chain, v: OpenVault): Promise<DepositStatus> {
  const u = await chain.addressUtxos(v.deposit.address);
  const confirmed = u.filter((x) => x.status.confirmed);
  const pending = u.filter((x) => !x.status.confirmed);
  return { confirmed, pending, confirmedSats: confirmed.reduce((a, x) => a + x.value, 0), pendingSats: pending.reduce((a, x) => a + x.value, 0) };
}

/** The signed sweep of every CONFIRMED deposit output into the vault, at `feeRate` sat/vB. */
export function buildSweep(v: OpenVault, confirmed: EsploraUtxo[], feeRate: number) {
  if (!confirmed.length) throw new Error('nothing confirmed at the deposit address yet');
  if (confirmed.some((u) => !u.status.confirmed)) throw new Error('only confirmed deposits are swept');
  const s = sweep(v.seed, confirmed.map((u) => ({ txid: u.txid, vout: u.vout, value: u.value })), v.lock.script,
    (vsize) => Math.ceil(vsize * feeRate));
  const amount = confirmed.reduce((a, u) => a + u.value, 0) - s.fee;
  if (amount < MIN_VAULT_SATS) throw new Error(`after the ${s.fee} sat fee the vault would hold ${amount} sats; it needs at least ${MIN_VAULT_SATS}. Send more to the deposit address.`);
  return { ...s, amount, vout: 0 };
}

/** Send deposit-address payments back to an ordinary address (a payment that arrived after the
 *  vault was already funded must NOT go into the vault: a second output under the same script
 *  would need a second witness). An ordinary transaction: any node relays it. */
export function buildRefund(v: OpenVault, confirmed: EsploraUtxo[], toAddress: string, feeRate: number) {
  if (!confirmed.length || confirmed.some((u) => !u.status.confirmed)) throw new Error('only confirmed deposits can be refunded');
  const s = sweep(v.seed, confirmed.map((u) => ({ txid: u.txid, vout: u.vout, value: u.value })), toScript(toAddress, v.network),
    (vsize) => Math.ceil(vsize * feeRate));
  const amount = confirmed.reduce((a, u) => a + u.value, 0) - s.fee;
  if (amount < 330) throw new Error('what is left after the fee would be dust');
  return { ...s, amount };
}

export async function refundDeposit(chain: Chain, v: OpenVault, toAddress: string) {
  const st = await depositStatus(chain, v);
  const next = (await chain.nextBlockRate().catch(() => null)) ?? 2;
  const r = buildRefund(v, st.confirmed, toAddress, Math.max(1, next));
  const txid = await chain.broadcast(r.hex);
  return { ...r, broadcastTxid: txid };
}

export interface Submitted { txid: string; accepted: boolean; message: string; hex: string }

/** Check, then hand a vault-paying transaction to Slipstream. */
export async function submitFunding(network: Network, txHex: string, txid: string, slip = new Slipstream(network)): Promise<Submitted> {
  const r = await slip.submit(txHex);
  return { txid, accepted: r.accepted, message: r.message, hex: txHex };
}

export async function sweepDeposit(chain: Chain, v: OpenVault, slip = new Slipstream(v.network)) {
  await assertVaultUnused(chain, v);
  const st = await depositStatus(chain, v);
  const { rate } = await liveFeeRate(v.network, chain, slip);
  const s = buildSweep(v, st.confirmed, rate);
  const sub = await submitFunding(v.network, s.hex, s.txid, slip);
  return { ...s, feeRate: rate, submitted: sub };
}

// ------------------------------------------------------------------------- B. wallet PSBT
export type PayerType = 'p2wpkh' | 'p2sh-p2wpkh' | 'p2tr';
export interface Payer { address: string; publicKey: string; type?: PayerType }

/** vbytes an input of each kind adds (signed). */
const IN_VB: Record<PayerType, number> = { 'p2wpkh': 68, 'p2sh-p2wpkh': 91, 'p2tr': 58 };

export function payerType(address: string, network: Network): PayerType {
  const spk = toScript(address, network);
  if (spk.length === 22 && spk[0] === 0x00 && spk[1] === 0x14) return 'p2wpkh';
  if (spk.length === 34 && spk[0] === 0x51 && spk[1] === 0x20) return 'p2tr';
  if (spk.length === 23 && spk[0] === 0xa9) return 'p2sh-p2wpkh';
  throw new Error('fund from a native segwit (bc1q), taproot (bc1p) or nested segwit (3...) address');
}

export function fundingVsize(nIn: number, type: PayerType, vaultScriptLen: number, change: boolean, changeScriptLen = 34): number {
  const vaultOut = 8 + 3 + vaultScriptLen;
  const changeOut = change ? 8 + 1 + changeScriptLen : 0;
  return Math.ceil(10.5 + nIn * IN_VB[type] + vaultOut + changeOut + 1);
}

export interface FundingPsbt { psbtBase64: string; psbtHex: string; inputs: number[]; fee: number; vsize: number; amount: number; change: number }

/** A funding PSBT spending `utxos` of `payer`: one output pays the vault `amount`, change goes
 *  back to the payer. Largest UTXOs first. The wallet must sign it WITHOUT broadcasting. */
export function buildFundingPsbt(o: {
  network: Network; vaultScript: Uint8Array; amount: number; payer: Payer; utxos: EsploraUtxo[]; feeRate: number;
}): FundingPsbt {
  const { network, vaultScript, amount, payer, feeRate } = o;
  if (amount < MIN_VAULT_SATS) throw new Error(`a vault holds at least ${MIN_VAULT_SATS} sats`);
  const type = payer.type ?? payerType(payer.address, network);
  const payerSpk = toScript(payer.address, network);
  const pub = fromHex(payer.publicKey);
  const net = network === 'main' ? NETWORK : TEST_NETWORK;
  const utxos = [...o.utxos].filter((u) => u.status.confirmed).sort((a, b) => b.value - a.value);
  const chosen: EsploraUtxo[] = [];
  let total = 0;
  let fee = 0;
  for (const u of utxos) {
    chosen.push(u); total += u.value;
    fee = Math.ceil(fundingVsize(chosen.length, type, vaultScript.length, true, payerSpk.length) * feeRate);
    if (total >= amount + fee) break;
  }
  if (total < amount + fee) throw new Error(`the wallet has ${total} confirmed sats; funding needs ${amount + fee} (${fee} of it fee)`);
  let change = total - amount - fee;
  const dust = 330;
  if (change < dust) {                                     // too small to keep: it goes to the fee
    fee = total - amount; change = 0;
  }
  const tx = new Transaction({ allowUnknownOutputs: true, allowLegacyWitnessUtxo: true, version: 2 });
  for (const u of chosen) {
    const base = { txid: u.txid, index: u.vout, witnessUtxo: { script: payerSpk, amount: BigInt(u.value) }, sequence: 0xfffffffd };
    if (type === 'p2wpkh') tx.addInput(base);
    else if (type === 'p2sh-p2wpkh') {
      const inner = sp2wpkh(pub, net);
      const outer = sp2sh(inner, net);
      if (hex(outer.script) !== hex(payerSpk)) throw new Error('the public key does not match the nested segwit address');
      tx.addInput({ ...base, redeemScript: inner.script });
    } else {
      const xonly = pub.length === 33 ? pub.slice(1) : pub;
      tx.addInput({ ...base, tapInternalKey: xonly });
    }
  }
  tx.addOutput({ script: vaultScript, amount: BigInt(amount) });
  if (change) tx.addOutput({ script: payerSpk, amount: BigInt(change) });
  const psbt = tx.toPSBT(0);
  const vsize = fundingVsize(chosen.length, type, vaultScript.length, change > 0, payerSpk.length);
  return { psbtBase64: b64(psbt), psbtHex: hex(psbt), inputs: chosen.map((_u, i) => i), fee, vsize, amount, change };
}

/** A signed PSBT from a wallet -> the final transaction, checked: pays the vault exactly once,
 *  at least `minAmount`. Finalizes inputs the wallet left unfinalized. */
export function finishFunding(signed: string, vaultScript: Uint8Array, minAmount = MIN_VAULT_SATS) {
  const b = /^[0-9a-f]+$/i.test(signed.trim()) ? b64(fromHex(signed.trim())) : signed.trim();
  try {
    return checkFunding(b, vaultScript, minAmount);
  } catch (e) {
    if (!/not finalized/.test((e as Error).message)) throw e;
    const tx = Transaction.fromPSBT(unb64(b), { allowUnknownOutputs: true, allowLegacyWitnessUtxo: true });
    tx.finalize();
    return checkFunding(b64(tx.toPSBT(0)), vaultScript, minAmount);
  }
}

// ------------------------------------------------------------------------- wallet adapters
// Each returns the signed PSBT (base64 or hex) and NEVER broadcasts: relay policy refuses a bare
// multi-kilobyte output, and only Slipstream should see it. Untested against the real extensions
// from the build machine: try on testnet4 first.
export interface WalletAccount { address: string; publicKey: string; type: PayerType }
export interface Wallet { name: string; connect(network: Network): Promise<WalletAccount>; signPsbt(p: FundingPsbt, account: WalletAccount): Promise<string> }

const w = () => globalThis as any;

export const UnisatWallet: Wallet = {
  name: 'Unisat',
  async connect(network) {
    const u = w().unisat;
    if (!u) throw new Error('Unisat is not installed');
    const [address] = await u.requestAccounts();
    const publicKey = await u.getPublicKey();
    return { address, publicKey, type: payerType(address, network) };
  },
  async signPsbt(p, account) {
    return w().unisat.signPsbt(p.psbtHex, { autoFinalized: true, toSignInputs: p.inputs.map((index) => ({ index, address: account.address })) });
  },
};

export const XverseWallet: Wallet = {
  name: 'Xverse',
  async connect(network) {
    const prov = w().XverseProviders?.BitcoinProvider ?? w().BitcoinProvider;
    if (!prov) throw new Error('Xverse is not installed');
    const r = await prov.request('getAccounts', { purposes: ['payment'], message: 'PQVAULT: fund a quantum-safe vault' });
    const acct = (r?.result ?? r)?.find?.((a: any) => a.purpose === 'payment') ?? (r?.result ?? r)?.[0];
    if (!acct) throw new Error('Xverse returned no payment account');
    return { address: acct.address, publicKey: acct.publicKey, type: payerType(acct.address, network) };
  },
  async signPsbt(p, account) {
    const prov = w().XverseProviders?.BitcoinProvider ?? w().BitcoinProvider;
    const r = await prov.request('signPsbt', { psbt: p.psbtBase64, signInputs: { [account.address]: p.inputs }, broadcast: false });
    const out = r?.result?.psbt ?? r?.psbt;
    if (!out) throw new Error(r?.error?.message ?? 'Xverse did not sign');
    return out;
  },
};

export const LeatherWallet: Wallet = {
  name: 'Leather',
  async connect(network) {
    const prov = w().LeatherProvider;
    if (!prov) throw new Error('Leather is not installed');
    const r = await prov.request('getAddresses');
    const addrs = r?.result?.addresses ?? [];
    const acct = addrs.find((a: any) => a.type === 'p2wpkh') ?? addrs.find((a: any) => a.symbol === 'BTC');
    if (!acct) throw new Error('Leather returned no bitcoin address');
    return { address: acct.address, publicKey: acct.publicKey, type: payerType(acct.address, network) };
  },
  async signPsbt(p) {
    const r = await w().LeatherProvider.request('signPsbt', { hex: p.psbtHex, broadcast: false, network: undefined });
    const out = r?.result?.hex;
    if (!out) throw new Error('Leather did not sign');
    return out;
  },
};

export const WALLETS = { unisat: UnisatWallet, xverse: XverseWallet, leather: LeatherWallet };

/** The whole wallet route: connect, build, sign (no broadcast), check, submit to Slipstream. */
export async function fundFromWallet(chain: Chain, v: OpenVault, wallet: Wallet, amount: number, slip = new Slipstream(v.network)) {
  await assertVaultUnused(chain, v);
  const account = await wallet.connect(v.network);
  const utxos = await chain.addressUtxos(account.address);
  const { rate } = await liveFeeRate(v.network, chain, slip);
  const p = buildFundingPsbt({ network: v.network, vaultScript: v.lock.script, amount, payer: account, utxos, feeRate: rate });
  const signed = await wallet.signPsbt(p, account);
  const f = finishFunding(signed, v.lock.script);
  if (f.amount !== amount) throw new Error('the wallet changed the vault amount');
  const sub = await submitFunding(v.network, f.hex, f.txid, slip);
  return { ...f, feeRate: rate, submitted: sub };
}

// ------------------------------------------------------------------------- helpers
function b64(b: Uint8Array): string { let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s); }
function unb64(s: string): Uint8Array { return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); }
