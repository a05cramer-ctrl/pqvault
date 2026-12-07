import { Bytes } from './primitives.js';
export declare const PURPOSE = 83696968;
export declare function wordlist(): string[];
export declare function entropyToMnemonic(entropy: Bytes): string;
export declare function mnemonicToEntropy(mnemonic: string): Bytes;
export declare function mnemonicToSeed(mnemonic: string, passphrase?: string): Bytes;
export declare function electrumSeedType(words_: string): 'standard' | 'segwit' | null;
export declare class Root {
    readonly key: bigint;
    readonly chain: Bytes;
    readonly network: 'main' | 'test';
    private constructor();
    toString(): string;
    toJSON(): string;
    static fromSeed(seed: Bytes, network?: 'main' | 'test'): Root;
    static fromMnemonic(mnemonic: string, passphrase?: string, network?: 'main' | 'test'): Root;
    static fromElectrumSeed(words_: string, passphrase?: string, network?: 'main' | 'test'): Root;
    /** From a ROOT xprv/tprv only: an account-level key's xpub is often shared, and a quantum
     *  computer turns an xpub back into its private key, and with it every vault below it. */
    static fromXprv(text: string): Root;
    xprv(): string;
    fingerprint(): string;
    /** The private key at a fully hardened path, e.g. m/83696968'/39'/0'/24'/0'. */
    deriveHardened(path: string): bigint;
}
export declare const vaultPath: (index: number) => string;
export declare function bip85Entropy(root: Root, path: string): Bytes;
/** BIP85 child `index`: 32 bytes of entropy, the 24 words a BIP85 device shows, the path. */
export declare function child(root: Root, index: number): {
    entropy: Bytes;
    words: string;
    path: string;
};
/** BIP85 child `index` from the node at m/83696968'/39'/0'/24', for a caller that holds that
 *  BIP32 node rather than the root: one more hardened step, then BIP85's HMAC. */
export declare function childFromNode(nodeKey: bigint, nodeChain: Bytes, index: number): Bytes;
/** The key and chain code at m/83696968'/39'/0'/24' (the node childFromNode takes). */
export declare function vaultParentNode(root: Root): {
    key: bigint;
    chain: Bytes;
};
/** A child's entropy from the 24 words a hardware wallet showed for it. */
export declare function entropyFromChildWords(w: string): Bytes;
/** The seed of the ONE vault a child may back: bound to config, construction version and
 *  network, so one index never reuses one-time secrets across versions. `version` is required:
 *  re-derive an existing lock's seed with the version it was built with (LATEST_VERSION for a
 *  new one). The `real` field is frozen in the message (every vault has real puzzles); changing
 *  it would change every seed. */
export declare function vaultSeed(childEntropy: Bytes, config: string, network: string, version: string): Bytes;
