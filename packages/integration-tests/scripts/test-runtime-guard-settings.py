#!/usr/bin/env python3
"""Runtime guard settings and CLI contracts using isolated state and synthetic APIs."""
import contextlib
import io
import json
import os
from pathlib import Path
import runpy
import subprocess
import tempfile
import unittest
from unittest.mock import patch

STACKARR = Path(__file__).resolve().parents[3] / 'stackarr'


class GuardSettingsTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        self.env = {'HOME': str(self.root), 'PATH': os.environ['PATH']}

    def test_prowlarr_indexer_preserves_manual_profile_and_adds_required_proxy_tag(self):
        schema = [{'name': 'Example', 'definitionName': 'example', 'protocol': 'torrent'}]
        existing = dict(schema[0], id=1, appProfileId=29, enable=False, tags=[12])
        schema_file, current_file = self.root / 'schema.json', self.root / 'current.json'
        schema_file.write_text(json.dumps(schema))
        current_file.write_text(json.dumps([existing]))
        action, key, payload = self.run_shell_function('build_prowlarr_indexer_payload',
            'build_prowlarr_indexer_payload Example 1 7 "$1" "$2"', schema_file, current_file).splitlines()
        self.assertEqual((action, key), ('update', '1'))
        self.assertEqual(json.loads(payload), dict(existing, tags=[7, 12]))
        current_file.write_text('[]')
        action, _, payload = self.run_shell_function('build_prowlarr_indexer_payload',
            'build_prowlarr_indexer_payload Example 1 7 "$1" "$2"', schema_file, current_file).splitlines()
        self.assertEqual(action, 'create')
        self.assertEqual(json.loads(payload)['appProfileId'], 1)
        self.assertTrue(json.loads(payload)['enable'])

    def run_shell_function(self, name, body, *args):
        # Source only this function; the rest of configure.sh is an installer.
        code = (STACKARR / 'scripts/configure.sh').read_text()
        function = name + '() {' + code.split('\n' + name + '() {', 1)[1].split('\n}\n', 1)[0] + '\n}\n'
        return subprocess.check_output(['bash', '-euc', function + body, 'fixture', *args],
                                       env=self.env, text=True, timeout=20)

    def test_prowlarr_reconciles_connection_without_changing_sync_policy(self):
        managed = {'name': 'Sonarr', 'implementation': 'Sonarr', 'syncLevel': 'fullSync', 'tags': [], 'fields': [
            {'name': 'apiKey', 'value': 'replacement'}, {'name': 'baseUrl', 'value': 'http://sonarr:8989'},
            {'name': 'prowlarrUrl', 'value': 'http://prowlarr:9696'}, {'name': 'syncCategories', 'value': [5000]}]}
        saved = json.loads(json.dumps(managed))
        saved.update(id=7, syncLevel='addOnly', tags=[19])
        saved['fields'][0]['value'] = 'old'
        saved['fields'][-1]['value'] = [5030]
        fixture = self.root / 'apps.json'
        fixture.write_text(json.dumps([saved]))
        invoke = '''
          curl() { cat "$FIXTURE"; }
          warn() { printf 'unchanged\n'; }
          api_put_json() { printf 'PUT %s\n%s\n' "$2" "$4"; }
          api_post_json() { printf 'POST %s\n%s\n' "$2" "$4"; }
          FIXTURE="$1"
          ensure_prowlarr_application label /applications /applications /applications key Sonarr "$2"
        '''
        action, payload = self.run_shell_function('ensure_prowlarr_application', invoke, fixture,
                                                  json.dumps(managed)).splitlines()
        self.assertEqual(action, 'PUT /applications/7')
        saved['fields'][0]['value'] = 'replacement'
        self.assertEqual(json.loads(payload), saved)
        fixture.write_text(json.dumps([saved]))
        self.assertEqual(self.run_shell_function('ensure_prowlarr_application', invoke, fixture,
                                                 json.dumps(managed)).strip(), 'unchanged')
        fixture.write_text('[]')
        action, payload = self.run_shell_function('ensure_prowlarr_application', invoke, fixture,
                                                  json.dumps(managed)).splitlines()
        self.assertEqual(action, 'POST /applications')
        self.assertEqual(json.loads(payload), managed)
        fixture.write_text('{}')
        with self.assertRaises(subprocess.CalledProcessError):
            self.run_shell_function('ensure_prowlarr_application', invoke, fixture, json.dumps(managed))

    def test_cleanuparr_setup_never_writes_operator_queue_rules(self):
        with patch.dict(os.environ, {**self.env, 'APP_ROOT': str(self.root), 'SONARR_API_KEY': 'fixture'}, clear=True):
            configure = runpy.run_path(str(STACKARR / 'scripts/cleanuparr-configure.py'))['main']
            writes = []

            def request(method, path, payload=None, **_):
                if path == '/api/auth/status':
                    return 200, {'setupCompleted': True}
                if path == '/api/auth/login':
                    return 200, {'accessToken': 'fixture'}
                if method == 'GET':
                    return 200, [{'id': 'existing', 'name': {'sonarr': 'Sonarr', 'download_client': 'Transmission'}.get(path.rsplit('/', 1)[-1], '')}]
                writes.append((method, path))
                return 200, None

            with patch.dict(configure.__globals__, request=request), contextlib.redirect_stdout(io.StringIO()):
                configure()
            self.assertEqual(writes, [
                ('PUT', '/api/configuration/download_client/existing'),
                ('PUT', '/api/configuration/sonarr/instances/existing'),
                ('PUT', '/api/configuration/malware_blocker'),
            ])

    def test_privacy_cli_checks_a_single_owner_without_changing_runtime(self):
        fake_bin = self.root / 'bin'
        fake_bin.mkdir()
        docker = fake_bin / 'docker'
        docker.write_text('''#!/bin/bash
set -eu
id=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
app=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
case "$1" in
  ps)
    [[ " $* " == *'label=com.docker.compose.project=guard-test '* && " $* " == *'label=com.docker.compose.oneoff=False '* ]] || exit 90
    case "$*" in
      *'provider=warp')
        case "$MODE" in
          duplicate) printf '%s\\n%s\\n' "$id" "$app" ;;
          none) ;;
          *) echo "$id" ;;
        esac ;;
      *'service=transmission') echo "$app" ;;
      *'service=prowlarr') printf '%064d' 0 | tr 0 c; echo ;;
      *'service=flaresolverr') printf '%064d' 0 | tr 0 d; echo ;;
      *) exit 91 ;;
    esac ;;
  inspect)
    if [[ ${!#} == "$id" ]]; then
      health=healthy; [[ $MODE != unhealthy ]] || health=unhealthy
      printf '%s guard-test warp warp warp true %s\\n' "$id" "$health"
    else
      case "${!#}" in b*) service=transmission ;; c*) service=prowlarr ;; d*) service=flaresolverr ;; *) exit 93 ;; esac
      [[ $MODE != stale ]] || id=eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee
      printf '%s guard-test %s true container:%s\\n' "${!#}" "$service" "$id"
    fi ;;
  *) exit 92 ;;
esac
''')
        docker.chmod(0o755)
        state = self.root / 'state/privacy'
        state.mkdir(parents=True)
        (state / 'managed').touch()
        env = {**self.env, 'APP_ROOT': str(self.root), 'STATE_ROOT': str(state.parent),
               'PATH': f'{fake_bin}:{self.env["PATH"]}', 'PRIVACY_PROVIDER': 'warp',
               'STACKARR_COMPOSE_PROJECT_NAME': 'guard-test', 'ENABLE_FLARESOLVERR': 'true'}
        cli = [str(STACKARR / 'bin/stackarr'), 'privacy', 'check']
        for mode, status, expected in [('ok', 0, 'selected apps attached'), ('duplicate', 1, 'exactly one'),
                                       ('unhealthy', 1, 'not healthy'), ('stale', 1, 'Not attached:'),
                                       ('none', 1, 'Cannot find the installed')]:
            with self.subTest(mode=mode):
                result = subprocess.run(cli, env={**env, 'MODE': mode}, text=True, capture_output=True, timeout=20)
                self.assertEqual(result.returncode, status, result.stdout + result.stderr)
                self.assertIn(expected, result.stdout + result.stderr)


if __name__ == '__main__':
    unittest.main()
