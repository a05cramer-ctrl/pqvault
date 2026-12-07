#!/usr/bin/env python3
"""PQVAULT grind driver: grind a withdrawal's PUBLIC work packets on rented GPUs, with no seed.

Fireblocks' `pqb cloud grind` (pqb/fleet.py: vast.ai, SSH, the shipped CUDA binary checked by
hash, queue-based rounds, re-pins, dead-man switches, every hit re-derived locally) is the only
controller that has run a real 2^46 PQB grind. It is written around a local vault: it reads the
vault's lock to make round packets and to check solutions. A PQVAULT job has no vault here, only
the packets the user's browser exported (every field public: curve points, never scalars). So
this driver runs pqb's own `fleet.run` with three stand-ins that need nothing secret:

  next_stage      round packets are the browser's round skeleton re-pinned to the solved nonce
                  and the earlier rounds' picks (exactly what packets_for_lock computes from them)
  write_solution  a solution is checked from the packet alone: grind.evaluate + grind.solves
  stage models    from the packets' geometry (what stage_models reads from a lock)

pqb's own tests patch the same two functions (tests/test_cloud.py) to drive fleet.run.

The browser re-checks every solution from its own lock before it signs anything; this driver's
checks keep a lying GPU box from wasting the job.

    pqv_grind.py grind  --job DIR [--max-usd 20] [--over 50] [--gpus N]
    pqv_grind.py local  --job DIR --partial 2           (CPU, partial solves: tests only)
    pqv_grind.py status --job DIR
    pqv_grind.py verify --tx HEX --spk HEX --amount SATS   (Bitcoin Core's VerifyScript)

DIR holds bundle.json (the browser's SpendBundle); stageN.packet.json / stageN.result.json are
written next to it. Output: one JSON object per line on stdout.
"""
import argparse
import json
import math
import os
import sys
import time

from pqb import fleet as _fleet
from pqb import grind as _grind
from pqb import rules as _rules
from pqb.errors import GrindError, PqbError

MAX_BUNDLE_BYTES = 400_000
INT_KEYS = ('nonce_start', 'nonce_count', 'nonce_space', 'pin_nonce', 'n_in', 'hashtype',
            'tries_per_nonce', 'table_n', 't', 'ladder_levels', 'recovery_points_wanted', 'stage')


def emit(**kw):
    sys.stdout.write(json.dumps(kw, sort_keys=True, default=str) + '\n')
    sys.stdout.flush()


# ---------------------------------------------------------------------------------- packets
def _int(v):
    if v is None or isinstance(v, bool):
        return v
    if isinstance(v, int):
        return v
    if isinstance(v, str) and v.strip().lstrip('-').isdigit():
        return int(v)
    raise GrindError('expected an integer, got %r' % (v,))


def normalize(raw):
    """A packet written by @pqb/core (big integers as strings) as pqb's Python writes it."""
    p = dict(raw)
    for k in INT_KEYS:
        if k in p and p[k] is not None:
            p[k] = _int(p[k])
    if p.get('menu'):
        m = dict(p['menu'])
        for k in ('r', 'r_inv', 'disclosed', 'total'):
            if k in m and m[k] is not None:
                m[k] = _int(m[k])
        p['menu'] = m
    if p.get('fixed_sig'):
        p['fixed_sig'] = {k: _int(v) for k, v in p['fixed_sig'].items()}
    if p.get('kind') == 'pinning':
        p.setdefault('nonce_encoding', _grind.PIN_NONCE_ENCODING)
    else:
        p.setdefault('nonce_encoding', None)
    p.setdefault('note', 'PQVAULT: every field here is public (curve points, never scalars).')
    if p.get('pqb_packet') not in _grind.PACKET_READS:
        raise GrindError('not a pqb work packet: %r' % p.get('pqb_packet'))
    if p.get('contains_no_secret') is not True:
        raise GrindError('packet does not declare contains_no_secret')
    return p


def job_dir(directory):
    """Where a job is ground. With $PQV_JOBS_HOME (set by run.sh in WSL) the bundle is copied to
    the Linux filesystem first: pqb's fleet takes file locks and keeps SSH sockets in its workdir,
    which a Windows drive mounted into WSL does not do reliably."""
    src = os.path.abspath(directory)
    home = os.environ.get('PQV_JOBS_HOME')
    if not home:
        return src
    dst = os.path.join(home, os.path.basename(src.rstrip('/')))
    os.makedirs(dst, exist_ok=True)
    a, b = os.path.join(src, 'bundle.json'), os.path.join(dst, 'bundle.json')
    with open(a, 'rb') as f:
        new = f.read()
    old = open(b, 'rb').read() if os.path.isfile(b) else None
    if old != new:
        if old is not None:
            raise GrindError('%s already holds a different bundle for this job' % dst)
        with open(b, 'wb') as f:
            f.write(new)
    return dst


