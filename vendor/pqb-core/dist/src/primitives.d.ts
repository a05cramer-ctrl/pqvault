import { secp256k1 } from '@noble/curves/secp256k1.js';
export type Bytes = Uint8Array;
export declare const N = 115792089237316195423570985008687907852837564279074904382605163141518161494337n;
export declare const P: bigint;
export declare function concat(...parts: (Bytes | number[])[]): Bytes;
export declare function hex(b: Bytes): string;
export declare function fromHex(h: string): Bytes;
export declare const utf8: (s: string) => Bytes;
export declare function equal(a: Bytes, b: Bytes): boolean;
/** Big-endian integer of a byte string. */
export declare function toInt(b: Bytes): bigint;
/** `v` as exactly `len` big-endian bytes. */
export declare function fromInt(v: bigint, len: number): Bytes;
/** The minimal big-endian encoding (Python's v.to_bytes((v.bit_length() + 7) // 8, 'big')). */
export declare function minimalBE(v: bigint): Bytes;
export declare function u32le(v: number): Bytes;
export declare function u64le(v: bigint): Bytes;
export declare function varint(n: number): Bytes;
export declare const sha256: (b: Bytes) => Bytes;
export declare const sha1: (b: Bytes) => Bytes;
export declare const ripemd160: (b: Bytes) => Bytes;
export declare const hash160: (b: Bytes) => Bytes;
export declare const hash256: (b: Bytes) => Bytes;
export declare const hmacSha512: (key: Bytes, msg: Bytes) => Bytes;
export declare const hmacSha256: (key: Bytes, msg: Bytes) => Bytes;
export declare const pbkdf2Sha512: (pw: Bytes, salt: Bytes, c: number) => Bytes;
export declare const Point: import("@noble/curves/abstract/weierstrass.js").WeierstrassPointCons<bigint>;
export type PointT = InstanceType<typeof secp256k1.Point>;
export declare function powmod(b: bigint, e: bigint, m: bigint): bigint;
/** The curve point with x-coordinate `x` and the given y parity, or null (Python's lift_x). */
export declare function liftX(x: bigint, odd?: boolean): PointT | null;
export declare function pubkeyOf(secret: bigint, compressed?: boolean): Bytes;
/** RFC 6979 ECDSA, low-S, DER: what Bitcoin Core (and pqb's Python) produce. */
export declare function signDer(msg32: Bytes, secret: bigint): Bytes;
