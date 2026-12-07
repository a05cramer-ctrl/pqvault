export declare const VAST_API = "https://console.vast.ai/api/v0";
/** vast.ai moved the account listing to v1 in November 2026; v0's answers HTTP 410 there. */
export declare const VAST_API_V1 = "https://console.vast.ai/api/v1";
type Fetch = typeof fetch;
/** The https origin of a relay URL (no `URL` global needed: some sandboxes lack one). */
export declare function relayOrigin(url: string): string;
export declare class Vast {
    private readonly key;
    readonly base: string;
    constructor(key: string, opts?: {
        relay?: string | null;
        fetch?: Fetch;
    });
    private readonly fetchFn;
    get viaRelay(): boolean;
    private call;
    credit(): Promise<number>;
    /** On-demand, verified RTX 4090 offers, cheapest first per GPU. The machine filters are
     *  pqb/vast.py's: a host whose driver is older than CUDA 12.4 cannot run the grinder. */
    offers(maxPricePerGpu?: number, minReliability?: number, limit?: number, minCuda?: number): Promise<VastOffer[]>;
    /** Every instance on the account: the paginated v1 listing, else v0. A missing `instances`
     *  key is an error, never an empty account. */
    instances(): Promise<any[]>;
    instance(id: number): Promise<any | null>;
    /** Rent one offer. Work rides in `env`, the boot script in `onstart`, control in the label. */
    rent(offer: VastOffer, o: {
        image: string;
        onstart: string;
        label: string;
        env?: Record<string, string>;
        diskGb?: number;
    }): Promise<number>;
    /** The instance label, which is also how a box is told to stop (it polls its own instance). */
    setLabel(id: number, label: string): Promise<void>;
    /** The box's stdout since `from`, through vast.ai's log upload. Returns whole lines. */
    logLines(id: number, tail?: number): Promise<string[]>;
    private readonly logSeen;
    private id;
    destroy(id: number): Promise<void>;
}
export interface VastOffer {
    id: number;
    gpus: number;
    dph: number;
    perGpu: number;
    where: string;
}
export {};
