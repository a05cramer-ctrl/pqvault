import { Packet, Problem, HitChecker } from './grind.js';
import { Vast, VastOffer } from './vast.js';
/** A box must boot an image that already contains the compiled grinder at `GRINDER_PATH`: the
 *  CUDA sources are 114 KB, far over vast.ai's 32 KB `env` limit, so they cannot ride along.
 *  There is no default, on purpose: a plain CUDA image would rent cards that can do nothing. */
export declare const GRINDER_PATH = "/opt/pq/grind";
/** vast.ai's limits, as measured. */
export declare const LIMITS: {
    envBytes: number;
    onstartBytes: number;
    labelChars: number;
};
/** Bytes -> base64, with or without Node's Buffer. */
export declare function toBase64(b: Uint8Array): string;
/** The boot script. Small on purpose: everything variable arrives in `env`. */
export declare function bootScript(o: {
    deadmanSeconds: number;
    deadline: number;
    gpus: number;
}): string;
export interface FleetOptions {
    gpus: number;
    maxUsd: number;
    /** a Docker image with the grinder built in, at GRINDER_PATH. Required: see GRINDER_PATH. */
    image: string;
    deadmanSeconds?: number;
    /** told before anything is rented; returning false stops */
    confirm?: (plan: FleetPlan) => Promise<boolean>;
    onProgress?: (p: FleetProgress) => void;
    shouldStop?: () => boolean;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
}
export interface FleetPlan {
    offers: VastOffer[];
    gpus: number;
    dollarsPerHour: number;
    perGpuHour: number;
    capUsd: number;
    credit: number;
}
export interface FleetProgress {
    kind: 'renting' | 'booting' | 'grinding' | 'solved' | 'stopped';
    stage: number;
    boxes: number;
    gpus: number;
    hits: number;
    checked: number;
    spentUsd: number;
    capUsd: number;
    elapsedS: number;
    bestDerBytes: number;
}
/** One stage, ground on rented cards and checked here. Resolves with the solved hit, or null if
 *  it was stopped or hit the cap first. Every box is destroyed before this returns, always. */
export declare class Fleet {
    private readonly vast;
    private readonly o;
    private boxes;
    /** what the boxes already destroyed cost: they leave `boxes`, their bill does not */
    private spentDone;
    private readonly now;
    private readonly sleep;
    constructor(vast: Vast, o: FleetOptions);
    /** Dollars spent so far: the boxes destroyed, plus the ones still running. */
    spentUsd(): number;
    private cost;
    plan(): Promise<FleetPlan>;
    /** Grind one stage. Destroys every box before returning, on any path. */
    grindStage(packet: Packet, prob?: Problem): Promise<{
        checker: HitChecker;
        solved: boolean;
        stoppedBecause: string | null;
    }>;
    private report;
    /** Destroy every box, and say so only when vast.ai confirms none is left. */
    destroyAll(): Promise<{
        destroyed: number[];
        leftover: number[];
    }>;
}
