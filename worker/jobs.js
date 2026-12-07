// The withdrawal state machine (see schema.sql):
//   awaiting_payment -> paid -> grinding -> solved -> (browser signs) signed -> submitted -> mined
// A finished spend is checked by Bitcoin Core's VerifyScript and sent to MARA Slipstream ONCE;
// afterwards only the same bytes are ever resent. Nothing here can sign for a vault.
import { verifyPayment } from "./payments.js";
import { runGrind, verifySpend } from "./grind.js";
import { slipstreamState } from "./btc.js";

const STAGES = 3;

export async function expireQuotes(q, now = Date.now()) {
  return q(`update jobs set status = 'expired', updated_at = now() where status = 'awaiting_payment' and pay_signature is null
    and quote_expires_at < $1 returning id`, [new Date(now).toISOString()]);
}

export async function checkPayments({ q, conn, cfg, log = () => {} }) {
  const rows = await q(`select * from jobs where status in ('awaiting_payment','expired') and pay_signature is not null order by created_at limit 20`);
  const out = [];
  for (const j of rows) {
    let r;
    try { r = await verifyPayment(conn, j, cfg.feeWallet); } catch (e) { out.push({ id: j.id, error: e.message }); continue; }
    if (r.state === "ok") {
      await q(`update jobs set status = 'paid', paid_lamports = $2, payer = $3, paid_at = now(), error = null, updated_at = now() where id = $1 and status in ('awaiting_payment','expired')`,
        [j.id, r.lamports, r.payer]);
      log(`job ${j.id}: paid ${r.lamports / 1e9} SOL by ${r.payer}`);
    } else if (r.state === "failed") {
      // free the job for a retry with another payment; the signature stays unusable elsewhere
      await q(`update jobs set error = $2, pay_signature = null, updated_at = now() where id = $1`, [j.id, r.reason]);
    } else if (Date.parse(j.updated_at) < Date.now() - 2 * 3600_000) {
      await q(`update jobs set error = 'payment not found on chain after 2 hours', pay_signature = null, updated_at = now() where id = $1`, [j.id]);
    }
    out.push({ id: j.id, ...r });
  }
  return out;
}

/** Before renting anything: the vault output is still there and unspent. */
export async function preflight({ job, chains }) {
  const sp = await chains[job.network].outspend(job.funding_txid, job.funding_vout);
  if (sp === null) return { ok: false, retry: true, why: "funding output not found yet" };
  if (sp.spent) return { ok: false, retry: false, why: `the vault output was already spent by ${sp.txid}` };
  return { ok: true };
}

/** Applies one driver event to the job row. */
export async function applyGrindEvent(q, jobId, base, e) {
  if (e.event === "solved" && e.result?.solution) {
    const s = e.result.solution;
    const sol = { stage: e.stage, nonce: String(s.nonce), variant: s.variant, menu_index: s.menu_index, encoding: s.encoding, ladder: s.ladder, digest: s.digest };
    // a re-pin solves stage 0 again: everything after it is void
    await q(`update jobs set solutions = (select coalesce(jsonb_agg(x), '[]'::jsonb) from jsonb_array_elements(solutions) x where (x->>'stage')::int < $2) || $3::jsonb,
        stages_solved = $2 + 1, updated_at = now() where id = $1`, [jobId, e.stage, JSON.stringify([sol])]);
  } else if (e.event === "progress") {
    const p = { stage: e.stage, track: e.track, gpus: e.gpus, rate: e.rate, coverage: e.coverage, hits: e.hits, expected_solve_s: e.expected_solve_s,
      spent_usd: e.spent_usd, cap_usd: e.cap_usd, elapsed_s: e.elapsed_s, kind: e.kind, at: new Date().toISOString() };
    await q(`update jobs set progress = $2::jsonb, gpu_usd = $3, updated_at = now() where id = $1`, [jobId, JSON.stringify(p), base + Number(e.spent_usd || 0)]);
  } else if (e.event === "plan") {
    await q(`update jobs set progress = $2::jsonb, updated_at = now() where id = $1`, [jobId, JSON.stringify({ kind: "renting", ...e, at: new Date().toISOString() })]);
  }
}

