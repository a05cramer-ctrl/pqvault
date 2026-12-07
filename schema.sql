-- PQVAULT database (Neon Postgres). Only PUBLIC data lives here: script hashes, txids, work
-- packets (curve points), grind solutions, finished spends, Solana payment signatures.
-- No seed, mnemonic, preimage or private key of any user is ever stored.

create table if not exists vaults (
  id                    bigserial primary key,
  network               text not null check (network in ('main', 'testnet4')),
  script_sha256         text not null check (script_sha256 ~ '^[0-9a-f]{64}$'),
  deposit_address       text,
  -- created: registered by a browser | funding_seen: in the mempool / at Slipstream
  -- funded: confirmed, one output | funded_twice: paid more than once (warn) | spent
  status                text not null default 'created',
  funding_reported_txid text,
  funding_txid          text,
  funding_vout          int,
  sats                  bigint,
  funded_height         int,
  funded_at             timestamptz,
  spent_txid            text,
  spent_at              timestamptz,
  created_at            timestamptz not null default now(),
  checked_at            timestamptz,
  unique (network, script_sha256)
);
create index if not exists vaults_status on vaults (status, network);

create table if not exists jobs (
  id               text primary key,
  network          text not null,
  script_sha256    text not null,
  -- awaiting_payment -> paid -> grinding -> solved -> signed -> submitted -> mined
  -- side exits: expired (never paid), failed (needs a human), held (Slipstream manual review)
  status           text not null,
  bundle           jsonb not null,
  destination      text not null,
  amount_sats      bigint not null,
  fee_sats         bigint not null,
  fee_rate         numeric not null,
  funding_txid     text not null,
  funding_vout     int not null,
  funding_sats     bigint not null,
  pay_mint         text not null,
  price_usd        numeric not null,
  sol_usd          numeric not null,
  price_lamports   bigint not null,
  quote_expires_at timestamptz not null,
  pay_signature    text unique,
  payer            text,
  paid_lamports    bigint,
  paid_at          timestamptz,
  solutions        jsonb not null default '[]',
  stages_solved    int not null default 0,
  stages_total     int not null default 3,
  progress         jsonb,
  gpu_usd          numeric not null default 0,
  grind_runs       int not null default 0,
  grind_started_at timestamptz,
  spend_hex        text,
  spend_txid       text,
  verify           jsonb,
  slipstream       jsonb,
  submitted_at     timestamptz,
  mined_height     int,
  mined_at         timestamptz,
  error            text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
-- one withdrawal per vault, ever (a second witness is fatal for the post-quantum half); only a
-- job that never got paid may be replaced
create unique index if not exists jobs_one_per_vault on jobs (network, script_sha256) where status <> 'expired';
create index if not exists jobs_status on jobs (status, created_at);

create table if not exists burns (
  id             bigserial primary key,
  spend_lamports bigint not null,
  tokens_raw     text,
  buy_signature  text,
  burn_signature text,
  route          text,
  created_at     timestamptz not null default now()
);

create table if not exists kv (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now()
);
