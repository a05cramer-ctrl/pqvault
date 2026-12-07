import { ConfigTag, Lock } from '../src/lock.js';
import { Bytes } from '../src/primitives.js';
export declare function rehearsalLock(config: ConfigTag, seed: Bytes | null, version?: string): Lock;
/** A vector's lock: real or rehearsal, as the Python reference recorded it. */
export declare function lockOfKind(config: ConfigTag, seed: Bytes | null, real: boolean, version?: string): Lock;
