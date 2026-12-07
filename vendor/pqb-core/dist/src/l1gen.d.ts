import { Bytes } from './primitives.js';
export declare const OP: {
    readonly ZERO: 0;
    readonly TRUE: 81;
    readonly DEPTH: 116;
    readonly VERIFY: 105;
    readonly DROP: 117;
    readonly TWODROP: 109;
    readonly TWODUP: 110;
    readonly DUP: 118;
    readonly OVER: 120;
    readonly PICK: 121;
    readonly ROLL: 122;
    readonly SWAP: 124;
    readonly TUCK: 125;
    readonly SIZE: 130;
    readonly EQUAL: 135;
    readonly EQUALVERIFY: 136;
    readonly MIN: 163;
    readonly RIPEMD160: 166;
    readonly SHA1: 167;
    readonly SHA256: 168;
    readonly HASH160: 169;
    readonly HASH256: 170;
    readonly CHECKSIG: 172;
    readonly CHECKSIGVERIFY: 173;
    readonly CHECKMULTISIG: 174;
    readonly CHECKMULTISIGVERIFY: 175;
    readonly IF: 99;
    readonly ELSE: 103;
    readonly ENDIF: 104;
};
export declare const DER_PUBKEY33: Bytes;
export declare function scriptnumBytes(v: number): Bytes;
export declare function pushData(b: Bytes): Bytes;
export declare const pushNum: (v: number) => Bytes;
/** The generator's one secret derivation (pqb's declared patch to l1gen._secret). */
export declare function secret(seed: Bytes | null, label: string): Bytes;
/** The co-signature key pair from 32 secret bytes (l1gen.cosig_key): d = int(secret) mod (n-1) + 1,
 *  so d is in [1, n-1], and its 33-byte compressed public key. */
export declare function cosigKey(sec: Bytes): {
    d: bigint;
    pk: Bytes;
};
/** The ECDSA co-signature: public key, its HASH160 (the only part the script carries) and the
 *  private scalar. SIGHASH_ALL is the only hashtype a signer may use. */
export interface Cosig {
    form: 'p2pkh';
    d: bigint;
    pk: Bytes;
    h160: Bytes;
    hashtype: 1;
}
export declare function derEncode(r: bigint, s: bigint): Bytes;
export declare const derSig: (r: bigint, s: bigint, ht?: number) => Bytes;
/** Bitcoin Core's IsValidSignatureEncoding (interpreter.cpp), on a signature WITH its hashtype
 *  byte: the check DERSIG applies to every non-empty signature at consensus (l1gen.is_strict_der). */
export declare function isStrictDer(sig: Bytes): boolean;
/** A script constant the pick2 gadget may hand to OP_CHECKMULTISIG as a signature parses as
 *  strict DER (~2^-40 per 20-byte push): re-derive the key material. */
export declare class DERCollisionError extends Error {
    constructor(msg: string);
}
export interface DerHit {
    off: number | null;
    data: string;
    why: string;
}
/** The pick2 soundness condition on the script bytes (l1gen.der_screen): every 20-byte push, and
 *  the item directly under the table (`underTable`, its bytes), that parses as strict DER.
 *  Empty = sound. OP_PICK leaves C_j in place, so a forger who re-selects C_j makes the ROLL hand
 *  C_{j-1} (or, at the bottom, the item under the table) to CHECKMULTISIG as a signature. */
export declare function derScreen(script: Bytes, underTable?: Bytes | null): DerHit[];
/** 1-byte r values that are real x-coordinates (l1gen._XOK). */
export declare function xok(): number[];
export declare function dummyPool(n: number, block?: number): [number, number][];
export interface BigSig {
    sig: Bytes;
    r: bigint;
    s: bigint;
}
export declare function bigSig(tag: string): BigSig;
export interface Menu {
    sigs: Bytes[];
    comm: Bytes[];
    r: bigint;
    s: bigint[];
    hashname: string;
    hashop: number;
}
/** `smallR`: false for a 32-byte r; true for the smallest 4-recovery-point r outside the dummy
 *  pool (m = 4 or 12); 'r1' for r = 1, which has two recovery points (x = 1 is on the curve and
 *  1 + n is not) and a 1-byte DER integer: the pinning menu from construction v1 on. */
export declare function makeMenu(tag: string, K: number, hashname: string, smallR: boolean | 'r1', masterSeed: Bytes | null): Menu;
export declare function rungOps(k: number): number[];
export declare function rungApply(w: Bytes, k: number): Bytes;
export interface L1Params {
    R: number;
    t: number;
    n: number;
    m: number;
    t_list?: number[] | null;
    m_list?: number[] | null;
    K: number | number[];
    predicate?: string[] | null;
    sharing: string;
    gadget: string;
    depth_guard: boolean;
    gates: number;
    round_gates: number;
    hsel?: [string, number][] | null;
    der_only: boolean | boolean[];
    sha1_chain: boolean;
    der_pk33: boolean;
    menu_hash?: string;
    wpad?: number;
    real_puzzles?: boolean;
    seed?: Bytes | null;
    cosig?: string | null;
    pin_keep_false?: boolean;
    pin_gate_last?: boolean;
    hors_secret_bytes?: number;
    pin_r1?: boolean;
    tail_cms?: boolean;
    no_msent?: boolean;
    /** Test hook only: replaces rungApply when deriving the table commitments. */
    _rungApply?: (w: Bytes, k: number) => Bytes;
}
export interface L1Result {
    script: Bytes;
    slots: string[];
    W: number;
    ops: number;
    peak: number;
    wit: Bytes[][];
    comm: Bytes[];
    dsig: Bytes[];
    sigNonce: BigSig[];
    pinSig: BigSig;
    menu: Menu | null;
    rmenu: (Menu | null)[];
    rung: number[];
    ladU: Bytes[][][];
    ladCU: Bytes[][][];
    tl: number[];
    ml: number[];
    Kl: number[];
    hs: [string, number][];
    preds: string[];
    derOnly: boolean[];
    realPuzzles: boolean;
    /** Holds the co-signature's private scalar: never log or serialise it. */
    cosig: Cosig;
    /** pick2 only (the Python manifest's der_screen): the screen ran and found nothing. */
    derScreen: {
        pushes20: number;
        under_table: string[];
        hits: 0;
    } | null;
}
export declare function build(p: L1Params): L1Result;
