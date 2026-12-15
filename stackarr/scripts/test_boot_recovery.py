"""Offline replay of a login after Docker recovered only its unguarded services."""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock

spec = importlib.util.spec_from_file_location('boot_recovery', Path(__file__).with_name('boot_recovery.py'))
assert spec is not None and spec.loader is not None
boot = importlib.util.module_from_spec(spec)
spec.loader.exec_module(boot)


def row(name, **changes):
    return boot.Container(name, name.encode().hex().ljust(64, '0'), 'exited', 255, False, 'no',
                          500, 1066, '', 'sample_default', '', '', {}, ())._replace(**changes)


class Recovery(unittest.TestCase):
    def setUp(self):
        self.rows = {name: row(name) for name in ('database', 'sonarr', 'radarr', 'pulsarr')}
        for name in ('stackarr', 'homeassistant'):
            self.rows[name] = row(name, phase='running', code=0, restart='unless-stopped', started=1072)
        self.ops = Mock()
        self.ops.inventory.side_effect = lambda: self.rows.copy()
        self.ops.start.side_effect = self.start
        self.ops.ready.side_effect = lambda r: self.rows[r.name].phase == 'running'
        self.ops.provider = 'off'

    def start(self, cid):
        item = next(r for r in self.rows.values() if r.cid == cid)
        self.assertEqual(item.phase, 'exited')
        self.rows[item.name] = item._replace(phase='running', started=1100, code=0)

    def test_only_interrupted_services_in_dependency_order_once(self):
        boot.recover(self.ops, 1000)
        boot.recover(self.ops, 1000)
        calls = [c.args[0] for c in self.ops.start.call_args_list]
        self.assertEqual(len(calls), 4)
        self.assertEqual(calls[0], row('database').cid)
        self.assertEqual(calls[-1], row('pulsarr').cid)
        self.assertTrue(all(r.phase == 'running' for r in self.rows.values()))
        self.assertGreaterEqual(self.ops.proof.call_count, len(calls))

    def test_clean_manual_or_monitor_stop_not_silently_successful(self):
        self.rows['radarr'] = row('radarr', code=0)
        with self.assertRaisesRegex(boot.Hold, 'preserved stopped services: radarr'):
            boot.recover(self.ops, 1000)
        self.assertEqual(self.rows['radarr'].phase, 'exited')

    def test_one_failure_is_not_a_reboot(self):
        for change in (dict(code=1), dict(code=137), dict(oom=True), dict(restart='always'),
                       dict(phase='created'), dict(started=1000), dict(finished=990), dict(finished=2100)):
            self.assertEqual(boot.cohort({'a': row('a'), 'b': row('b', **change)}, 1000), [])
        with self.assertRaises(boot.Hold):
            boot.cohort({'a': row('a'), 'b': row('b', finished=1090)}, 1000)

    def test_no_containers_initially_running(self):
        self.rows = {name: row(name) for name in self.rows}
        boot.recover(self.ops, 1000)
        self.assertEqual(self.ops.start.call_count, len(self.rows))

    def test_storage_lost_between_starts(self):
        self.ops.proof.side_effect = [None, None, boot.Hold('disk missing')]
        with self.assertRaisesRegex(boot.Hold, 'disk missing'):
            boot.recover(self.ops, 1000)
        self.ops.start.assert_called_once_with(row('database').cid)

    def test_changed_generation_before_start(self):
        self.ops.inventory.side_effect = [self.rows, dict(self.rows, radarr=row('radarr', cid='a'*64))]
        with self.assertRaisesRegex(boot.Hold, 'generation'):
            boot.recover(self.ops, 1000)
        self.ops.start.assert_not_called()

    def test_unready_postgres_blocks_dependents(self):
        self.ops.ready.side_effect = lambda r: False
        with self.assertRaisesRegex(boot.Hold, 'database not ready'):
            boot.recover(self.ops, 1000)
        self.ops.start.assert_called_once_with(row('database').cid)

    def enable_warp(self):
        self.ops.provider = 'warp'
        self.rows['warp'] = row('warp', gateway='warp')
        for name in ('transmission', 'prowlarr', 'flaresolverr'):
            self.rows[name] = row(name, network='container:' + self.rows['warp'].cid,
                                  depends='warp:service_healthy:false')

    def test_protected_workloads_after_gateway(self):
        self.enable_warp()
        boot.recover(self.ops, 1000)
        calls = [c.args[0] for c in self.ops.start.call_args_list]
        for name in ('transmission', 'prowlarr', 'flaresolverr'):
            self.assertLess(calls.index(row('warp').cid), calls.index(row(name).cid))
        self.ops.verify_returns.assert_called_once()

    def test_refuse_stale_or_unhealthy_gateway(self):
        self.enable_warp()
        self.rows['prowlarr'] = row('prowlarr')
        with self.assertRaisesRegex(boot.Hold, 'attachment'):
            boot.recover(self.ops, 1000)
        self.ops.start.assert_called_once_with(row('database').cid)
        self.enable_warp()
        self.ops.verify_gateway.side_effect = boot.Hold('VPN offline')
        with self.assertRaisesRegex(boot.Hold, 'VPN offline'):
            boot.recover(self.ops, 1000)
        for name in ('transmission', 'prowlarr', 'flaresolverr'):
            self.assertEqual(self.rows[name].phase, 'exited')

    def test_pulsarr_retry_only_after_this_runs_plugin_timeout(self):
        def fail_once(cid):
            self.start(cid)
            if cid == row('pulsarr').cid and not self.ops.backoff.called:
                self.rows['pulsarr'] = row('pulsarr', started=1100, finished=1120, code=1)
        self.ops.start.side_effect = fail_once
        self.ops.plugin_timeout.return_value = True
        boot.recover(self.ops, 1000)
        self.ops.backoff.assert_called_once()
        self.assertEqual(self.rows['pulsarr'].phase, 'running')

    def test_docker_timestamp_precision(self):
        self.assertAlmostEqual(boot.timestamp('1970-01-01T00:17:46.234567891Z'), 1066.234567)
        self.assertEqual(boot.timestamp('1970-01-01T00:17:46Z'), 1066)
        self.assertEqual(boot.timestamp('0001-01-01T00:00:00Z'), 0)

    def test_login_agent_replays_interrupted_project_under_lock(self):
        if sys.platform != 'darwin':
            self.skipTest('macOS LaunchAgent')
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            compose = root / 'compose'
            compose.mkdir()
            policy = root / 'storage-policy.json'
            policy.write_text(json.dumps({'version': 1, 'project': 'sample', 'roots': []}))
            (root / 'storage-enrollment.json').write_text(json.dumps(
                {'version': 1, 'project': 'sample', 'phase': 'ready'}))
            (root / 'storage-bridge').mkdir()
            (compose / 'storage-override.json').write_text(json.dumps(
                {'services': {name: {'restart': 'no'} for name in ['stackarr', 'sonarr', 'radarr']}}))
            (root / 'monitor.cjs').write_text(
                'setInterval(() => require(process.env.CONTROL).respond(process.env.STACKARR_STORAGE_POLICY), 20).unref();')
            docker = root / 'docker'
            docker.write_text(f'#!{sys.executable}\n' + r'''
import datetime, json, os, pathlib, re, subprocess, sys
root = pathlib.Path(os.environ['STATE_ROOT'])
boot = int(re.search(r'sec = (\d+)', subprocess.check_output(['/usr/sbin/sysctl','-n','kern.boottime'],text=True))[1])
names = {'1'*64:'stackarr','2'*64:'sonarr','3'*64:'radarr'}
def date(seconds):
    return datetime.datetime.fromtimestamp(seconds,datetime.timezone.utc).isoformat().replace('+00:00','Z')
if sys.argv[1]=='ps':
    print(*names,sep='\n')
elif sys.argv[1]=='inspect':
    for cid,name in names.items():
        up = name=='stackarr' or (root / name).exists()
        print(json.dumps([cid,'running' if up else 'exited',0 if up else 255,False,date(boot-600),date(boot+60),
                          'no','sample_default',[],{},'sample',name,'False',str(root/'compose'),'d'*64,'','','']))
elif sys.argv[1]=='start':
    (root / names[sys.argv[2]]).touch(exist_ok=False)
else:
    sys.exit(2)
''')
            docker.chmod(0o700)
            env = dict(PATH=f'{root}:{os.environ["PATH"]}', STATE_ROOT=str(root), STACKARR_STORAGE_POLICY=str(policy),
                       STACKARR_RUN_SOURCE='startup', STACKARR_COMPOSE_PROJECT_DIR=str(compose),
                       COMPOSE_PROJECT_NAME='sample', CONTROL=str(boot.SCRIPTS / 'storage-control.cjs'),
                       NODE_OPTIONS='--require="' + str(root / 'monitor.cjs') + '"')
            def login():
                return subprocess.run(['bash', str(boot.SCRIPTS / 'startup-existing.sh')],
                                      env=env, timeout=30, capture_output=True, text=True)
            env['COMPOSE_PROJECT_NAME'] = 'foreign'
            self.assertNotEqual(login().returncode, 0)
            self.assertFalse((root / 'sonarr').exists())
            env['COMPOSE_PROJECT_NAME'] = 'sample'
            result = login()
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn('Recovered 2', result.stdout)
            self.assertFalse((root / 'stackarr').exists())
            self.assertIn('Recovered 0', login().stdout)
