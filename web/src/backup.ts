// The encrypted backup file. The vault's whole spending authority is its 24-word root mnemonic
// (the vault is BIP85 child `index` of that root, as `pqb new --bip85 - --index N` makes it), so
// the backup is that mnemonic, encrypted on this device with the user's passphrase:
//   scrypt(N=2^17, r=8, p=1) -> AES-256-GCM. Nothing secret is ever sent anywhere.
// The file also carries the vault's PUBLIC facts in the clear (network, script hash, deposit
// address), so the site can show which vault a file is for before asking for the passphrase.
import { scryptAsync } from '@noble/hashes/scrypt.js';

export const BACKUP_FORMAT = 'pqvault-backup';
export const BACKUP_VERSION = 1;
export const MIN_PASSPHRASE = 10;
const KDF = { N: 2 ** 17, r: 8, p: 1, dkLen: 32 };

export interface BackupSecret { mnemonic: string; index: number; network: string; version: string }
export interface BackupPublic {
  network: string; index: number; version: string; script_sha256: string; deposit_address: string;
  created_at: string;
}
export interface BackupFile extends BackupPublic {
  format: typeof BACKUP_FORMAT; v: number;
  kdf: { name: 'scrypt'; N: number; r: number; p: number; salt: string };
  cipher: { name: 'AES-256-GCM'; iv: string };
  ct: string;
  note: string;
}

const b64 = (b: Uint8Array): string => {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s);
};
const unb64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

function subtle(): SubtleCrypto {
  const c = globalThis.crypto;
  if (!c?.subtle) throw new Error('this browser has no WebCrypto (use https)');
  return c.subtle;
}

export function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  globalThis.crypto.getRandomValues(out);
  return out;
}

async function deriveKey(passphrase: string, salt: Uint8Array, kdf = KDF): Promise<CryptoKey> {
  const raw = await scryptAsync(new TextEncoder().encode(passphrase.normalize('NFKC')), salt,
    { N: kdf.N, r: kdf.r, p: kdf.p, dkLen: 32 });
  return subtle().importKey('raw', raw.slice() as Uint8Array<ArrayBuffer>, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** The additional data GCM authenticates: the public header, so it cannot be swapped. */
function aad(p: BackupPublic): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(JSON.stringify([BACKUP_FORMAT, BACKUP_VERSION, p.network, p.index,
    p.version, p.script_sha256, p.deposit_address, p.created_at]));
}

export async function encryptBackup(secret: BackupSecret, pub: BackupPublic, passphrase: string,
  kdf = KDF): Promise<BackupFile> {
  if (passphrase.length < MIN_PASSPHRASE) throw new Error(`use a passphrase of at least ${MIN_PASSPHRASE} characters`);
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = await deriveKey(passphrase, salt, kdf);
  const pt = new TextEncoder().encode(JSON.stringify(secret));
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv: iv as Uint8Array<ArrayBuffer>, additionalData: aad(pub) }, key, pt));
  return {
    format: BACKUP_FORMAT, v: BACKUP_VERSION, ...pub,
    kdf: { name: 'scrypt', N: kdf.N, r: kdf.r, p: kdf.p, salt: b64(salt) },
    cipher: { name: 'AES-256-GCM', iv: b64(iv) },
    ct: b64(ct),
    note: 'PQVAULT backup. The encrypted part is the 24-word root of this vault (BIP85 child `index`). '
      + 'Without it and its passphrase the bitcoin in this vault cannot be moved. Fireblocks\' pqb CLI can '
      + 'also restore it: pqb restore --bip85 - --index <index>.',
  };
}

export async function decryptBackup(file: BackupFile, passphrase: string): Promise<BackupSecret> {
  if (file?.format !== BACKUP_FORMAT || file.v !== BACKUP_VERSION) throw new Error('not a PQVAULT backup file');
  if (file.kdf?.name !== 'scrypt' || file.cipher?.name !== 'AES-256-GCM') throw new Error('unknown backup encryption');
  if (file.kdf.N > 2 ** 20 || file.kdf.r > 16 || file.kdf.p > 4) throw new Error('backup asks for an unreasonable KDF');
  const key = await deriveKey(passphrase, unb64(file.kdf.salt), { N: file.kdf.N, r: file.kdf.r, p: file.kdf.p, dkLen: 32 });
  let pt: ArrayBuffer;
  try {
    pt = await subtle().decrypt({ name: 'AES-GCM', iv: unb64(file.cipher.iv) as Uint8Array<ArrayBuffer>, additionalData: aad(file) }, key,
      unb64(file.ct) as Uint8Array<ArrayBuffer>);
  } catch {
    throw new Error('wrong passphrase, or the file was changed');
  }
  const s = JSON.parse(new TextDecoder().decode(pt)) as BackupSecret;
  if (s.network !== file.network || s.index !== file.index) throw new Error('backup header and contents disagree');
  return s;
}
