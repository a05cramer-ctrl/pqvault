// Runs grind/pqv_grind.py (Fireblocks pqb's vast.ai fleet, driven from a job's public packets)
// and turns its JSON lines into events. On Windows the driver runs inside WSL (pqb's fleet needs
// Linux: fcntl, ssh ControlMaster), started through GRIND_CMD, which keys.ps1 writes.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { HERE } from "./env.js";

/** C:\Users\me\pq\work\x -> /mnt/c/Users/me/pq/work/x (WSL's view of a Windows path). */
export function toWslPath(p) {
  const m = /^([A-Za-z]):[\\/](.*)$/.exec(p);
  if (!m) return p.replace(/\\/g, "/");
  return `/mnt/${m[1].toLowerCase()}/${m[2].replace(/\\/g, "/")}`;
}

/** Splits a command line into argv: double quotes group, nothing else is special. */
export function splitArgs(s) {
  const out = []; let cur = ""; let q = false; let any = false;
  for (const ch of s) {
    if (ch === '"') { q = !q; any = true; continue; }
    if (!q && /\s/.test(ch)) { if (any || cur) out.push(cur); cur = ""; any = false; continue; }
    cur += ch;
  }
  if (any || cur) out.push(cur);
  return out;
}

export function grindArgv(cfg, sub, vars) {
  const fill = (s) => s.replace(/\{(\w+)\}/g, (_m, k) => String(vars[k] ?? ""));
  if (sub === "verify") {
    if (cfg.verifyCmd) return splitArgs(fill(cfg.verifyCmd));
    return ["python3", "-I", join(HERE, "..", "grind", "pqv_grind.py"), "verify", "--tx", vars.tx, "--spk", vars.spk, "--amount", String(vars.amount)];
  }
  if (cfg.grindCmd) return splitArgs(fill(cfg.grindCmd));
  return ["python3", "-I", join(HERE, "..", "grind", "pqv_grind.py"), "grind", "--job", vars.job, "--max-usd", String(vars.max_usd)];
}

/** Runs argv; every JSON line on stdout goes to onEvent. Resolves { code, events, stderr }. */
export function runJson(argv, { onEvent = () => {}, spawnFn = spawn, env = process.env, input = null } = {}) {
  return new Promise((resolveP) => {
    const child = spawnFn(argv[0], argv.slice(1), { env, windowsHide: true, stdio: [input ? "pipe" : "ignore", "pipe", "pipe"] });
    const events = [];
    let buf = ""; let err = "";
    child.stdout.on("data", (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line.startsWith("{")) continue;
        try { const e = JSON.parse(line); events.push(e); onEvent(e); } catch { /* not ours */ }
      }
    });
    child.stderr.on("data", (d) => { err = (err + d.toString()).slice(-4000); });
    if (input) { child.stdin.write(input); child.stdin.end(); }
    child.on("error", (e) => resolveP({ code: -1, events, stderr: String(e.message) }));
    child.on("close", (code) => resolveP({ code, events, stderr: err }));
  });
}

/** Writes the job's bundle where the driver reads it, then grinds. */
export async function runGrind({ job, cfg, maxUsd, onEvent, spawnFn }) {
  const dir = resolve(cfg.workDir, job.id);
  mkdirSync(dir, { recursive: true });
  const bpath = join(dir, "bundle.json");
  if (!existsSync(bpath)) writeFileSync(bpath, JSON.stringify(job.bundle));
  const jobPath = cfg.grindCmd && process.platform === "win32" ? toWslPath(dir) : dir;
  const argv = grindArgv(cfg, "grind", { job: jobPath, max_usd: maxUsd.toFixed(2) });
  return runJson(argv, { onEvent, spawnFn });
}

/** Bitcoin Core's VerifyScript (pqb's linked oracle) on a finished spend. */
export async function verifySpend({ cfg, txHex, spkHex, amount, spawnFn }) {
  const argv = grindArgv(cfg, "verify", { tx: txHex, spk: spkHex, amount });
  const r = await runJson(argv, { spawnFn });
  const v = [...r.events].reverse().find((e) => e.event === "verify" || e.event === "error");
  if (!v) return { ok: null, error: `verifier did not answer (exit ${r.code}): ${r.stderr.slice(-300)}` };
  return { ok: v.ok ?? null, error: v.error ?? null, oracle: v.oracle ?? null };
}
