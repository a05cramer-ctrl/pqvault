// Browser bundles: dist/pqvault.js (BTC side: vaults, backups, deposits, spends) and
// dist/pqvault-pay.js (the Phantom payment, which needs @solana/web3.js).
import { build } from 'esbuild';
const common = { bundle: true, format: 'iife', platform: 'browser', target: 'es2022', minify: true, sourcemap: true, legalComments: 'linked' };
await build({ ...common, entryPoints: ['src/index.ts'], globalName: 'PQVault', outfile: 'dist/pqvault.js' });
await build({ ...common, entryPoints: ['src/pay.ts'], globalName: 'PQVaultPay', outfile: 'dist/pqvault-pay.js', define: { global: 'globalThis' } });
console.log('built dist/pqvault.js and dist/pqvault-pay.js');
