import { Bytes } from './primitives.js';
/** A BIP174 (v0) template paying `amount` sats to the vault. Base64. */
export declare function fundingTemplate(vaultScript: Bytes, amount: number): string;
export interface SignedFunding {
    /** the final transaction, witness included, hex */
    hex: string;
    txid: string;
    vsize: number;
    fee: number;
    vout: number;
    amount: number;
    inputsKnown: boolean;
    /** every output the transaction pays, in order; the vault's is at `vout` */
    outputs: {
        value: number;
        script: string;
    }[];
    /** what the inputs hold in total, or -1 when the PSBT did not say (`inputsKnown` false) */
    inTotal: number;
}
/** Extract the final transaction from a signed, finalized PSBT and check it pays `vaultScript`
 *  exactly once, at least `minAmount` sats. Refuses anything it cannot fully account for. */
export declare function checkFunding(psbtBase64: string, vaultScript: Bytes, minAmount?: number): SignedFunding;
