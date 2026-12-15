"""Exercise the real Cloudflare CLI against a local API, never the live provider."""
import http.server
import json
import os
import pathlib
import subprocess
import tempfile
import threading
import unittest
from urllib.parse import urlsplit

HERE = pathlib.Path(__file__).resolve().parent


class API(http.server.BaseHTTPRequestHandler):
    state: dict = {}

    def log_message(self, *_args):
        pass

    def reply(self, result):
        payload = json.dumps({'success': True, 'result': result}).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def handle_request(self):
        state = self.state
        method = self.command
        path = urlsplit(self.path).path
        state['calls'].append((method, path))
        if method == 'GET' and path.endswith('/zones'):
            return self.reply([{'id': 'zone-1', 'name': 'example.test', 'account': {'id': 'account-1'}}])
        if method == 'GET' and path.endswith('/configurations'):
            return self.reply({'config': state['config']})
        if method == 'PUT' and path.endswith('/configurations'):
            state['config'] = json.loads(self.rfile.read(int(self.headers['Content-Length'])))['config']
            return self.reply({'config': state['config']})
        if method == 'POST' and path.endswith('/dns_records'):
            body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            state['dns'] = {'id': 'dns-1', **body}
            return self.reply(state['dns'])
        if method == 'GET' and path.endswith('/dns_records'):
            return self.reply([state['dns']] if state['dns'] else [])
        if path.endswith('/dns_records/dns-1') and method == 'DELETE':
            if state.get('deny_dns_delete'):
                self.send_response(403)
                self.end_headers()
                return
            state['dns'] = None
            return self.reply({})
        if path.endswith('/access/apps') and method == 'GET':
            return self.reply([state['app']] if state['app'] else [])
        if path.endswith('/access/apps/app-1'):
            if method == 'DELETE':
                if not state.get('ignore_app_delete'):
                    state['app'] = None
                return self.reply({})
            return self.reply(state['app'])
        raise AssertionError((method, path))

    do_GET = handle_request
    do_PUT = handle_request
    do_POST = handle_request
    do_DELETE = handle_request


class CloudflareCliTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = pathlib.Path(self.temp.name)
        self.state_root = root / 'app/state'
        self.state_root.mkdir(parents=True)
        rule = {'hostname': 'owned.example.test', 'service': 'http://127.0.0.1:7777', 'originRequest': {}}
        self.state = {
            'config': {'ingress': [rule, {'hostname': 'external.example.test', 'service': 'http://manual:8000'}, {'service': 'http_status:404'}], 'warp-routing': {'enabled': True}},
            'dns': {'id': 'dns-1', 'name': 'owned.example.test', 'type': 'CNAME', 'content': 'tunnel-1.cfargotunnel.com'},
            'app': {'id': 'app-1', 'name': 'Stackarr App', 'domain': 'owned.example.test', 'type': 'self_hosted', 'policies': [{'id': 'policy-1'}]},
            'calls': [],
        }
        (self.state_root / 'cloudflare-route-ownership.json').write_text(json.dumps([{
            'account_id': 'account-1', 'tunnel_id': 'tunnel-1', 'zone_id': 'zone-1',
            'hostname': 'owned.example.test', 'ingress': rule, 'dns_id': 'dns-1',
            'dns_snapshot': self.state['dns'],
            'app_id': 'app-1', 'app_name': 'Stackarr App', 'policy_ids': ['policy-1'],
        }]))
        API.state = self.state
        self.server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), API)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.env = dict(os.environ, HOME=str(root / 'home'), APP_ROOT=str(root / 'app'),
                        CONFIG_ROOT=str(root / 'app/config'), STATE_ROOT=str(self.state_root),
                        STACKARR_DATABASE_FILE=str(root / 'missing.db'), STACKARR_RUNTIME='native',
                        CLOUDFLARE_API_TOKEN='test-token', CLOUDFLARE_TUNNEL_ROUTES='[]',
                        STACKARR_CLOUDFLARE_API_BASE=f'http://127.0.0.1:{self.server.server_port}/client/v4')

    def cli(self, *args):
        return subprocess.run(['bash', str(HERE / 'cloudflare.sh'), *(args or ('routes', 'apply'))],
                              env=self.env, capture_output=True, text=True, timeout=20)

    def test_disabled_service_prunes_owned_route_without_cloudflared_binary(self):
        self.env['CLOUDFLARE_TUNNEL_ROUTES'] = json.dumps([
            {'hostname': 'owned.example.test', 'service': 'stackarr', 'access': True},
            {'hostname': 'external.example.test', 'service': 'seerr', 'access': True},
        ])
        result = self.cli('routes', 'prune-disabled', 'stackarr')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIsNone(self.state['app'])
        self.assertIsNone(self.state['dns'])
        self.assertEqual(self.state['config']['ingress'][0]['hostname'], 'external.example.test')

    def test_disabled_service_api_failure_leaves_protection_and_journal(self):
        self.env['CLOUDFLARE_TUNNEL_ROUTES'] = json.dumps([{'hostname': 'owned.example.test', 'service': 'stackarr'}])
        self.state['deny_dns_delete'] = True
        result = self.cli('routes', 'prune-disabled', 'stackarr')
        self.assertNotEqual(result.returncode, 0)
        self.assertIsNotNone(self.state['app'])
        self.assertTrue(json.loads((self.state_root / 'cloudflare-route-ownership.json').read_text()))

    def test_common_disable_hook_calls_host_cli_before_container_removal(self):
        self.env['CLOUDFLARE_TUNNEL_ROUTES'] = json.dumps([{'hostname': 'owned.example.test', 'service': 'stackarr'}])
        self.env['STACKARR_REPO_ROOT'] = str(HERE.parent.parent)
        script = f'''source "{HERE.parent / 'lib/common.sh'}"
load_env
stackarr_compose() {{ printf 'removed\\n' >> "$STATE_ROOT/container-events"; }}
prune_disabled_service_cloudflare_route stackarr
stackarr_compose rm stackarr
'''
        result = subprocess.run(['bash', '-c', script], env=self.env, capture_output=True, text=True, timeout=20)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIsNone(self.state['app'])
        self.assertIsNone(self.state['dns'])
        self.assertEqual((self.state_root / 'container-events').read_text().strip(), 'removed')

    def test_disabled_service_missing_api_token_does_not_claim_cleanup(self):
        self.env['CLOUDFLARE_TUNNEL_ROUTES'] = json.dumps([{'hostname': 'owned.example.test', 'service': 'stackarr'}])
        self.env['CLOUDFLARE_API_TOKEN'] = ''
        result = self.cli('routes', 'prune-disabled', 'stackarr')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('API token required', result.stderr + result.stdout)
        self.assertIsNotNone(self.state['app'])
        self.assertEqual(len(self.state['config']['ingress']), 3)

    def test_disabled_external_service_fails_without_mutation(self):
        self.env['CLOUDFLARE_TUNNEL_ROUTES'] = json.dumps([{'hostname': 'external.example.test', 'service': 'seerr'}])
        result = self.cli('routes', 'prune-disabled', 'seerr')
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(len(self.state['config']['ingress']), 3)
        self.assertIsNotNone(self.state['app'])

    def test_remove_route_preserves_external_ingress_and_tunnel(self):
        result = self.cli()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.state['config']['ingress'], [
            {'hostname': 'external.example.test', 'service': 'http://manual:8000'}, {'service': 'http_status:404'}])
        self.assertEqual(self.state['config']['warp-routing'], {'enabled': True})
        self.assertIsNone(self.state['dns'])
        self.assertIsNone(self.state['app'])
        self.assertFalse(any('/cfd_tunnel/tunnel-1' == path and method == 'DELETE' for method, path in self.state['calls']))
        self.assertEqual(json.loads((self.state_root / 'cloudflare-route-ownership.json').read_text()), [])
        self.assertEqual(self.cli().returncode, 0)

    def test_malformed_routes_never_trigger_cleanup(self):
        self.env['CLOUDFLARE_TUNNEL_ROUTES'] = '{broken'
        result = self.cli()
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(any(method in ('PUT', 'DELETE') for method, _ in self.state['calls']))
        self.assertIsNotNone(self.state['app'])

    def test_manual_policy_edit_fails_closed(self):
        self.state['app']['policies'].append({'id': 'external-policy'})
        result = self.cli()
        self.assertNotEqual(result.returncode, 0)
        self.assertIsNotNone(self.state['dns'])
        self.assertEqual(len(self.state['config']['ingress']), 3)
        self.assertFalse(any(method in ('PUT', 'DELETE') for method, _ in self.state['calls']))

    def test_apply_new_route_does_not_touch_external_ingress(self):
        self.state['config']['ingress'].pop(0)
        self.state['dns'] = None
        self.state['app'] = None
        (self.state_root / 'cloudflare-route-ownership.json').write_text('[]')
        self.env.update(CLOUDFLARE_TUNNEL_ROUTES=json.dumps([{'hostname': 'owned.example.test', 'service': 'stackarr', 'access': False}]),
                        CLOUDFLARE_ACCOUNT_ID='account-1', CLOUDFLARED_TUNNEL_ID='tunnel-1')
        result = self.cli()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.state['config']['warp-routing'], {'enabled': True})
        self.assertEqual(self.state['config']['ingress'][0], {'hostname': 'external.example.test', 'service': 'http://manual:8000'})
        self.assertEqual(self.state['dns']['id'], 'dns-1')
        entry = json.loads((self.state_root / 'cloudflare-route-ownership.json').read_text())[0]
        self.assertEqual(entry['dns_id'], 'dns-1')
        self.assertNotIn('app_id', entry)

    def test_public_toggle_holds_existing_access_app_without_mutation(self):
        self.env.update(CLOUDFLARE_TUNNEL_ROUTES=json.dumps([{'hostname': 'owned.example.test', 'service': 'stackarr', 'access': False}]),
                        CLOUDFLARE_ACCOUNT_ID='account-1', CLOUDFLARED_TUNNEL_ID='tunnel-1')
        result = self.cli()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('refusing public toggle', result.stdout + result.stderr)
        self.assertIsNotNone(self.state['app'])
        self.assertIsNotNone(self.state['dns'])
        self.assertEqual(len(self.state['config']['ingress']), 3)
        self.assertEqual(json.loads((self.state_root / 'cloudflare-route-ownership.json').read_text())[0]['app_id'], 'app-1')
        self.assertFalse(any(method in ('PUT', 'DELETE') for method, _ in self.state['calls']))

    def test_public_toggle_keeps_journal_when_app_delete_not_observed(self):
        self.env.update(CLOUDFLARE_TUNNEL_ROUTES=json.dumps([{'hostname': 'owned.example.test', 'service': 'stackarr', 'access': False}]),
                        CLOUDFLARE_ACCOUNT_ID='account-1', CLOUDFLARED_TUNNEL_ID='tunnel-1')
        self.state['ignore_app_delete'] = True
        result = self.cli()
        self.assertNotEqual(result.returncode, 0)
        self.assertIsNotNone(self.state['app'])
        self.assertIsNotNone(self.state['dns'])
        self.assertEqual(len(self.state['config']['ingress']), 3)
        self.assertEqual(json.loads((self.state_root / 'cloudflare-route-ownership.json').read_text())[0]['app_id'], 'app-1')

    def test_metadata_only_dns_edit_holds_before_route_mutation(self):
        self.state['dns']['proxied'] = False
        result = self.cli()
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(any(method in ('PUT', 'DELETE') for method, _ in self.state['calls']))
        self.assertIsNotNone(self.state['app'])

    def test_partial_dns_error_retains_journal_for_retry(self):
        # Ingress is gone, but DNS is still published and Access stays intact.
        self.state['deny_dns_delete'] = True
        first = self.cli()
        self.assertNotEqual(first.returncode, 0)
        self.assertIsNotNone(self.state['dns'])
        self.assertIsNotNone(self.state['app'])
        entry = json.loads((self.state_root / 'cloudflare-route-ownership.json').read_text())[0]
        self.assertTrue(entry['ingress_done'])
        self.assertFalse(entry.get('app_done', False))
        self.assertFalse(any(method == 'DELETE' and '/access/apps/' in path for method, path in self.state['calls']))
        self.state['deny_dns_delete'] = False
        self.assertEqual(self.cli().returncode, 0)
        self.assertIsNone(self.state['dns'])


if __name__ == '__main__':
    unittest.main()
