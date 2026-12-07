// Browser module, offline: backups, vault derivation (cross-checked against Fireblocks' Python
// pqb when available), funding PSBTs signed by a stand-in wallet, the deposit sweep, the spend
// size bound, and the no-secret guard on everything that leaves the device.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { Transaction, p2wpkh, p2tr, p2sh, TEST_NETWORK } from '@scure/btc-signer';
import { secp256k1, schnorr } from '@noble/curves/secp256k1.js';
import { MIN_VAULT_SATS, checkFunding, hex, toScript } from '@pqb/core';
import { decryptBackup, encryptBackup } from '../src/backup.js';
import { backupPublic, newVault, openVault, vaultPublic } from '../src/vault.js';
import { buildFundingPsbt, buildRefund, buildSweep, finishFunding, fundingVsize, payerType, vaultFeeRate } from '../src/deposit.js';
import { assertNoSecret, exportBundle, templateHex, vsizeBound } from '../src/spend.js';
import { armSpend } from '../src/api.js';
import { backupSecret, qrSvg } from '../src/index.js';
import { FUNDING, DEST, testVault } from './fixture.js';

const ENTROPY = Uint8Array.from({ length: 32 }, (_, i) => i * 7 + 1);
const fastKdf = { N: 2 ** 10, r: 8, p: 1, dkLen: 32 };

test('backup: round trip, wrong passphrase, tampered header', async () => {
  const v = newVault('testnet4', ENTROPY);
  const f = await encryptBackup(backupSecret(v), backupPublic(v), 'correct horse battery', fastKdf);
  assert.ok(!JSON.stringify(f).includes(v.mnemonic.split(' ')[0] + ' ' + v.mnemonic.split(' ')[1]), 'mnemonic is not in the clear');
  const s = await decryptBackup(f, 'correct horse battery');
  assert.equal(s.mnemonic, v.mnemonic);
  assert.equal(openVault(s.mnemonic, 'testnet4', s.index).lock.sha256, v.lock.sha256);
  await assert.rejects(decryptBackup(f, 'wrong horse battery'), /wrong passphrase/);
  await assert.rejects(decryptBackup({ ...f, script_sha256: '00'.repeat(32) }, 'correct horse battery'), /wrong passphrase|changed/);
  await assert.rejects(encryptBackup(backupSecret(v), backupPublic(v), 'short'), /at least/);
});

test('backup: the real KDF (scrypt 2^17) works', async () => {
  const v = newVault('main', ENTROPY);
  const f = await encryptBackup(backupSecret(v), backupPublic(v), 'a long enough passphrase');
  assert.equal(f.kdf.N, 2 ** 17);
  assert.equal((await decryptBackup(f, 'a long enough passphrase')).mnemonic, v.mnemonic);
});

test('vaults: deterministic, network-bound, 4,696 bytes, public view has no secret', () => {
  const a = newVault('main', ENTROPY);
  const b = openVault(a.mnemonic, 'main');
  const t = openVault(a.mnemonic, 'testnet4');
  assert.equal(a.lock.sha256, b.lock.sha256);
  assert.notEqual(a.lock.sha256, t.lock.sha256, 'mainnet and testnet4 never share one-time secrets');
  assert.equal(a.lock.script.length, 4696);
  assert.match(a.deposit.address, /^bc1q/);
  assert.match(t.deposit.address, /^tb1q/);
  const pub = JSON.stringify(vaultPublic(a));
  assert.ok(!pub.includes(hex(a.seed)));
  assert.throws(() => openVault(a.mnemonic, 'signet' as any), /mainnet and testnet4/);
  assert.match(qrSvg(`bitcoin:${a.deposit.address}`), /^<svg/);
});

const PY = process.env.PQV_TEST_PYTHON || '/home/claude/pqv/.venv/bin/python';
test("vaults: identical to Fireblocks pqb's BIP85 derivation (pqb restore --bip85)", { skip: !existsSync(PY) && 'no python with pqb' }, () => {
  const v = newVault('main', ENTROPY);
  const py = `
import sys, hashlib
from pqb import bip85
from pqb.lock import Lock
root = bip85.Root.from_mnemonic(sys.stdin.read().strip())
ent, words, path = bip85.child(root, 0)
seed = bip85.vault_seed(ent, 'PQB', True, 'main', version='v1')
print(Lock.new('PQB', seed=seed).sha256)`;
  const out = execFileSync(PY, ['-c', py], { input: v.mnemonic, encoding: 'utf8' }).trim();
  assert.equal(out, v.lock.sha256);
});

// ------------------------------------------------------------------------- funding
function wallet(kind: 'p2wpkh' | 'p2tr' | 'p2sh-p2wpkh') {
  const priv = secp256k1.utils.randomSecretKey();
  const pub = secp256k1.getPublicKey(priv, true);
  const pay = kind === 'p2wpkh' ? p2wpkh(pub, TEST_NETWORK) : kind === 'p2tr' ? p2tr(schnorr.getPublicKey(priv), undefined, TEST_NETWORK) : p2sh(p2wpkh(pub, TEST_NETWORK), TEST_NETWORK);
  return { priv, pub, address: pay.address!, script: pay.script };
}
const utxo = (txid: string, value: number) => ({ txid, vout: 0, value, status: { confirmed: true, block_height: 1 } });

