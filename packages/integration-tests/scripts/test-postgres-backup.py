#!/usr/bin/env python3
"""Public backup policy and scheduling contracts; no database/network needed."""
import importlib.util
from contextlib import contextmanager
from pathlib import Path
import json
import fcntl
import os
import sys
import tempfile
import types
import unittest
from datetime import datetime, timezone, timedelta
from unittest.mock import MagicMock, Mock, patch
import uuid


spec = importlib.util.spec_from_file_location('postgres_backup', Path(__file__).parents[3] / 'stackarr/scripts/postgres-backup.py')
assert spec and spec.loader
backup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backup)

class PolicyTests(unittest.TestCase):
    def test_success_is_bound_to_target_not_only_schedule(self):
        env = dict(STACKARR_PG_BACKUP_ENABLED='true', STACKARR_PG_BACKUP_URL='postgresql://fixture:synthetic@backup.example/recovery')
        now = datetime(2025, 1, 1, 12, tzinfo=timezone.utc)
        status = dict(lastSuccess=now.isoformat(), targetIdentity=backup.target_identity(env))
        self.assertFalse(backup.due(env, status, now))
        self.assertTrue(backup.due(dict(env, STACKARR_PG_BACKUP_URL='postgresql://fixture:synthetic@other.example/recovery'), status, now))
        self.assertEqual(backup.matching_status(dict(env, STACKARR_PG_BACKUP_URL='postgresql://fixture:synthetic@other.example/recovery'), status), {})

    def test_abandoned_running_cache_is_not_an_active_job(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            (root/'status.json').write_text(json.dumps({'state': 'running', 'lastAttempt': '2025-01-01T00:00:00+00:00'}))
            self.assertEqual(backup.read_status(root)['state'], 'failed')
            with (root/'active.lock').open('w') as lock:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                self.assertEqual(backup.read_status(root)['state'], 'running')

    def test_target_url_requires_safe_direct_verified_tls(self):
        result = backup.target_parameters('postgresql://backup:p%40ss@backup.example/recovery?sslmode=require&channel_binding=require')
        self.assertEqual(result['password'], 'p@ss')
        self.assertEqual(result['sslmode'], 'verify-full')
        for url in ['postgres://a:b@host/db?options=-csearch_path%3Devil', 'postgres://a:b@host/db?sslmode=disable',
                    'postgres://a:b@host/db?sslmode=require&sslmode=require', 'postgres://a:b@host/db#secret',
                    'postgres://a:b@host-pooler.example/db', 'postgres://a:b@host/db%0a',
                    'postgres://a:b@host/db?host=source', 'postgres://a:b@host/db%2Fx', 'postgres://a:%zz@host/db']:
            with self.subTest(url=url), self.assertRaises(backup.BackupError) as error:
                backup.target_parameters(url)
            self.assertNotIn(url, str(error.exception))

    def test_schedule_daily_weekly_dst_and_retry_catchup(self):
        at = lambda value: datetime.fromisoformat(value.replace('Z', '+00:00'))
        env = dict(STACKARR_PG_BACKUP_ENABLED='true', STACKARR_PG_BACKUP_TIMEZONE='America/New_York',
                   STACKARR_PG_BACKUP_SCHEDULE='daily', STACKARR_PG_BACKUP_TIME='02:30')
        self.assertEqual(backup.schedule(env, at('2025-03-09T12:00:00Z')),
                         (at('2025-03-08T07:30:00Z'), at('2025-03-10T06:30:00Z')))
        env['STACKARR_PG_BACKUP_TIME'] = '01:30'
        self.assertEqual(backup.schedule(env, at('2025-11-02T06:45:00Z'))[0], at('2025-11-02T05:30:00Z'))
        env.update(STACKARR_PG_BACKUP_SCHEDULE='weekly', STACKARR_PG_BACKUP_WEEKDAY='Sun', STACKARR_PG_BACKUP_TIME='03:00')
        self.assertEqual(backup.schedule(env, at('2025-03-10T12:00:00Z')),
                         (at('2025-03-09T07:00:00Z'), at('2025-03-16T07:00:00Z')))
        env.update(STACKARR_PG_BACKUP_SCHEDULE='daily', STACKARR_PG_BACKUP_TIME='03:00')
        now = at('2025-03-12T12:00:00Z')
        self.assertTrue(backup.due(env, {'lastSuccess': '2025-03-09T07:00:00+00:00'}, now))
        self.assertFalse(backup.due(env, {'lastSuccess': '2025-03-09T07:00:00+00:00',
                                          'lastAttempt': '2025-03-12T11:30:00+00:00'}, now))
        self.assertTrue(backup.due(env, {'lastSuccess': '2025-03-09T07:00:00+00:00',
                                         'lastAttempt': '2025-03-12T10:59:59+00:00'}, now))
        env['STACKARR_PG_BACKUP_ENABLED'] = 'false'
        self.assertFalse(backup.due(env, {}, now))

    def test_malicious_manifest_rejected_without_leaking_values(self):
        source = {'databases': [{'name': 'postgres'}]}
        artifacts = [dict(file='globals.sql', database=None, bytes=10, sha256='a'*64),
                     dict(file='database-0000.dump', database='postgres', bytes=20, sha256='b'*64)]
        manifest = dict(format=1, generation=str(uuid.uuid4()), source=source, artifacts=artifacts)
        backup.validate_manifest(manifest)
        for change in [dict(format=2), dict(generation='not-a-uuid-secret'),
                       dict(artifacts=[artifacts[0], dict(artifacts[1], file='../secret')]),
                       dict(artifacts=[artifacts[0], dict(artifacts[1], sha256='secret')]),
                       dict(artifacts=[artifacts[0], dict(artifacts[1], database='other')])]:
            with self.subTest(change=change), self.assertRaises(backup.BackupError) as caught:
                backup.validate_manifest(dict(manifest, **change))
            self.assertEqual(str(caught.exception), 'Remote recovery manifest is invalid.')

class TargetReadinessTests(unittest.TestCase):
    class OperationalError(Exception):
        pass

    def test_neon_timeout_retries_with_bounded_backoff_and_restores_environment(self):
        failure = self.OperationalError('timeout expired: private diagnostic')
        connection = Mock()
        attempts = iter([failure, self.OperationalError('compute is starting'), connection])
        def next_connection(**_kwargs):
            value = next(attempts)
            if isinstance(value, Exception):
                raise value
            return value

        connect = Mock(side_effect=next_connection)
        driver = types.SimpleNamespace(connect=connect, OperationalError=self.OperationalError)
        with patch.dict(sys.modules, {'psycopg2': driver}), patch.object(backup.time, 'sleep') as sleep:
            with patch.dict(os.environ, {'PGHOST': 'ignored'}):
                with backup.target('postgresql://fixture:password@region.neon.tech/recovery') as result:
                    self.assertIs(result, connection)
                    self.assertNotIn('PGHOST', os.environ)
                self.assertEqual(os.environ['PGHOST'], 'ignored')
        self.assertEqual(connect.call_count, 3)
        self.assertEqual([call.kwargs['host'] for call in connect.call_args_list], ['region.neon.tech'] * 3)
        sleep.assert_any_call(5)
        sleep.assert_any_call(10)
        self.assertEqual(sleep.call_count, 2)
        connection.close.assert_called_once()

    def test_non_neon_and_nontransient_fail_without_retry_or_secret_output(self):
        for host, message in [('backup.example', 'timeout expired'),
                              ('evilneon.tech', 'compute is starting'),
                              ('region.neon.tech.evil.example', 'timed out'),
                              ('region.neon.tech', 'authentication failed')]:
            with self.subTest(host=host, message=message):
                driver = types.SimpleNamespace(connect=Mock(side_effect=self.OperationalError(message + ' private')),
                                               OperationalError=self.OperationalError)
                with patch.dict(sys.modules, {'psycopg2': driver}), patch.object(backup.time, 'sleep') as sleep:
                    with patch.dict(os.environ, {'PGHOST': 'ignored'}):
                        with self.assertRaises(self.OperationalError):
                            with backup.target(f'postgresql://fixture:password@{host}/recovery'):
                                pass
                        self.assertEqual(os.environ['PGHOST'], 'ignored')
                driver.connect.assert_called_once()
                sleep.assert_not_called()

    def test_neon_transient_exhaustion_has_no_unbounded_retry(self):
        driver = types.SimpleNamespace(connect=Mock(side_effect=self.OperationalError('is starting up')),
                                       OperationalError=self.OperationalError)
        with patch.dict(sys.modules, {'psycopg2': driver}), patch.object(backup.time, 'sleep') as sleep:
            with self.assertRaises(self.OperationalError):
                with backup.target('postgresql://fixture:password@region.neon.tech/recovery'):
                    pass
        self.assertEqual(driver.connect.call_count, 3)
        self.assertEqual([call.args for call in sleep.call_args_list], [(5,), (10,)])

    def test_neon_readiness_precedes_inventory_but_other_hosts_keep_original_order(self):
        for host, expected in [('region.neon.tech', ['connect', 'select', 'rollback', 'inventory', 'preflight']),
                               ('backup.example', ['inventory', 'connect', 'preflight'])]:
            with self.subTest(host=host), tempfile.TemporaryDirectory() as root:
                events = []
                connection = MagicMock()
                cursor = connection.cursor.return_value.__enter__.return_value
                cursor.execute.side_effect = lambda sql: events.append('select')
                connection.rollback.side_effect = lambda: events.append('rollback')
                inventory = {'databases': [{'name': 'fixture', 'schemas': [], 'extensions': []}]}
                source = Mock()
                source.inventory.side_effect = lambda: events.append('inventory') or inventory

                @contextmanager
                def fake_target(raw):
                    events.append('connect')
                    yield connection

                def fake_preflight(conn, data):
                    self.assertIs(conn, connection)
                    self.assertIs(data, inventory)
                    events.append('preflight')
                    return {}

                env = {'STATE_ROOT': str(Path(root).resolve()), 'STACKARR_PG_BACKUP_SOURCE_CONTAINER': 'fixture',
                       'STACKARR_PG_BACKUP_URL': f'postgresql://fixture:password@{host}/recovery'}
                with patch.dict(os.environ, env, clear=True), patch.object(sys, 'argv', ['postgres-backup.py', 'test']), \
                     patch.object(backup, 'Source', return_value=source), patch.object(backup, 'target', fake_target), \
                     patch.object(backup, 'preflight', fake_preflight), patch('builtins.print'):
                    backup.main()
                self.assertEqual(events, expected)
                self.assertEqual(cursor.execute.call_count, 1 if host.endswith('.neon.tech') else 0)
                self.assertEqual(connection.rollback.call_count, 1 if host.endswith('.neon.tech') else 0)

    def test_readiness_failure_does_not_inventory_source_or_echo_driver_detail(self):
        with tempfile.TemporaryDirectory() as root:
            source = Mock()
            secret = 'private-driver-detail'
            driver = types.SimpleNamespace(connect=Mock(side_effect=self.OperationalError('timeout expired ' + secret)),
                                           OperationalError=self.OperationalError)
            env = {'STATE_ROOT': str(Path(root).resolve()), 'STACKARR_PG_BACKUP_SOURCE_CONTAINER': 'fixture',
                   'STACKARR_PG_BACKUP_URL': 'postgresql://fixture:password@region.neon.tech/recovery'}
            with patch.dict(os.environ, env, clear=True), patch.dict(sys.modules, {'psycopg2': driver}), \
                 patch.object(sys, 'argv', ['postgres-backup.py', 'test']), patch.object(backup, 'Source', return_value=source), \
                 patch.object(backup.time, 'sleep'):
                with self.assertRaises(backup.BackupError) as caught:
                    backup.main()
            source.inventory.assert_not_called()
            self.assertEqual(driver.connect.call_count, 3)
            status = json.loads((Path(root) / 'postgres-backup' / 'status.json').read_text())
            self.assertEqual(status['state'], 'failed')
            self.assertEqual(status['lastError'], str(caught.exception))
            self.assertNotIn(secret, json.dumps(status))
            self.assertNotIn('password', json.dumps(status))


if __name__ == '__main__':
    unittest.main()
