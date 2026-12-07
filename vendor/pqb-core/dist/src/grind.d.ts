import type { Lock } from './lock.js';
import { Bytes, PointT } from './primitives.js';
import { PIN_NONCE_SPACE } from './spend.js';
import { Tx } from './tx.js';
export { PIN_NONCE_SPACE };
export declare const GATE_TAG = 807207424;
export declare const DEFAULT_GATE_BITS = 24;
/** A work packet, as `pqb grind export` writes it (stageN.packet.json). */
export interface Packet {
    stage: number;
    kind: 'pinning' | 'round';
    predicate: string;
    sha1_chain: boolean;
    scriptpubkey: string;
    tx_template: string;
    n_in: number;
    hashtype: number;
    only_33_byte_keys: boolean;
    ladder_levels: number;
    verify_form: boolean;
    menu?: {
        r_inv: string | number;
        variants: {
            add_n: boolean;
            odd: boolean;
            points: string[];
        }[];
    };
    fixed_sig?: {
        r: string | number;
        s: string | number;
    };
    recovery_points_wanted?: number;
    round_table?: string[];
    live_slots?: number[];
    used_slots?: number[];
    table_n?: number;
    t?: number;
    deletions_before?: string[];
    nonce_space?: string | number;
    pin_nonce?: string | number | null;
    pqb_packet_sha256?: string;
    pqb_packet?: number;
    /** v3: rules.filter_needed for this stage. Only an explicit `false` turns the filter off. */
    single_class_filter?: boolean;
    /** v3: the OP_0 OP_CHECKSIG that makes `single_class_filter` false, re-checked on the bytes */
    puzzle_tail?: PuzzleTail | null;
}
export interface PuzzleTail {
    checksig_offset: number;
    pubkey: 'OP_0';
    result: 'dropped' | 'unread';
}
/** Read a packet (or any pqb JSON) without losing big integers.
 *
 * A packet's `menu.r_inv` and `fixed_sig` are 128- to 256-bit integers, written by Python as
 * bare JSON numbers. `JSON.parse` would round them to doubles and silently corrupt the menu, so
 * integer literals too long for a double become strings here, and `big()` reads either. */
export declare function parsePacket<T = Packet>(text: string): T;
export declare function quoteBigInts(text: string): string;
/** The `rank`-th t-subset of range(n), lexicographic (grind.unrank_subset). */
export declare function unrankSubset(rank: bigint, n: number, t: number): number[];
export declare function rankSubset(subset: number[], n: number): bigint;
export declare function comb(n: number, k: number): bigint;
export declare function roundSelection(p: Packet, nonce: bigint): number[];
/** Bitcoin's IsValidSignatureEncoding on a digest treated as a signature (grind). */
export declare function parseStrictDer(d: Bytes): [bigint, bigint] | null;
export declare function derPrefixBytes(d: Bytes): number;
/** A solved digest becomes a signature; its last byte becomes the hashtype. One in 32 lands in
 *  the SIGHASH_SINGLE class, which is demonstrated theft wherever that signature's sighash is
 *  computed and its check matters (rules.is_spendable_der). `packetFilterNeeded` says where. */
export declare const isSpendableDer: (d: Bytes) => boolean;
/** 'dropped' for `OP_0 OP_CHECKSIG OP_DROP` at byte `off`, 'bare' for `OP_0 OP_CHECKSIG` then
 *  anything else, null when there is no OP_CHECKSIG on an empty pubkey there. */
export declare function tailShape(script: Bytes, off: number): 'dropped' | 'bare' | null;
/** rules.packet_filter_needed: off only when the packet says so AND its script bytes agree. */
export declare function packetFilterNeeded(p: Packet): boolean;
/** rules.der_tails / packet_tail, for a lock built here: the k-th DER-only stage owns the k-th
 *  OP_CHECKSIG. The port builds only the gate-last pinning stage whose false is left unread
 *  (l1gen.build refuses anything else), so a bare stage-0 tail is that unread result. */
export declare function puzzleTails(lock: Lock): (PuzzleTail | null)[];
export declare const hashtypeOk: (d: Bytes, needed: boolean) => boolean;
export declare function solves(p: Packet, digest: Bytes, z: bigint): boolean;
/** Every serialisation of a public key Core's parser accepts (grind.encodings). */
export declare function encodings(point: PointT, only33: boolean): Bytes[];
/** The digest the script computes for ladder option `option` (grind.ladder_digest). */
export declare function ladderDigest(predicate: string, levels: number, sha1Chain: boolean, keyBytes: Bytes, option: number): Bytes;
/** The R points a signature with this `r` admits (grind.recovery_points). */
export declare function recoveryPoints(r: bigint, want: number): {
    add_n: boolean;
    odd: boolean;
    point: PointT;
}[];
export interface Variant {
    add_n: boolean;
    odd: boolean;
    points: PointT[];
}
/** (r^-1, recovery variants, is a menu) from a packet (grind._points_from_packet). */
export declare function pointsFromPacket(p: Packet): {
    rinv: bigint;
    variants: Variant[];
    menu: boolean;
};
/** A raw transaction (no witness, as a packet template always is) into a Tx. */
export declare function parseTxHex(h: string): Tx;
/** One trial from the packet's public data: (digest, z). The slow, canonical path, which
 *  rebuilds the transaction and runs FindAndDelete exactly as the script will (grind.evaluate). */
