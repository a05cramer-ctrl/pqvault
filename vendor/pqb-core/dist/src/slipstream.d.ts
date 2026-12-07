export declare const SLIPSTREAM_API: Record<string, string>;
type Fetch = typeof fetch;
export declare class Slipstream {
    readonly network: string;
    private readonly fetchFn;
    private readonly sleep;
    readonly base: string;
    constructor(network: string, fetchFn?: Fetch, sleep?: (ms: number) => Promise<unknown>);
    private call;
    /** The minimum sat/vB Slipstream accepts right now. */
    rate(): Promise<number>;
    /** Submit a raw transaction. Refusals come back as { accepted: false, message }. */
    submit(txHex: string): Promise<{
        accepted: boolean;
        message: string;
    }>;
    status(txid: string): Promise<unknown>;
    /** Where `txid` stands at MARA: `slipstreamState` of its status. */
    track(txid: string): Promise<SlipstreamState>;
}
/** A /api/transactions/status reply, classified (pqb/broadcast.py `slipstream_state`). `held` is
 * MARA's manual review of large transactions that break relay policy. */
export interface SlipstreamState {
    state: 'held' | 'queued' | 'mined' | 'not_found' | 'unknown';
    message?: string;
    support_email?: string;
    submission_type?: string;
    is_next_block?: boolean;
    market_rate?: number;
    functional_rate?: number;
    last_24h_odds?: string;
    last_7d_odds?: string;
    txid?: string;
    fee?: number;
    vsize?: number;
    size?: number;
    weight?: number;
    block_height?: number;
    position_block?: number;
}
/** Classify a Slipstream status reply. Pure; never throws. */
export declare function slipstreamState(resp: unknown): SlipstreamState;
/** pqb's automatic fee: the higher of Slipstream's floor and `nextBlock`, x1.5, >= 2 sat/vB. */
export declare function autoFeeRate(slipstreamFloor: number | null, nextBlock?: number | null): number;
export {};
