// MARA Slipstream: the miner-direct route for vault transactions, which relay policy refuses (no
// Core-derived node relays them). Public, unauthenticated API; its CORS policy admits browser
// origins. A port of pqb/broadcast.py `Slipstream`, with exponential backoff.
export const SLIPSTREAM_API = {
    main: 'https://slipstream.mara.com',
    testnet4: 'https://teststream.mara.com',
};
export class Slipstream {
    network;
    fetchFn;
    sleep;
    base;
    constructor(network, fetchFn = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms))) {
        this.network = network;
        this.fetchFn = fetchFn;
        this.sleep = sleep;
        const base = SLIPSTREAM_API[network];
        if (!base)
            throw new Error(`Slipstream runs on mainnet and testnet4, not ${network}`);
        this.base = base;
    }
    async call(method, path, body) {
        let delay = 1000;
        for (let attempt = 0;; attempt++) {
            let res;
            try {
                res = await this.fetchFn(this.base + path, {
                    method, headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                    body: body === undefined ? undefined : JSON.stringify(body),
                });
            }
            catch (e) {
                if (attempt < 3) {
                    await this.sleep(delay);
                    delay *= 2;
                    continue;
                }
                throw new Error(`cannot reach Slipstream (${this.base}): ${e.message}`);
            }
            if ([429, 500, 502, 503, 504].includes(res.status) && attempt < 3) {
                await this.sleep(delay);
                delay *= 2;
                continue;
            }
            if (!res.ok && res.status !== 400)
                throw new Error(`Slipstream ${method} ${path}: HTTP ${res.status}`);
            // an empty body reads as {} (pqb/broadcast.py): a bare 400 is then a refusal, not a crash
            try {
                return JSON.parse((await res.text()) || '{}');
            }
            catch {
                throw new Error(`Slipstream ${method} ${path} did not return JSON`);
            }
        }
    }
    /** The minimum sat/vB Slipstream accepts right now. */
    async rate() {
        const got = await this.call('GET', '/api/rates');
        const r = got?.submit_fee_rate;
        if (typeof r !== 'number' || !(r > 0))
            throw new Error('Slipstream /api/rates returned no submit_fee_rate');
        return r;
    }
    /** Submit a raw transaction. Refusals come back as { accepted: false, message }. */
    async submit(txHex) {
        if (!/^[0-9a-f]+$/i.test(txHex))
            throw new Error('not a raw transaction');
        const got = await this.call('POST', '/api/transactions', { tx_hex: txHex });
        return { accepted: got?.status === 'success', message: String(got?.message ?? '') };
    }
    async status(txid) {
        if (!/^[0-9a-f]{64}$/i.test(txid))
            throw new Error('not a txid');
        return this.call('GET', `/api/transactions/status?tx_id=${txid}`);
    }
    /** Where `txid` stands at MARA: `slipstreamState` of its status. */
    async track(txid) {
        return { ...slipstreamState(await this.status(txid)), txid };
    }
}
/** Classify a Slipstream status reply. Pure; never throws. */
export function slipstreamState(resp) {
    if (resp === null || typeof resp !== 'object' || Array.isArray(resp)) {
        return { state: 'unknown', message: String(resp).slice(0, 200) };
    }
    const r = resp;
    const out = { message: r.message };
    for (const k of ['support_email', 'submission_type', 'is_next_block', 'market_rate',
        'functional_rate', 'last_24h_odds', 'last_7d_odds']) {
        if (r[k] !== undefined && r[k] !== null)
            out[k] = r[k];
    }
    const tx = r.transaction;
    if (tx && typeof tx === 'object' && !Array.isArray(tx)) {
        const st = tx.status && typeof tx.status === 'object' ? tx.status : {};
        for (const k of ['txid', 'fee', 'vsize', 'size', 'weight']) {
            if (tx[k] !== undefined && tx[k] !== null)
                out[k] = tx[k];
        }
        if (st.block_height !== undefined && st.block_height !== null)
            out.block_height = st.block_height;
        if (tx.position && typeof tx.position === 'object' && 'block' in tx.position) {
            out.position_block = tx.position.block;
        }
        const mined = Boolean(st.confirmed) || (st.block_height !== undefined && st.block_height !== null);
        out.state = mined ? 'mined' : 'queued';
    }
    else if (r.is_success === true) {
        out.state = 'held';
    }
    else if (r.is_success === false && String(r.message ?? '').toLowerCase().includes('not found')) {
        out.state = 'not_found';
    }
    else {
        out.state = 'unknown';
    }
    for (const k of Object.keys(out))
        if (out[k] === undefined || out[k] === null)
            delete out[k];
    return out;
}
/** pqb's automatic fee: the higher of Slipstream's floor and `nextBlock`, x1.5, >= 2 sat/vB. */
export function autoFeeRate(slipstreamFloor, nextBlock = null) {
    const base = Math.max(slipstreamFloor ?? 0, nextBlock ?? 0, 0) || 2;
    return Math.max(2, base * 1.5);
}
