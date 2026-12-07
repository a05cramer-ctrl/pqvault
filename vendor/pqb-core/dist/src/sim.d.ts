import { Bytes } from './primitives.js';
import { Token } from './tx.js';
export declare class ScriptError extends Error {
}
export declare class Item {
    data: Bytes;
    origin: string;
    taint: boolean;
    constructor(data: Bytes, origin?: string, taint?: boolean);
    copy(taint?: boolean): Item;
}
export declare function scriptnumVal(b: Bytes, maxsize?: number): number;
type MinResolver = (sim: Sim, pc: number, idx: Item, cap: number) => void;
type RollResolver = (sim: Sim, idx: Item) => void;
export declare class Sim {
    tok: Token[];
    resolver: MinResolver | null;
    rollResolver: RollResolver | null;
    st: Item[];
    i: number;
    nops: number;
    peak: number;
    cond: boolean[];
    resolved: Map<string, number>;
    fetches: {
        taint: boolean;
        pos: number;
    }[];
    constructor(tok: Token[], stack: Item[], resolver?: MinResolver | null, rollResolver?: RollResolver | null);
    private pop;
    run(): void;
    step(): void;
    private exec;
}
/** Resolution at an OP_MIN clamp (the gates): probe index -> fetched position on a sandbox. */
export declare function makeResolver(targets: Map<string, Bytes>): MinResolver;
/** Resolution at the OP_ROLL itself (the depth-guarded build has no OP_MIN to hook). */
export declare function makeRollResolver(targets: Map<string, Bytes>): RollResolver;
export {};
