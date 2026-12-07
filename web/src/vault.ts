// A PQB vault, made and opened in the browser. Its root is a fresh 24-word BIP39 mnemonic drawn
// from this device's CSPRNG; the vault is BIP85 child `index` of it, exactly as Fireblocks' CLI
// derives one (`pqb new --bip85 - --index N`), so the official tool can restore it too.
// `OpenVault.seed` and `OpenVault.lock.detail` are the spending authority: never log, send or
// store them anywhere but the encrypted backup.
import {
  LATEST_VERSION, Root, buildLock, child, depositAddress, entropyToMnemonic, hex, vaultSeed,
  type Lock,
} from '@pqb/core';
import { randomBytes, type BackupPublic } from './backup.js';

export type Network = 'main' | 'testnet4';
export const NETWORKS: Network[] = ['main', 'testnet4'];

export interface OpenVault {
  network: Network;
  index: number;
  version: string;
  /** spending authority: never log or send */
  mnemonic: string;
  /** spending authority: never log or send */
  seed: Uint8Array;
  lock: Lock;
  deposit: { address: string; scriptPubKey: Uint8Array };
}

/** What is safe to show, store server-side and put on the public board. */
export interface VaultPublic {
  network: Network; version: string; script_sha256: string; esplora_scripthash: string;
  descriptor: string; script_bytes: number; deposit_address: string;
}

export function checkNetwork(n: string): Network {
  if (n !== 'main' && n !== 'testnet4') throw new Error('PQVAULT runs on mainnet and testnet4 only (they are the networks with a public miner route)');
  return n;
}

export function openVault(mnemonic: string, network: Network, index = 0, version: string = LATEST_VERSION): OpenVault {
  checkNetwork(network);
  const words = mnemonic.trim().split(/\s+/).join(' ');
  const root = Root.fromMnemonic(words, '', network === 'main' ? 'main' : 'test');
  const { entropy } = child(root, index);
  const seed = vaultSeed(entropy, 'PQB', network, version);
  const lock = buildLock('PQB', seed, { version });
  const dep = depositAddress(seed, network);
  return { network, index, version, mnemonic: words, seed, lock, deposit: { address: dep.address, scriptPubKey: dep.scriptPubKey } };
}

/** A brand-new vault from 256 bits of this device's randomness. */
export function newVault(network: Network, entropy: Uint8Array = randomBytes(32)): OpenVault {
  if (entropy.length !== 32) throw new Error('need 32 bytes of entropy');
  return openVault(entropyToMnemonic(entropy), network, 0);
}

export function vaultPublic(v: OpenVault): VaultPublic {
  return {
    network: v.network, version: v.version, script_sha256: v.lock.sha256,
    esplora_scripthash: v.lock.esploraScripthash, descriptor: v.lock.descriptor,
    script_bytes: v.lock.script.length, deposit_address: v.deposit.address,
  };
}

export function backupPublic(v: OpenVault, createdAt = new Date()): BackupPublic {
  return {
    network: v.network, index: v.index, version: v.version, script_sha256: v.lock.sha256,
    deposit_address: v.deposit.address, created_at: createdAt.toISOString(),
  };
}

export const scriptHex = (v: OpenVault): string => hex(v.lock.script);
