import configs from './configs.json';
import { L1Params, L1Result } from './l1gen.js';
import { Bytes } from './primitives.js';
export type ConfigTag = typeof configs.tag;
export declare const DEFAULT_CONFIG: ConfigTag;
/** A construction version id: 'v1', 'v2', ... (pqb.versions). */
export type VersionId = keyof typeof configs.versions;
/** Every construction version @pqb/core builds, oldest first. */
export declare const VERSIONS: VersionId[];
/** The version new locks get unless one is asked for. */
export declare const LATEST_VERSION: VersionId;
/** @deprecated the scheme tag list; use VERSIONS for what can be built. */
export declare const SUPPORTED: ConfigTag[];
/** The generator parameters of `version` (throws on an unknown one). */
export declare function versionParams(version: string): L1Params;
/** How people see a version: 'PQB'. */
export declare function versionLabel(version: string): string;
export interface Lock {
    config: ConfigTag;
    /** The construction version it was built with: record it, and rebuild with it. */
    version: VersionId;
    realPuzzles: boolean;
    script: Bytes;
    sha256: string;
    /** The raw() output descriptor (BIP385): any wallet or node can watch the vault with it. */
    descriptor: string;
    electrumScripthash: string;
    esploraScripthash: string;
    /** Everything the generator produced: secrets included. Never log or serialise this. */
    detail: L1Result;
}
/** Build a lock, with the real anti-replay puzzles: spending it needs the 2^46 grind.
 *  `opts.version` picks the construction version (default: the latest); a lock that already
 *  exists must be rebuilt with the version it was made with.
 *  `seed === null` uses the frozen research seed, whose secrets are public: for checking only,
 *  never for funding. */
export declare function buildLock(config: ConfigTag, seed: Bytes | null, opts?: {
    allowPublicSeed?: boolean;
    version?: string;
}): Lock;
/** BIP380 descriptor checksum, as Bitcoin Core computes it. */
export declare function descriptorChecksum(desc: string): string;
export declare function descriptor(script: Bytes): string;
