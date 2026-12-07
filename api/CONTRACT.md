# PQVAULT API contract

Base: the Vercel deployment, for example `https://pqvault.fun`.
- JSON in, JSON out. CORS `*`.
- Errors look like `{ "error": "message", "code": "machine_code" }` with an HTTP status.
- Amounts: `sats` are integers; `btc` is a float, for display only.
- `network` is `main` (default) or `testnet4`. These are the only networks with a public miner route for PQB.

Nothing secret ever crosses this API. It carries:
- script hashes, txids and payment signatures;
- work packets (curve points, never scalars);
- grind solutions;
- the finished spend, recorded only, never returned.

---

## GET /api/stats?network=main

The live board. Cached 10 s.

```json
{
  "network": "main",
  "vaults": { "created": 12, "funded": 9, "active": 7, "spent": 2 },
  "btc_locked": 0.8125, "sats_locked": 81250000,
  "withdrawals": { "mined": 2, "in_progress": 1 },
  "gpu_usd_spent": 5.61,
  "pqv_burn": { "burns": 3, "sol_spent": 0.42, "tokens_burned_raw": "18234000000" },
  "quantum_exposed_btc": { "btc": 1920000, "what": "BTC in outputs whose public key is already on chain (early P2PK, P2MS, Taproot)",
    "source": "Glassnode via Cointelegraph, May 20 2026", "url": "https://cointelegraph.com/...", "as_of": "2026-05-20" },
  "latest_vault_txids": [ { "txid": "64 hex", "url": "https://mempool.space/tx/...", "btc": 0.0005, "funded_at": "ISO" } ],
  "worker":   { "at": "ISO", "grinding": "pqv_... or null", "paused": false, "age_sec": 12, "alive": true },
  "backstop": { "at": "ISO", "grinding": null, "paused": false, "age_sec": 300, "alive": false },
  "now": "ISO"
}
```

Field notes:
- `vaults.created` counts every vault a browser registered.
- `funded`, `active`, `spent` and `btc_locked` count only what the worker confirmed on chain: a 4,696-byte PQB output under the registered script hash.
- `quantum_exposed_btc` is a sourced public figure. No free live feed exists, and computing it needs a full UTXO-set scan. Set it with the `EXPOSED_*` env vars on the worker. It may be `null` before the worker first runs.
- `worker` or `backstop` may be `null`. A heartbeat is `alive` when it is 180 s old or less.

## GET /api/vaults?network=main&limit=50

Vaults made through PQVAULT that the chain has seen funded, newest first. `limit` is 1-200. Cached 10 s.

```json
{ "network": "main", "vaults": [ {
  "network": "main", "script_sha256": "64 hex",
  "status": "funding_seen | funded | funded_twice | spent",
  "funding_txid": "64 hex", "funding_vout": 0, "funding_url": "https://mempool.space/tx/...",
  "btc": 0.0005, "sats": 50000, "funded_height": 978901, "funded_at": "ISO",
  "spent_txid": null, "spent_url": null, "spent_at": null, "created_at": "ISO" } ] }
```

## GET /api/vaults?network=main&script_sha256=<64 hex>

One vault, and its withdrawal if it has one. Returns 404 `not_found` for an unknown vault.

```json
{ "vault": { "...as above": "..." }, "job": { "id": "pqv_...", "status": "grinding" } }
```

`job` is `null` when the vault has no withdrawal.

## POST /api/vaults

A browser counts its vault, or reports the funding transaction it handed to Slipstream. The worker confirms everything on chain.

```json
{ "op": "register", "network": "main", "script_sha256": "64 hex", "deposit_address": "bc1q...", "script_bytes": 4696 }
{ "op": "funding",  "network": "main", "script_sha256": "64 hex", "txid": "64 hex" }
```

Response: `{ "ok": true }`.

Errors:
- `bad_vault`: `script_bytes` is not 4696.
- `bad_param`
- `not_found`: a funding report for an unknown or already-funded vault.

## GET /api/quote?network=main&mint=SOL|<token mint>

What one withdrawal costs now. Cached 15 s.

```json
{ "network": "main", "mint": "SOL", "price_usd": 19, "sol_usd": 140.2, "price_lamports": 135520685, "price_sol": 0.135520685,
  "ttl_minutes": 15, "fee_wallet": "base58", "accepting_jobs": true,
  "token": { "usd_price": 0.0002, "estimated_ui_amount": 97850, "note": "..." } }
```

- `token` appears only for a token mint.
- Mainnet uses `SPEND_PRICE_USD` (default 19). testnet4 uses `TESTNET_PRICE_USD` (default 1).
- Returns 503 `no_price` when Jupiter's price API is down.

## POST /api/jobs

Opens a withdrawal.

```json
{ "bundle": { "...SpendBundle from PQVault.exportBundle()": "..." }, "mint": "SOL" }
```

`mint` is `SOL` or a token mint.

Before it opens a withdrawal, the API checks four things:
- the bundle's shape, and that it is self-consistent (template, amounts, fee = ceil(bound × rate));
- the vault is registered;
- the worker saw the vault `funded`, exactly once;
- the bundle spends that exact outpoint.

An unpaid quote for the same vault is replaced. Anything else means one withdrawal per vault, ever.

```json
{ "job_id": "pqv_<24 hex>", "status": "awaiting_payment",
  "quote": { "mint": "SOL", "price_usd": 19, "sol_usd": 140.2, "price_lamports": 135520685, "expires_at": "ISO", "fee_wallet": "base58" } }
```

