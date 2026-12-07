import { Lock } from './lock.js';
import { Bytes, PointT } from './primitives.js';
import { Tx } from './tx.js';
export declare const PIN_LT_MIN = 500000000;
export declare const PIN_LT_END = 1700000000;
export declare const PIN_SEQ_MIN = 2147483648;
export declare const PIN_SEQ_MAX = 4294967293;
export declare const PIN_LT_N: number;
export declare const PIN_NONCE_SPACE: bigint;
/** (nLockTime, nSequence) for pinning nonce `nonce` (grind.pin_fields). */
export declare function pinFields(nonce: bigint): [number, number];
export declare function pinNonceOf(locktime: number, sequence: number): bigint | null;
/** P = r^-1 (sR - zG), R = lift_x(r, parity = recid & 1): l1gen.recover_pubkey. */
export declare function recoverPubkey(r: bigint, s: bigint, z: bigint, recid: number): PointT | null;
/** SIGHASH_ALL, the only hashtype a co-signature may carry. The script cannot enforce it, so the
 *  signer does: any other hashtype could let a signature be replayed onto another transaction. */
export declare const COSIG_HASHTYPE = 1;
/** The co-signature over sighash `z`: RFC 6979 ECDSA, low S, DER, then the SIGHASH_ALL byte
 *  (l1run.cosig_sign). Byte-identical to libsecp256k1. */
export declare function cosigSign(d: bigint, z: bigint, hashtype?: number): Bytes;
/** The co-signature's HASH160 as the lock carries it, read off the script bytes: bytes 4..6 are
 *  OP_DUP OP_HASH160 PUSH20, right after the 4-byte depth guard. */
export declare function cosigHashInScript(script: Bytes): Bytes;
/** t distinct indices per round, pairwise disjoint on a shared table (l1run.default_subsets). */
export declare function defaultSubsets(n: number, tl: number[]): number[][];
export interface Funding {
    txid: string;
    vout: number;
    amount: number;
}
export interface SpendOptions {
    selection?: number[][];
    /** menu entry per gated stage: 'pin' and round numbers */
    menuPick?: {
        pin?: number;
        [round: number]: number;
    };
    /** selector ladder branch per stage tag: 'pin', 'r0', 'r1' */
    hashPick?: Record<string, number>;
    locktime?: number;
    version?: number;
    sequence?: number;
    /** the pinning stage's solved nonce: sets nLockTime and nSequence */
    pinNonce?: bigint;
    /** witness slots the grind solved (puzzle keys in their solved encoding) */
    puzzleKeys?: Record<string, Bytes>;
}
export interface AssembledSpend {
    tx: Tx;
    raw: Bytes;
    hex: string;
    txid: string;
    scriptSig: Bytes;
    z: bigint[];
    nfound: number[];
    /** the co-signature's sighash: the whole script, nothing deleted */
    zCosig: bigint;
    selection: number[][];
    indices: Record<string, number>;
    simError: string | null;
    /** the secrets this witness publishes (HORS preimages, menu entries, Lamport preimages) */
    revealed: Bytes[];
}
export declare function assemble(lock: Lock, funding: Funding, outputs: [number | bigint, Bytes][], o?: SpendOptions): AssembledSpend;
