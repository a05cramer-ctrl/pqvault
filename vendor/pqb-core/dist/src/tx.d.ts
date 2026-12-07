import { Bytes } from './primitives.js';
export interface TxIn {
    txid: string;
    vout: number;
    scriptSig: Bytes;
    sequence: number;
}
export interface TxOut {
    value: bigint;
    script: Bytes;
}
export interface Tx {
    version: number;
    vin: TxIn[];
    vout: TxOut[];
    locktime: number;
}
export declare function serializeTx(tx: Tx): Bytes;
export declare const txid: (tx: Tx) => string;
export declare function cloneTx(tx: Tx): Tx;
/** Script tokens with Core's GetOp framing: [pc, opcode, data | null, length]. */
export type Token = [number, number, Bytes | null, number];
export declare function parseScript(s: Bytes): Token[];
/** Bit-exact port of CScript::FindAndDelete: matches at opcode boundaries only. */
export declare function findAndDelete(script: Bytes, pattern: Bytes): [Bytes, number];
/** Core's legacy SignatureHash, SIGHASH_ALL only (the vault's hashtype): hash256 of the tx with
 *  every scriptSig emptied and input `nIn`'s set to the scriptCode (OP_CODESEPARATORs removed). */
export declare function legacySighashAll(tx: Tx, nIn: number, scriptCode: Bytes): Bytes;
