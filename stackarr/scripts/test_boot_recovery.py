"""Offline replay of a login after Docker recovered only its unguarded services."""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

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

    def test_app_swap_and_add_order_come_from_current_compose(self):
        del self.rows['radarr']
        self.rows['alpha-worker'] = row('alpha-worker', depends='z-store:service_healthy:false')
        self.rows['z-store'] = row('z-store', depends='sonarr:service_started:false')
        boot.recover(self.ops, 1000)
        boot.recover(self.ops, 1000)
        starts = [c.args[0] for c in self.ops.start.call_args_list]
        self.assertEqual(starts, [row(n).cid for n in ('database', 'sonarr', 'z-store', 'alpha-worker', 'pulsarr')])
        self.assertIn('z-store', [c.args[0].name for c in self.ops.ready.call_args_list])

    def test_dependency_cycles_never_start_dependents(self):
        self.rows['a'] = row('a', depends='b:service_started:false')
        self.rows['b'] = row('b', depends='a:service_started:false')
        with self.assertRaises(boot.Hold):
            boot.recover(self.ops, 1000)
        self.assertFalse({row('a').cid, row('b').cid} & {c.args[0] for c in self.ops.start.call_args_list})

    def test_sigterm_requires_vm_shutdown_and_an_interrupted_group(self):
        boot_time = 1797345849
        rows = {n: row(n, finished=boot_time + 52) for n in ('stackarr', 'fileflows')}
        item = row('flaresolverr', code=143, finished=boot_time - 13.668)
        rows[item.name] = item
        markers = ('📦 scon | time="12-15 14:43:53" level=info msg="stopping all containers"\n'
                   '📦 scon | time="12-15 14:43:53" level=info msg="stopping container" container=docker\n')
        with tempfile.TemporaryDirectory() as folder, patch.object(Path, 'home', return_value=Path(folder)):
            log = Path(folder) / '.orbstack/log/vmgr.1.log'
            log.parent.mkdir(parents=True)

            def write(text, mtime=boot_time - 12):
                log.write_text(text, encoding='utf-8')
                os.utime(log, (mtime, mtime))

            self.assertNotIn(item, boot.cohort(rows, boot_time))
            write(markers)
            self.assertIn(item, boot.cohort(rows, boot_time))
            self.assertEqual(boot.cohort({'only': item, 'fileflows': rows['fileflows']}, boot_time), [])
            for change in (dict(code=0), dict(code=137), dict(oom=True), dict(restart='always'),
                           dict(finished=boot_time - 17), dict(started=boot_time + 5), dict(phase='created')):
                rows[item.name] = item._replace(**change)
                self.assertNotIn(rows[item.name], boot.cohort(rows, boot_time))
            rows[item.name] = item
            for malformed in (markers.replace('container=docker', 'container=other'),
                              markers.replace('stopping all', 'manual'), markers.replace('14:43', '14:42')):
                write(malformed)
                self.assertNotIn(item, boot.cohort(rows, boot_time))
            write(markers, boot_time - 86400)
            self.assertNotIn(item, boot.cohort(rows, boot_time))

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

    def test_independent_database_readiness_is_retried_only_at_login(self):
        script = boot.SCRIPTS.parent / 'lib/common.sh'
        result = subprocess.run(['bash', '-c', '''
            set -eu
            source "$1"
            stackarr_runtime_is_container() { return 1; }
            load_postgres_runtime_config_through_app() { exit 91; }
            sleep() { :; }
            tries=0
            load_postgres_runtime_config_from_host() { tries=$((tries + 1)); [[ $tries == 3 ]]; }
            export STACKARR_RUN_SOURCE=startup POSTGRES_DEPLOYMENT_MODE=independent
            load_postgres_runtime_config
            [[ $tries == 3 && ${STACKARR_BOOT_DATABASE_READY:-} == true ]] || exit 92
            unset STACKARR_BOOT_DATABASE_READY
            tries=0
            load_postgres_runtime_config_from_host() { tries=$((tries + 1)); return 1; }
            if load_postgres_runtime_config; then exit 93; fi
            [[ $tries == 12 && -z ${STACKARR_BOOT_DATABASE_READY:-} ]]
        ''', 'bash', str(script)], timeout=8, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)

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
                {'services': {name: {'restart': 'no'} for name in ['stackarr', 'sonarr', 'radarr', 'fileflows', 'new-worker']},
                 'x-stackarr-login-services': ['stackarr', 'sonarr', 'radarr']}))
            (root / 'monitor.cjs').write_text(
                'setInterval(() => require(process.env.CONTROL).respond(process.env.STACKARR_STORAGE_POLICY), 20).unref();')
            docker = root / 'docker'
            docker.write_text(f'#!{sys.executable}\n' + r'''
import datetime, json, os, pathlib, re, subprocess, sys
root = pathlib.Path(os.environ['STATE_ROOT'])
boot = int(re.search(r'sec = (\d+)', subprocess.check_output(['/usr/sbin/sysctl','-n','kern.boottime'],text=True))[1])
names = {'1'*64:'stackarr','2'*64:'sonarr','3'*64:'radarr'}
if (root / 'swap').exists():
    names = {'1'*64:'stackarr','4'*64:'fileflows','5'*64:'new-worker','6'*64:'disabled'}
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
            # No change to the login agent. A changed container label alone isn't enrollment.
            (root / 'swap').touch()
            self.assertNotEqual(login().returncode, 0)
            self.assertFalse((root / 'fileflows').exists())
            (compose / 'storage-override.json').write_text(json.dumps(
                {'services': {name: {'restart': 'no'} for name in ['stackarr', 'fileflows', 'new-worker', 'disabled']},
                 'x-stackarr-login-services': ['stackarr', 'fileflows', 'new-worker']}))
            self.assertIn('Recovered 2', login().stdout)
            self.assertTrue((root / 'fileflows').exists() and (root / 'new-worker').exists())
            self.assertFalse((root / 'disabled').exists())
            self.assertIn('Recovered 0', login().stdout)