class Job:
    """The public half of a withdrawal: the packets, and where results go."""

    def __init__(self, directory):
        self.dir = job_dir(directory)
        path = os.path.join(self.dir, 'bundle.json')
        if os.path.getsize(path) > MAX_BUNDLE_BYTES:
            raise GrindError('bundle.json is too large')
        with open(path) as f:
            b = json.load(f)
        if b.get('pqvault_bundle') != 1:
            raise GrindError('not a PQVAULT bundle')
        self.bundle = b
        self.packets = [normalize(p) for p in b['packets']]
        self.R = len(self.packets) - 1
        p0 = self.packets[0]
        if p0['kind'] != 'pinning' or p0['stage'] != 0:
            raise GrindError('stage 0 must be the pinning packet')
        import hashlib
        spk = bytes.fromhex(p0['scriptpubkey'])
        if hashlib.sha256(spk).hexdigest() != p0['script_sha256'] or \
                p0['script_sha256'] != b['script_sha256']:
            raise GrindError('the packets are not for this vault script')
        for i, p in enumerate(self.packets):
            if p['stage'] != i or p['scriptpubkey'] != p0['scriptpubkey']:
                raise GrindError('stage %d packet is out of place' % i)
            if i and (p['kind'] != 'round' or not p.get('round_table')):
                raise GrindError('stage %d must be a round' % i)
            # the SIGHASH_SINGLE filter is decided from the script bytes (rules.packet_filter_needed),
            # never from the packet's own claim
        # the template must spend the funding outpoint the bundle names, to the destination it names
        from test_framework.messages import tx_from_hex
        tx = tx_from_hex(p0['tx_template'])
        f = b['funding']
        if len(tx.vin) != 1 or '%064x' % tx.vin[0].prevout.hash != f['txid'] or \
                tx.vin[0].prevout.n != f['vout']:
            raise GrindError('the template does not spend the vault outpoint')
        if len(tx.vout) != 1 or tx.vout[0].scriptPubKey.hex() != b['dest_script'] or \
                tx.vout[0].nValue != b['amount_sats'] or b['amount_sats'] + b['fee_sats'] != f['value']:
            raise GrindError('the template does not pay what the bundle says')

    def round_packet(self, stage, pin_nonce, prior):
        """packets_for_lock's round `stage` for this pin and these earlier picks, from the
        skeleton (pinned at 0, nothing used) the browser exported."""
        sk = self.packets[stage]
        p0 = self.packets[0]
        r = stage - 1
        raw = dict(sk)
        tx = _grind.template_tx(p0['tx_template'], pin_nonce, p0['n_in'])
        raw['tx_template'] = _grind._unsigned_bytes(tx).hex()
        used = sorted({j for sel in prior[:r] for j in sel})
        live = [j for j in range(len(sk['round_table'])) if j not in used]
        n = math.comb(len(live), sk['t'])
        raw.update(live_slots=live, used_slots=used, table_n=len(live), nonce_start=0,
                   nonce_count=n, nonce_space=n, pin_nonce=pin_nonce)
        return _grind.Packet(raw)


def check_solution(packet, result):
    """A solution, judged from the packet alone (one key recovery, one hash)."""
    sol = result.get('solution') or {}
    if result.get('packet_sha256') not in (None, packet.digest):
        raise GrindError('result is for a different packet')
    d, z = _grind.evaluate(packet, sol['nonce'], sol['variant'], sol['menu_index'],
                           sol['encoding'], sol['ladder'], with_z=True)
    if d is None or d.hex() != sol['digest']:
        raise GrindError('stage %d: the solution does not reproduce' % packet['stage'])
    if not _grind.solves(packet, d, z):
        raise GrindError('stage %d: the digest does not solve the stage' % packet['stage'])
    out = {'stage': packet['stage'], 'nonce': sol['nonce'], 'digest': d.hex()}
    if packet['kind'] == 'round':
        out['selection'] = _grind.round_selection(packet, sol['nonce'])
    return out


def public_plan(job, directory, require_full=True):
    """(pin nonce, selections, solved count) from the stage files, every one re-checked."""
    pin, sel, done = None, [], 0
    for stage in range(job.R + 1):
        ppath, rpath = _grind.stage_files(directory, stage)
        if not (os.path.isfile(ppath) and os.path.isfile(rpath)):
            break
        packet, result = _grind.Packet.load(ppath), _grind.load_result(rpath)
        if not result.get('solution'):
            break
        if stage:
            want = job.round_packet(stage, pin, sel)
            if packet.digest != want.digest:
                break                         # ground against an older pin: re-export
        try:
            out = check_solution(packet, result) if require_full else \
                {'nonce': result['solution']['nonce'],
                 'selection': _grind.round_selection(packet, result['solution']['nonce'])
                 if stage else None}
        except GrindError:
            break
        if stage == 0:
            pin = out['nonce']
        else:
            sel.append(out['selection'])
        done += 1
    return pin, sel, done