for (const kind of ['p2wpkh', 'p2tr', 'p2sh-p2wpkh'] as const) {
  test(`wallet PSBT (${kind}): pays the vault exactly once, change back, signs and finishes`, () => {
    const v = newVault('testnet4', ENTROPY);
    const w = wallet(kind);
    assert.equal(payerType(w.address, 'testnet4'), kind);
    const p = buildFundingPsbt({ network: 'testnet4', vaultScript: v.lock.script, amount: 50_000, feeRate: 3,
      payer: { address: w.address, publicKey: hex(w.pub) }, utxos: [utxo('11'.repeat(32), 30_000), utxo('22'.repeat(32), 80_000)] });
    const tx = Transaction.fromPSBT(Uint8Array.from(Buffer.from(p.psbtBase64, 'base64')), { allowUnknownOutputs: true });
    tx.sign(w.priv);                                     // the wallet's part
    const signed = Buffer.from(tx.toPSBT(0)).toString('base64');
    const f = finishFunding(signed, v.lock.script);     // unfinalized: finished here
    assert.equal(f.amount, 50_000);
    assert.equal(f.outputs.length, 2);
    assert.equal(f.fee, p.fee);
    assert.ok(f.fee >= Math.ceil(f.vsize * 3) - 3, `fee ${f.fee} covers ${f.vsize} vB at 3 sat/vB`);
    assert.ok(Math.abs(f.vsize - p.vsize) <= 3, `estimated ${p.vsize} vs real ${f.vsize}`);
  });
}

test('wallet PSBT: refuses to fund below the vault minimum or beyond the balance', () => {
  const v = newVault('testnet4', ENTROPY);
  const w = wallet('p2wpkh');
  const base = { network: 'testnet4' as const, vaultScript: v.lock.script, feeRate: 2, payer: { address: w.address, publicKey: hex(w.pub) } };
  assert.throws(() => buildFundingPsbt({ ...base, amount: MIN_VAULT_SATS - 1, utxos: [utxo('11'.repeat(32), 90_000)] }), /at least/);
  assert.throws(() => buildFundingPsbt({ ...base, amount: 50_000, utxos: [utxo('11'.repeat(32), 20_000)] }), /confirmed sats/);
});

test('deposit sweep: signed, into the vault, minimum enforced', () => {
  const v = newVault('testnet4', ENTROPY);
  const s = buildSweep(v, [utxo('33'.repeat(32), 40_000)], 3);
  assert.ok(s.vsize > 4700 && s.vsize < 4900, `sweep vsize ${s.vsize}`);
  assert.equal(s.amount, 40_000 - s.fee);
  assert.ok(s.hex.includes(hex(v.lock.script)));
  assert.throws(() => buildSweep(v, [utxo('33'.repeat(32), 20_000)], 3), /at least/);
  const r = buildRefund(v, [utxo('34'.repeat(32), 20_000)], DEST, 2);
  assert.ok(r.vsize < 120 && r.amount === 20_000 - r.fee);
  assert.ok(r.hex.includes(hex(toScript(DEST, 'testnet4'))));
  assert.equal(vaultFeeRate('main', 2, 1), 3);
  assert.equal(vaultFeeRate('testnet4', 1, null), 1);
  assert.equal(fundingVsize(1, 'p2wpkh', 4696, false), Math.ceil(10.5 + 68 + 4707 + 1));
});

// ------------------------------------------------------------------------- spend
test('spend: size bound covers the published 1,581 vB, template is pqb-shaped', () => {
  const v = testVault('real', '64'.repeat(32));
  const spk = toScript(DEST, 'testnet4');
  const bound = vsizeBound(v.lock, spk);
  assert.ok(bound >= 1581 && bound <= 1600, `bound ${bound}`);
  const tpl = templateHex(FUNDING, spk, 3000);
  assert.ok(tpl.startsWith('0200000001' + 'ab'.repeat(32) + '01000000' + '00'));
  assert.throws(() => templateHex(FUNDING, spk, 200_000), /fee/);
});

test('spend: the exported bundle carries no secret, and the guard catches one', () => {
  const v = testVault('real', '65'.repeat(32));
  const b = exportBundle(v, FUNDING, DEST, 2);
  assert.equal(b.packets.length, 3);
  assert.equal(b.fee_sats, Math.ceil(b.vsize_bound * 2));
  assert.doesNotThrow(() => assertNoSecret(v, b));
  const leaked = { ...b, oops: hex(v.lock.detail.wit[0][3]) };
  assert.throws(() => assertNoSecret(v, leaked), /secret/);
  const scal = { ...b, oops: v.lock.detail.menu!.s[2].toString() };
  assert.throws(() => assertNoSecret(v, scal), /secret/);
  assert.throws(() => assertNoSecret(v, { x: hex(v.seed) }), /secret/);
});

test('broadcast-once guard on this device', () => {
  const m = new Map<string, string>();
  const kv = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, x: string) => { m.set(k, x); } };
  armSpend(kv, 'aa', 'beef');
  armSpend(kv, 'aa', 'beef');
  assert.throws(() => armSpend(kv, 'aa', 'dead'), /only the first/);
});

test('signed funding check refuses a PSBT that pays the vault twice', () => {
  const v = newVault('testnet4', ENTROPY);
  const w = wallet('p2wpkh');
  const tx = new Transaction({ allowUnknownOutputs: true });
  tx.addInput({ txid: '44'.repeat(32), index: 0, witnessUtxo: { script: w.script, amount: 100_000n } });
  tx.addOutput({ script: v.lock.script, amount: 20_000n });
  tx.addOutput({ script: v.lock.script, amount: 20_000n });
  tx.sign(w.priv); tx.finalize();
  assert.throws(() => checkFunding(Buffer.from(tx.toPSBT(0)).toString('base64'), v.lock.script, MIN_VAULT_SATS), /exactly once/);
});
