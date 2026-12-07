"""Tests for pqv_grind.py against Fireblocks pqb itself (run with the venv that has pqb installed):

    PQB_SRC=/path/to/pqb/pqb python -m unittest grind/test_pqv_grind.py -v

1. the browser's packets (from @pqb/core) are the packets pqb's Python makes for the same vault;
2. round packets re-pinned from the browser's skeletons equal pqb's packets_for_lock;
3. stage models from packets equal pqb's stage_models(lock);
4. pqb's own fleet.run (fake vast.ai + fake boxes from pqb's tests) solves every stage through
   this driver's public stand-ins and destroys every box;
5. end to end on a rehearsal (elided-puzzle) vault: browser bundle -> CPU partial solves here ->
   browser finishSpend -> Bitcoin Core's VerifyScript (pqb's linked sxlab) accepts the spend.
"""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(HERE, '..', 'web')
FIXTURE = os.path.join(WEB, 'dist-node', 'test', 'fixture.js')
sys.path.insert(0, HERE)
import pqv_grind as D  # noqa: E402

from pqb import fleet, grind  # noqa: E402
from pqb.lock import Lock  # noqa: E402

SEED = bytes(range(100, 132))
PIN = 123456789012345
SEL0 = [1, 5, 9, 20, 33, 47, 60, 99]


def node(*args):
    return json.loads(subprocess.run(['node', FIXTURE, *args], check=True, capture_output=True,
                                     text=True, cwd=WEB).stdout)


def bundle_dir(kind, seed=SEED):
    d = tempfile.mkdtemp(prefix='pqv-')
    info = node('bundle', d, kind, seed.hex(), '2')
    return d, info