| Error | Meaning |
|---|---|
| 400 `bad_bundle` | The bundle failed the shape or consistency checks |
| 404 `unknown_vault` | The vault is not registered |
| 409 `not_funded` | The worker has not seen the vault funded exactly once |
| 409 `wrong_outpoint` | The bundle does not spend the vault's confirmed outpoint |
| 409 `job_exists` | The vault already has a withdrawal |
| 503 `paused` | `JOBS_PAUSED=1`, or no fee wallet is set |

## POST /api/pay

```json
{ "job_id": "pqv_...", "payer": "<Solana address>" }
```

Returns the unsigned v0 transaction that pays the job's quote. Phantom signs and sends it with `signAndSendTransaction`.

```json
{ "tx_base64": "...", "last_valid_block_height": 312345678, "price_lamports": 135520685, "fee_wallet": "base58",
  "memo": "pqvault:pqv_...", "swap": null }
```

For a token payment, `swap` is filled in:

```json
{ "in_amount": "123", "min_out_lamports": "135600000", "out_lamports": "139800000", "price_impact_pct": "0.01" }
```

How the transaction is built:
- **SOL:** a transfer of exactly `price_lamports` to the fee wallet, plus a memo `pqvault:<job id>`.
- **Token:** Jupiter's swap (ExactIn) comes first. It is sized so that its *minimum* output covers the price, and it unwraps to SOL. The same transfer and memo follow in the same transaction. Any surplus SOL stays with the payer.

| Error | Meaning |
|---|---|
| 409 `bad_state` | The job is not awaiting payment, or a payment is already recorded |
| 410 `quote_expired` | The quote expired |
| 502 `jupiter` / `no_route` | Jupiter returned an error, or no swap route covers the price |
| 502 `too_large` | The transaction would exceed 1,232 bytes; pay in SOL |

## GET /api/job/:id[?bundle=1]

```json
{ "id": "pqv_...", "network": "main", "script_sha256": "64 hex",
  "status": "awaiting_payment | paid | grinding | solved | signed | submitted | held | mined | failed | expired",
  "destination": "bc1q...", "amount_sats": 45000, "fee_sats": 4755, "fee_rate": 3,
  "funding": { "txid": "64 hex", "vout": 0, "sats": 49755 },
  "quote": { "mint": "SOL", "price_usd": 19, "sol_usd": 140.2, "price_lamports": 135520685, "expires_at": "ISO" },
  "payment": { "signature": "base58", "payer": "base58", "lamports": 135520685, "confirmed_at": "ISO" },
  "grind": { "stages_solved": 2, "stages_total": 3, "gpu_usd": 1.37, "runs": 1, "started_at": "ISO",
    "progress": { "stage": 2, "track": "round1", "gpus": 21, "rate": 98000000000, "coverage": 0.31, "hits": 1200,
                  "expected_solve_s": 410, "spent_usd": 1.37, "cap_usd": 20, "elapsed_s": 640, "kind": "status", "at": "ISO" } },
  "solutions": [ { "stage": 0, "nonce": "4294968974", "variant": 0, "menu_index": 4, "encoding": 1, "ladder": 0, "digest": "301d..." } ],
  "spend": { "txid": "64 hex", "url": "...", "verify": { "ok": true, "error": null, "oracle": "core-linked" },
             "slipstream": { "accepted": true, "message": "..." }, "submitted_at": "ISO", "mined_height": 979012, "mined_at": "ISO" },
  "error": null, "created_at": "ISO", "updated_at": "ISO",
  "bundle": { "...only with ?bundle=1": "..." } }
```

- `payment` is `null` until a signature is recorded. `payment.lamports` and `payment.confirmed_at` are `null` until the worker confirms the payment.
- `grind.progress` is `null` until the grind starts.
- `spend` is `null` until a signed spend is recorded.
- `spend.slipstream` has two shapes. After submission it is `{ "accepted": true, "message": "..." }`. While the job is tracked, it is @pqb/core's `slipstreamState`: `{ "state": "queued", ... }`.
- `bundle` (only with `?bundle=1`) is the public SpendBundle. A browser that only has the backup file can finish the withdrawal from it.

`solutions` are what the browser needs. `PQVault.finishSpend(vault, bundle, solutions)` rebuilds every packet from its own lock and re-derives each solution before it signs.

## POST /api/job/:id

Record the payment:

```json
{ "op": "pay", "signature": "<Solana tx signature>" }
```

- Returns `{ "ok": true }`. The worker then confirms the payment on chain: the fee wallet gained at least `price_lamports`, the memo names the job, and the transaction succeeded.
- 409 `already_paid`: another signature is already recorded.
- 409 `sig_reused`: that signature paid another job.

Record the signed spend:

```json
{ "op": "sign", "tx_hex": "<legacy tx hex>" }
```

- Allowed only while the job is `solved`.
- The spend must spend the vault outpoint, and pay exactly `amount_sats` to the ground destination.
- It returns `{ "ok": true, "txid": "...", "status": "signed" }`.
- Repeating the same bytes is fine.
- 409 `second_witness`: the bytes differ from the first spend recorded. Only the first spend is ever sent.

The worker then runs Bitcoin Core's VerifyScript (pqb's linked oracle; mainnet never sends without it) and submits to MARA Slipstream once.