def next_stage(job, directory, require_full=True):
    """fleet.next_stage, from public data."""
    pin, sel, done = public_plan(job, directory, require_full)
    if done > job.R:
        return None, None
    ppath, _r = _grind.stage_files(directory, done)
    want = _grind.Packet(job.packets[0]) if done == 0 else job.round_packet(done, pin, sel)
    if not os.path.isfile(ppath) or _grind.Packet.load(ppath).digest != want.digest:
        want.save(ppath)
    return done, _grind.Packet.load(ppath)


def write_solution(run, job, directory, searched, by='the vast.ai fleet'):
    """fleet.write_solution, checked from the packet alone."""
    best = run.checker.best
    path = _grind.stage_files(directory, run.stage)[1]
    result = _grind.write_result(
        path, run.packet, best, int(searched), time.time() - run.started,
        note='found by %s for PQVAULT: %d GPU gate hits at %d bits, every one re-derived'
             % (by, run.checker.checked, run.gate_bits))
    try:
        out = check_solution(run.packet, result)
    except GrindError:
        os.replace(path, path + '.rejected')
        raise
    emit(event='solved', stage=run.stage, result=result)
    return path, out


def stage_models(job, rates=None):
    """fleet.stage_models from the packets' geometry."""
    rates = dict(_fleet.REFERENCE_RATE, **(rates or {}))
    out, used = [], 0
    for p in job.packets:
        if p['kind'] == 'pinning':
            track, space = 'pin', None
        else:
            track = 'round%d' % (p['stage'] - 1)
            space = math.comb(len(p['round_table']) - used, p['t'])
            used += p['t']
        usable = 1.0 if (p['only_33_byte_keys'] or _grind.HYBRID_KEYS_MINEABLE) else 2.0 / 3.0
        out.append(_fleet.StageModel(p['stage'], track, p['tries_per_nonce'], space, p['verify_form'],
                                     rates.get(track, _fleet.REFERENCE_RATE['round1']), usable=usable,
                                     single_filter=_rules.packet_filter_needed(p)))
    return out


def solutions(job, directory):
    """What the browser needs to sign: each solved stage's solution, re-checked."""
    pin, sel, done = public_plan(job, directory)
    out = []
    for stage in range(done):
        r = _grind.load_result(_grind.stage_files(directory, stage)[1])
        s = r['solution']
        out.append({'stage': stage, 'nonce': str(s['nonce']), 'variant': s['variant'],
                    'menu_index': s['menu_index'], 'encoding': s['encoding'], 'ladder': s['ladder'],
                    'digest': s['digest']})
    return out, done


# ---------------------------------------------------------------------------------- commands
class JsonUI:
    def event(self, line):
        emit(event='log', line=line)

    def status(self, line):
        emit(event='status', line=line)

    def progress(self, rec):
        emit(event='progress', **rec)


class _Args:
    """What pqb's cloud helpers read off argparse."""

    def __init__(self, a):
        self.gpus = a.gpus
        self.over = a.over
        self.max_usd = a.max_usd
        self.max_gpus_per_box = 8
        self.min_reliability = 0.95
        self.max_price = None
        self.exclude_countries = None
        self.image = None
        self.gpu = None
        self.grinder = a.grinder
        self.ssh_key = a.ssh_key
        self.spares = None
        self.deadman_minutes = 30
        self.yes = True