class TestPackets(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir, cls.info = bundle_dir('real')
        cls.job = D.Job(cls.dir)
        cls.lock = Lock.new('PQB', seed=SEED)

    def test_same_script(self):
        self.assertEqual(self.lock.sha256, self.info['script_sha256'])

    def _same(self, mine, theirs, skip=('note',)):
        for k in theirs:
            if k in skip:
                continue
            self.assertIn(k, mine, k)
            self.assertEqual(mine[k], theirs[k], 'field %s differs' % k)

    def test_pinning_packet_matches_pqb(self):
        theirs = grind.packets_for_lock(self.lock, self.info['template'])[0].raw
        self._same(self.job.packets[0], theirs)

    def test_round_packets_match_packets_for_lock(self):
        theirs = {p['stage']: p.raw for p in grind.packets_for_lock(
            self.lock, self.info['template'], pin_nonce=PIN, prior_selections=[SEL0])}
        self._same(self.job.round_packet(1, PIN, []).raw, theirs[1])
        self._same(self.job.round_packet(2, PIN, [SEL0]).raw, theirs[2])
        for st in (1, 2):
            mine = self.job.round_packet(st, PIN, [SEL0][:st - 1]).raw
            self.assertEqual(set(mine), set(theirs[st]))         # same fields; only `note` text differs

    def test_stage_models_match(self):
        a, b = D.stage_models(self.job), fleet.stage_models(self.lock)
        self.assertEqual(len(a), len(b))
        for x, y in zip(a, b):
            self.assertEqual((x.track, x.space, x.tries_per_z, x.single_filter), (y.track, y.space, y.tries_per_z, y.single_filter))
            self.assertAlmostEqual(x.unit_h, y.unit_h)
        self.assertAlmostEqual(fleet.expected_hours(a), fleet.expected_hours(b))

    def test_tampered_bundle_is_refused(self):
        with open(os.path.join(self.dir, 'bundle.json')) as f:
            b = json.load(f)
        d = tempfile.mkdtemp()
        b['amount_sats'] += 1
        with open(os.path.join(d, 'bundle.json'), 'w') as f:
            json.dump(b, f)
        with self.assertRaises(D.GrindError):
            D.Job(d)


class TestFleetRun(unittest.TestCase):
    """pqb's own fleet.run, with pqb's own fakes, through this driver's stand-ins."""

    def test_spend_mode_through_public_stand_ins(self):
        tests = os.path.join(os.environ.get('PQB_SRC', ''), 'tests')
        if not os.path.isfile(os.path.join(tests, 'test_cloud.py')):
            self.skipTest('set PQB_SRC to pqb/ of a Fireblocks pqb checkout')
        sys.path.insert(0, tests)
        import test_cloud as T
        T.setUpModule()
        d, _info = bundle_dir('real')
        job = D.Job(d)
        api, tr, clock = T.FakeVast(), T.Transports(), T.Clock()
        fl = T.make_fleet(d, api, tr, clock, max_usd=5.0)

        def solves(packet, digest, z):
            return digest[0] == 0x30 and digest[1] < 0x10

        base = fleet.StageRun

        class Registered(base):                               # the fake boxes look runs up by problem
            def __init__(self, *a, **k):
                super().__init__(*a, **k)
                T.RUNS[self.txt] = self

        written = []
        real_write = D.write_solution

        def spy(run_, job_, d_, searched, by='x'):
            written.append(run_.stage)
            return real_write(run_, job_, d_, searched, by)

        with mock.patch.object(fleet, 'StageRun', Registered), \
                mock.patch.object(fleet, 'next_stage', lambda lock, dd: D.next_stage(job, dd)), \
                mock.patch.object(fleet, 'write_solution', lambda r, lock, dd, s, by='x': spy(r, job, dd, s, by)), \
                mock.patch.object(grind, 'solves', solves), \
                mock.patch.object(grind, 'parse_strict_der', lambda dg: (1, 1) if solves(None, dg, 0) else None):
            rep = fleet.run(fl, job, d, [T.offer(0), T.offer(1)], D.stage_models(job), poll_s=15)
            sols, done = D.solutions(job, d)
        self.assertEqual(rep['outcome'], 'solved')
        self.assertEqual(written, [0, 1, 2])
        self.assertEqual(done, 3)
        self.assertEqual([s['stage'] for s in sols], [0, 1, 2])
        self.assertEqual(api.live, {})                         # every box destroyed


class TestEndToEndRehearsal(unittest.TestCase):
    def test_browser_bundle_cpu_partial_browser_sign_core_accepts(self):
        seed = bytes(range(7, 39))
        d, _info = bundle_dir('rehearsal', seed)
        out = subprocess.run([sys.executable, os.path.join(HERE, 'pqv_grind.py'), 'local', '--job', d,
                              '--partial', '2'], capture_output=True, text=True)
        lines = [json.loads(x) for x in out.stdout.splitlines() if x.strip()]
        done = lines[-1]
        self.assertEqual(done['event'], 'done', out.stdout + out.stderr)
        self.assertEqual(done['solved'], 3)
        with open(os.path.join(d, 'solutions.json'), 'w') as f:
            json.dump(done['solutions'], f)
        s = node('finish', d, 'rehearsal', seed.hex())
        self.assertLessEqual(s['vsize'], 1600)
        v = subprocess.run([sys.executable, os.path.join(HERE, 'pqv_grind.py'), 'verify', '--tx', s['hex'],
                            '--spk', s['spk'], '--amount', str(s['funding_value'])], capture_output=True, text=True)
        r = json.loads(v.stdout.strip().splitlines()[-1])
        if r['ok'] is None:
            self.skipTest('no linked Core oracle here')
        self.assertTrue(r['ok'], r)
        # and a byte changed in the witness is refused by Core
        bad = s['hex'][:200] + ('00' if s['hex'][200:202] != '00' else '01') + s['hex'][202:]
        v = subprocess.run([sys.executable, os.path.join(HERE, 'pqv_grind.py'), 'verify', '--tx', bad,
                            '--spk', s['spk'], '--amount', str(s['funding_value'])], capture_output=True, text=True)
        self.assertFalse(json.loads(v.stdout.strip().splitlines()[-1])['ok'])


if __name__ == '__main__':
    unittest.main()