export declare function evaluate(p: Packet, nonce: bigint, variant: number, menuIndex: number, encoding: number, ladder: number): {
    digest: Bytes | null;
    z: bigint;
};
export interface Problem {
    track: string;
    kind: 'pin' | 'round';
    gate_bits: number;
    gate_tag: number;
    K: number;
    npts: number;
    nenc: number;
    H: number;
    B: [bigint, bigint];
    C: [bigint, bigint][][];
    preimage: Bytes;
    preimage_len: number;
    seq_off?: number;
    lt_off?: number;
    t?: number;
    n_table?: number;
    used_slots?: number[];
    n_slots?: number;
    slot_len?: number;
    slot_offs?: number[];
    pqb_packet_sha256?: string;
    pqb_stage: number;
}
/** The GPU problem for one packet, in the grinder's P.json shape (gpu.problem_from_packet). */
export declare function problemFromPacket(p: Packet, gateBits?: number): Problem;
/** P.json as the CUDA grinder reads it: byte arrays as hex, bigints as decimal strings. */
export declare function problemJson(prob: Problem): string;
/** P.txt, the line format the CUDA grinder reads (gpu.problem_txt). */
export declare function problemTxt(prob: Problem): string;
export interface Candidate {
    nonce: bigint;
    variant: number;
    menuIndex: number;
    encoding: number;
    ladder: number;
    digest: Bytes;
    derBytes: number;
}
/** One grinder hit line -> what it claims (gpu.parse_hit). */
export declare function parseHit(p: Packet, line: string): {
    nonce: bigint;
    variant: number;
    menuIndex: number;
    encoding: number;
    ladder: number;
};
export declare class HitMismatch extends Error {
}
/** Re-derive GPU hits fast enough for a fleet (gpu.HitChecker).
 *
 * The fast path recomputes the digest from the problem's preimage: one fixed-base multiplication
 * and one addition. The first `canonicalFirst` hits, one in every `canonicalEvery`, and every hit
 * that parses as DER at all also go through `evaluate`, which rebuilds the transaction. A
 * disagreement between the two is a bug here, not in the grinder, and is raised as such. */
export declare class HitChecker {
    readonly packet: Packet;
    readonly prob: Problem;
    readonly canonicalFirst: number;
    readonly canonicalEvery: number;
    readonly rinv: bigint;
    readonly variants: Variant[];
    private readonly shift;
    private readonly want;
    private readonly zCache;
    checked: number;
    full: number;
    canonical: number;
    best: Candidate | null;
    bestFull: boolean;
    solutions: Candidate[];
    constructor(packet: Packet, prob: Problem, gateBits?: number, canonicalFirst?: number, canonicalEvery?: number);
    private zOf;
    /** Check one hit line; returns the candidate, throws if it does not reproduce. */
    check(line: string): Candidate;
    stats(): {
        checked: number;
        fullSolutions: number;
        canonicalRechecks: number;
        bestIsFull: boolean;
        bestDerBytes: number;
    };
}
/** The result file `pqb grind verify` reads, for a solved stage. */
export declare function resultJson(p: Packet, c: Candidate, searched: bigint, gateBits?: number): {
    pqb_result: number;
    stage: number;
    kind: "round" | "pinning";
    packet_sha256: string | undefined;
    searched: string;
    solution: {
        nonce: string;
        variant: number;
        menu_index: number;
        encoding: number;
        ladder: number;
        digest: string;
        der_prefix_bytes: number;
    };
    gate_bits: number;
};
/** v3: per-stage `single_class_filter` and `puzzle_tail` (grind.PACKET_VERSION). */
export declare const PACKET_VERSION = 3;
export interface Stage {
    index: number;
    predicate: string;
    m: number;
    ladderLevels: number;
    sha1Chain: boolean;
    verifyForm: boolean;
    menuR: Packet['menu'] | null;
    menuPoints: {
        points: string[];
    }[];
    fixedSig: {
        r: string;
        s: string;
    } | null;
    t: number | null;
    tableN: number;
    only33: boolean;
    nPoints: number;
    menuWidth: number;
    triesPerZ: number;
}
export declare function stagesFromLock(lock: Lock, menuPointBudget?: number): Stage[];
/** Work packets for every stage that can be searched now (grind.packets_for_lock).
 *  A round stage needs the solved pinning nonce, and on a shared table also every earlier
 *  round's selection: until pinning lands, a round search is aimed at a sighash about to move. */
export declare function packetsForLock(lock: Lock, txHex: string, o?: {
    nIn?: number;
    menuPointBudget?: number;
    pinNonce?: bigint | null;
    priorSelections?: number[][];
}): Packet[];
export interface SolvedStage {
    stage: number;
    nonce: bigint;
    variant: number;
    menuIndex: number;
    encoding: number;
    ladder: number;
    digest: Bytes;
}
export interface WitnessPlan {
    pinNonce: bigint | null;
    selection: number[][];
    menuPick: Record<string, number>;
    hashPick: Record<string, number>;
    puzzleKeys: Record<string, Bytes>;
    complete: boolean;
    stages: number;
}
/** Everything the solved stages fix about the witness (grind.witness_plan), re-derived here
 *  from the packets rather than taken from a box's word. */
export declare function witnessPlan(lock: Lock, packets: Map<number, Packet>, solved: Map<number, SolvedStage>, o?: {
    requireFull?: boolean;
}): WitnessPlan;