let grinding = null;
export const isGrinding = () => grinding;

/** Grinds the oldest paid job (one at a time). Resolves when that run ends. */
export async function grindNext({ q, chains, cfg, log = () => {}, spawnFn }) {
  if (grinding || cfg.paused) return null;
  const [job] = await q(`select * from jobs where status in ('paid','grinding')
      and (updated_at < now() - ($1 || ' minutes')::interval or status = 'paid' or grind_runs = 0)
      order by paid_at nulls last, created_at limit 1`, [String(cfg.retryMin)]);
  if (!job) return null;
  grinding = job.id;
  try {
    const pf = await preflight({ job, chains });
    if (!pf.ok) {
      if (!pf.retry) await q(`update jobs set status = 'failed', error = $2, updated_at = now() where id = $1`, [job.id, pf.why]);
      else await q(`update jobs set error = $2, updated_at = now() where id = $1`, [job.id, pf.why]);
      return { id: job.id, preflight: pf };
    }
    const base = Number(job.gpu_usd);
    const left = cfg.jobMaxUsd - base;
    if (left < 1) {
      await q(`update jobs set status = 'failed', error = 'GPU budget for this job is used up (raise GRIND_MAX_USD_PER_JOB and set it back to grinding)', updated_at = now() where id = $1`, [job.id]);
      return { id: job.id, budget: true };
    }
    await q(`update jobs set status = 'grinding', grind_runs = grind_runs + 1, grind_started_at = coalesce(grind_started_at, now()), error = null, updated_at = now() where id = $1`, [job.id]);
    log(`job ${job.id}: grinding (run ${job.grind_runs + 1}, up to $${Math.min(cfg.perRunMaxUsd, left).toFixed(2)})`);
    const pending = [];
    const r = await runGrind({ job, cfg, maxUsd: Math.min(cfg.perRunMaxUsd, left), spawnFn,
      onEvent: (e) => { pending.push(applyGrindEvent(q, job.id, base, e).catch((err) => log(`job ${job.id}: ${err.message}`))); } });
    await Promise.all(pending);
    const done = [...r.events].reverse().find((e) => e.event === "done");
    const err = [...r.events].reverse().find((e) => e.event === "error");
    if (done) {
      const spent = base + Number(done.spent_usd || 0);
      const sols = done.solutions ?? [];
      const solved = sols.length === STAGES;
      await q(`update jobs set solutions = $2::jsonb, stages_solved = $3, gpu_usd = $4, status = $5, error = $6, updated_at = now() where id = $1`,
        [job.id, JSON.stringify(sols), sols.length, spent, solved ? "solved" : "grinding", solved ? null : `run ended: ${done.outcome}`]);
      log(`job ${job.id}: ${solved ? "SOLVED" : `stopped (${done.outcome})`}, $${spent.toFixed(2)} of GPU so far`);
    } else {
      await q(`update jobs set error = $2, updated_at = now() where id = $1`, [job.id, (err?.error ?? `driver exited ${r.code}: ${r.stderr.slice(-300)}`).slice(0, 500)]);
      log(`job ${job.id}: driver error ${err?.error ?? r.code}`);
    }
    return { id: job.id, code: r.code, done: done ?? null };
  } finally {
    grinding = null;
  }
}

