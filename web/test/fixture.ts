// Test fixture CLI (not shipped): write a SpendBundle for a known vault to DIR/bundle.json.
//   node dist-node/test/fixture.js bundle DIR real|rehearsal SEEDHEX [feeRate]
//   node dist-node/test/fixture.js finish DIR rehearsal SEEDHEX          (reads DIR/solutions.json)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildLock, depositAddress, fromHex, hex } from '@pqb/core';
// @ts-ignore test helper from the vendored library
import { rehearsalLock } from '../../node_modules/@pqb/core/dist/test/rehearsal.js';
import { exportBundle, finishSpend, type SpendBundle } from '../src/spend.js';
import type { OpenVault } from '../src/vault.js';

export function testVault(kind: string, seedHex: string): OpenVault {
  const seed = fromHex(seedHex);
  const lock = kind === 'real' ? buildLock('PQB', seed) : rehearsalLock('PQB', seed);
  const d = depositAddress(seed, 'testnet4');
  return { network: 'testnet4', index: 0, version: lock.version, mnemonic: '', seed, lock, deposit: { address: d.address, scriptPubKey: d.scriptPubKey } };
}

export const FUNDING = { txid: 'ab'.repeat(32), vout: 1, value: 200_000 };
export const DEST = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';

const [cmd, dir, kind, seedHex, rate] = process.argv[1]?.endsWith("fixture.js") ? process.argv.slice(2) : [];
if (cmd === 'bundle') {
  const v = testVault(kind, seedHex);
  const b = exportBundle(v, FUNDING, DEST, Number(rate ?? 2));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'bundle.json'), JSON.stringify(b));
  process.stdout.write(JSON.stringify({ script_sha256: b.script_sha256, fee: b.fee_sats, bound: b.vsize_bound, spk: hex(v.lock.script), template: b.template_hex }));
} else if (cmd === 'finish') {
  const v = testVault(kind, seedHex);
  const b = JSON.parse(readFileSync(join(dir, 'bundle.json'), 'utf8')) as SpendBundle;
  const sols = JSON.parse(readFileSync(join(dir, 'solutions.json'), 'utf8'));
  const s = finishSpend(v, b, sols, { requireFull: kind === 'real' });
  process.stdout.write(JSON.stringify({ ...s, spk: hex(v.lock.script), funding_value: b.funding.value }));
}