def cmd_grind(a):
    from pqb import cloudcli as _cc
    job = Job(a.job)
    stage, packet = next_stage(job, job.dir)
    if stage is None:
        emit(event='done', outcome='already solved')
        return 0
    ca = _Args(a)
    api, _src = _cc._api_quiet()
    src_dir, sources, key = _cc._preflight(api, ca)
    models = stage_models(job)
    cov = _fleet.saved_coverage(job.dir, packet)
    work_h = _fleet.expected_hours(models, stage, cov)
    binary = _cc._grinder_binary(src_dir, sources, ca)
    weights = _cc._weights(models, stage)
    chosen, spare, _allo = _cc._choose(api, ca, weights, work_h)
    if not chosen:
        emit(event='error', error='no usable vast.ai offers right now')
        return 3
    credit = api.credit()
    gpus, dph, _per = _cc._fleet_line(chosen)
    emit(event='plan', stage=stage, work_4090_hours=round(work_h, 2), gpus=round(gpus, 2),
         usd_per_hour=round(dph, 4), cap_usd=a.max_usd, credit_usd=credit,
         binary=getattr(binary, 'sha256', None))
    if credit is not None and credit < min(a.max_usd, 2.0):
        emit(event='error', error='vast.ai credit is $%.2f' % credit)
        return 3
    fl = _fleet.Fleet(api, job.dir, sources, key, JsonUI(), max_usd=a.max_usd, image=ca.image or _fleet.DEFAULT_IMAGE,
                      deadman_s=ca.deadman_minutes * 60, rates=_cc._book(), binary=binary,
                      hosts=_cc._gpus.HostBook(_cc._gpus.default_hosts_path()))
    # only this worker grinds this job; a recent run's leftovers are ours to destroy
    fl.confirm_reap = lambda msg: True
    old_next, old_write = _fleet.next_stage, _fleet.write_solution
    _fleet.next_stage = lambda lock, d: next_stage(job, d)
    _fleet.write_solution = lambda run_, lock, d, searched, by='the vast.ai fleet': write_solution(run_, job, d, searched, by)
    try:
        rep = _fleet.run(fl, job, job.dir, chosen, models, vault=None, spare_offers=spare,
                         refresh=lambda: _cc._offers(api, ca, weights))
    finally:
        _fleet.next_stage, _fleet.write_solution = old_next, old_write
    sols, done = solutions(job, job.dir)
    emit(event='done', outcome=rep.get('outcome'), spent_usd=rep.get('spent_usd'),
         leftover=rep.get('leftover'), repins=rep.get('repins'), solved=done, of=job.R + 1,
         solutions=sols)
    return 0 if done == job.R + 1 and not rep.get('leftover') else 2


def cmd_local(a):
    """CPU search to a PARTIAL solve (a.partial DER bytes): for tests on rehearsal vaults."""
    job = Job(a.job)
    while True:
        stage, packet = next_stage(job, job.dir, require_full=False)
        if stage is None:
            break
        cand, searched, elapsed = _grind.search(packet, target_der_bytes=a.partial,
                                                count=min(packet['nonce_count'], a.max_nonces))
        if cand is None or cand.der_bytes < a.partial:
            emit(event='error', stage=stage, error='no partial solve in range')
            return 2
        res = _grind.write_result(_grind.stage_files(job.dir, stage)[1], packet, cand, searched,
                                  elapsed, note='PARTIAL CPU solve (test only)')
        emit(event='solved', stage=stage, result=res)
    pin, sel, done = public_plan(job, job.dir, require_full=False)
    out = []
    for stage in range(done):
        s = _grind.load_result(_grind.stage_files(job.dir, stage)[1])['solution']
        out.append({'stage': stage, 'nonce': str(s['nonce']), 'variant': s['variant'],
                    'menu_index': s['menu_index'], 'encoding': s['encoding'],
                    'ladder': s['ladder'], 'digest': s['digest']})
    emit(event='done', outcome='partial', solved=done, of=job.R + 1, solutions=out)
    return 0


def cmd_status(a):
    job = Job(a.job)
    sols, done = solutions(job, job.dir)
    emit(event='status', solved=done, of=job.R + 1, solutions=sols)
    return 0


def cmd_verify(a):
    """Bitcoin Core's own VerifyScript (pqb's linked oracle) at consensus flags, on the spend."""
    from pqb import oracle as _oracle
    o = _oracle.active()
    if not o.can_verify_script:
        emit(event='verify', ok=None, error='no linked Core oracle on this machine')
        return 3
    job = {'cmd': 'verify', 'tx': a.tx, 'nIn': 0,
           'spent': [{'amount': int(a.amount), 'spk': a.spk}], 'flags': _oracle.CONSENSUS_FLAGS}
    r = o.verify_job(job)
    emit(event='verify', ok=bool(r.get('ok')), error=r.get('error'), oracle='core-linked')
    return 0 if r.get('ok') else 1


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    sub = ap.add_subparsers(dest='cmd', required=True)
    g = sub.add_parser('grind')
    g.add_argument('--job', required=True)
    g.add_argument('--max-usd', type=float, default=20.0)
    g.add_argument('--over', type=float, default=50.0)
    g.add_argument('--gpus', type=float, default=None)
    g.add_argument('--grinder', default=None)
    g.add_argument('--ssh-key', default=None)
    loc = sub.add_parser('local')
    loc.add_argument('--job', required=True)
    loc.add_argument('--partial', type=int, default=2)
    loc.add_argument('--max-nonces', type=int, default=2_000_000)
    st = sub.add_parser('status')
    st.add_argument('--job', required=True)
    v = sub.add_parser('verify')
    v.add_argument('--tx', required=True)
    v.add_argument('--spk', required=True)
    v.add_argument('--amount', required=True)
    a = ap.parse_args(argv)
    try:
        return {'grind': cmd_grind, 'local': cmd_local, 'status': cmd_status, 'verify': cmd_verify}[a.cmd](a)
    except (PqbError, GrindError) as e:
        emit(event='error', error=str(e))
        return 1


if __name__ == '__main__':
    sys.exit(main())
