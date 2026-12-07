import { Bytes } from './primitives.js';
/**
 * The chains a vault can be funded and then spent on. A spend is refused by every mempool on
 * every chain, so it has to be handed to a miner, and MARA's Slipstream is the only public route:
 * mainnet and testnet4. Signet and testnet3 are not offered because a lock made there could not
 * then be opened.
 */
export type Network = 'main' | 'testnet4' | 'regtest';
export declare const HRP: Record<Network, string>;
export declare function p2wpkh(pubkey33: Bytes, network: Network): {
    address: string;
    scriptPubKey: Bytes;
};
export declare function segwitAddress(version: number, program: Bytes, network: Network): string;
/** The scriptPubKey an address pays: strict (checksum, network, witness version/length). */
export declare function toScript(address: string, network: Network): Bytes;
/** Electrum protocol: sha256(scriptPubKey), byte-reversed, hex. */
export declare function electrumScripthash(spk: Bytes): string;
/** Esplora / mempool.space: sha256(scriptPubKey), NOT reversed. */
export declare function esploraScripthash(spk: Bytes): string;