/** signed -> Core VerifyScript -> Slipstream (once). */
export async function submitSigned({ q, slips, cfg, log = () => {}, spawnFn }) {
  const rows = await q(`select * from jobs where status = 'signed' order by updated_at limit 5`);
  const out = [];
  for (const j of rows) {
    const spk = j.bundle.packets[0].scriptpubkey;
    const v = await verifySpend({ cfg, txHex: j.spend_hex, spkHex: spk, amount: Number(j.funding_sats), spawnFn });
    await q(`update jobs set verify = $2::jsonb, updated_at = now() where id = $1`, [j.id, JSON.stringify(v)]);
    if (v.ok === false) {
      // never published anywhere: a human looks before anything else happens to this vault
      await q(`update jobs set status = 'failed', error = $2 where id = $1`, [j.id, `Bitcoin Core rejected the spend: ${v.error}`]);
      out.push({ id: j.id, verify: v });
      continue;
    }
    if (v.ok === null && j.network === "main") {
      await q(`update jobs set error = $2 where id = $1`, [j.id, `not sent: mainnet needs Bitcoin Core's VerifyScript first (${v.error})`]);
      out.push({ id: j.id, verify: v });
      continue;
    }
    const slip = slips[j.network];
    let floor = null;
    try { floor = await slip.rate(); } catch { /* the submit says it anyway */ }
    const rate = Number(j.fee_sats) / (j.spend_hex.length / 2);
    if (floor !== null && rate < floor) {
      await q(`update jobs set error = $2 where id = $1`, [j.id, `held back: pays ${rate.toFixed(2)} sat/vB, Slipstream wants ${floor} now; it retries`]);
      out.push({ id: j.id, below_floor: { rate, floor } });
      continue;
    }
    let r;
    try { r = await slip.submit(j.spend_hex); } catch (e) {
      await q(`update jobs set error = $2 where id = $1`, [j.id, `Slipstream unreachable: ${e.message}; same bytes retried`]);
      continue;
    }
    if (r.accepted) {
      await q(`update jobs set status = 'submitted', submitted_at = now(), slipstream = $2::jsonb, error = null, updated_at = now() where id = $1`, [j.id, JSON.stringify({ accepted: true, message: r.message })]);
      log(`job ${j.id}: spend ${j.spend_txid} accepted by Slipstream`);
    } else {
      await q(`update jobs set status = 'failed', slipstream = $2::jsonb, error = $3, updated_at = now() where id = $1`,
        [j.id, JSON.stringify({ accepted: false, message: r.message }), `Slipstream refused: ${r.message}. The exact bytes are kept; resend only those (node worker.js resubmit ${j.id}).`]);
    }
    out.push({ id: j.id, submitted: r });
  }
  return out;
}

/** submitted/held -> mined, watching the vault outpoint (the spend's txid is malleable). */
export async function trackSubmitted({ q, chains, slips, log = () => {} }) {
  const rows = await q(`select * from jobs where status in ('submitted','held') order by submitted_at limit 20`);
  for (const j of rows) {
    const sp = await chains[j.network].outspend(j.funding_txid, j.funding_vout).catch(() => null);
    if (sp?.spent && sp.status?.confirmed) {
      await q(`update jobs set status = 'mined', mined_height = $2, mined_at = now(), spend_txid = $3, updated_at = now() where id = $1`, [j.id, sp.status.block_height, sp.txid]);
      await q(`update vaults set status = 'spent', spent_txid = $3, spent_at = now() where network = $1 and script_sha256 = $2`, [j.network, j.script_sha256, sp.txid]);
      log(`job ${j.id}: MINED at ${sp.status.block_height}`);
      continue;
    }
    const st = await slips[j.network].track(j.spend_txid).catch(() => null);
    if (!st) continue;
    const status = st.state === "held" ? "held" : "submitted";
    await q(`update jobs set slipstream = $2::jsonb, status = $3, updated_at = now() where id = $1`, [j.id, JSON.stringify(st), status]);
    if (st.state === "not_found" && Date.parse(j.submitted_at) < Date.now() - 6 * 3600_000) {
      const r = await slips[j.network].submit(j.spend_hex).catch((e) => ({ accepted: false, message: e.message }));
      log(`job ${j.id}: Slipstream lost it; resent the same bytes: ${r.accepted ? "accepted" : r.message}`);
      await q(`update jobs set submitted_at = now() where id = $1`, [j.id]);
    }
  }
}

/** Admin: resend a failed submission's EXACT bytes (never a new witness). */
export async function resubmit({ q, slips, id }) {
  const [j] = await q(`select * from jobs where id = $1`, [id]);
  if (!j?.spend_hex) throw new Error("no recorded spend for that job");
  const r = await slips[j.network].submit(j.spend_hex);
  if (r.accepted) await q(`update jobs set status = 'submitted', submitted_at = now(), slipstream = $2::jsonb, error = null, updated_at = now() where id = $1`, [id, JSON.stringify(r)]);
  return r;
}

export { slipstreamState };
