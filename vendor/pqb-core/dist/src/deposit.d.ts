import { Network } from './address.js';
import { Bytes } from './primitives.js';
export declare const MIN_VAULT_SATS = 14565;
export declare function depositKey(seed: Bytes): bigint;
export declare function depositAddress(seed: Bytes, network: Network): {
    address: string;
    scriptPubKey: Bytes;
    pubkey: Bytes;
};
export interface Utxo {
    txid: string;
    vout: number;
    value: number;
    height?: number;
}
interface TxParts {
    version: number;
    locktime: number;
    vin: {
        txid: string;
        vout: number;
        sequence: number;
        witness: Bytes[];
    }[];
    vout: {
        value: number;
        script: Bytes;
    }[];
}
export declare function vsize(tx: TxParts): number;
/** Spend every deposit output in `utxos` to one output, signed (RFC 6979, low-S). Final
 *  sequence: no RBF, the vault records this outpoint. The fee settles on the size of the
 *  transaction actually signed, never an estimate below it. */
export declare function sweep(seed: Bytes, utxos: Utxo[], outScript: Bytes, feeForVsize: (vsize: number) => number): {
    hex: string;
    txid: string;
    fee: number;
    vsize: number;
};
export {};
