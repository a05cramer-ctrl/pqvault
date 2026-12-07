// PQVAULT browser module. Everything that touches the vault's secrets runs here and only here.
//
//   const v = PQVault.newVault('main');                     // or openVault(mnemonic, network)
//   const file = await PQVault.encryptBackup(PQVault.backupSecret(v), PQVault.backupPublic(v), pass);
//   await api.registerVault(PQVault.vaultPublic(v));
//   PQVault.qrSvg(`bitcoin:${v.deposit.address}`)            // deposit route A
//   await PQVault.sweepDeposit(chain, v)                     // ...once it confirms
//   await PQVault.fundFromWallet(chain, v, PQVault.WALLETS.unisat, 50_000)   // route B
//   const b = PQVault.exportBundle(v, funding, 'bc1q...', feeRate); await api.createJob(b, mint)
//   ... pay (pqvault-pay.js), the worker grinds ...
//   const s = PQVault.finishSpend(v, b, (await api.job(id)).solutions); armSpend(localStorage, ...)
//   await api.submitSpend(id, s.hex)
import qrcode from 'qrcode-generator';
import type { OpenVault } from './vault.js';
import type { BackupSecret } from './backup.js';

export * from './backup.js';
export * from './vault.js';
export * from './chain.js';
export * from './deposit.js';
export * from './spend.js';
export * from './api.js';
export { Slipstream, slipstreamState, MIN_VAULT_SATS as PQB_MIN_VAULT_SATS } from '@pqb/core';

export const backupSecret = (v: OpenVault): BackupSecret =>
  ({ mnemonic: v.mnemonic, index: v.index, network: v.network, version: v.version });

/** A QR code as an SVG string (BIP21 `bitcoin:` URI for the deposit address). */
export function qrSvg(text: string, cell = 6, margin = 4): string {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  return q.createSvgTag({ cellSize: cell, margin, scalable: true });
}
