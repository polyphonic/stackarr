"""Offline contract tests; no account credentials or network access."""
import importlib.util
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('privacy_cloudflare', Path(__file__).with_name('privacy_cloudflare.py'))
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

APP_ID = '11111111-1111-1111-1111-111111111111'
TOKEN_ID = '22222222-2222-2222-2222-222222222222'
POLICY_ID = '33333333-3333-3333-3333-333333333333'
PREVIOUS_ID = '44444444-4444-4444-4444-444444444444'
APP = {'id': APP_ID, 'type': 'warp', 'name': 'WARP', 'domain': 'team.cloudflareaccess.com',
       'allowed_idps': [], 'session_duration': '24h', 'auto_redirect_to_identity': False,
       'policies': []}


class FakeAPI:
    def __init__(self, previous=False, broad=False):
        self.app = dict(APP, policies=[])
        self.token = None
        self.policy = None
        self.writes = []
        self.previous = previous
        self.broad = broad
        if previous:
            self.app['policies'] = [dict(self.previous_policy(), precedence=1)]

    def previous_policy(self):
        return {'id': PREVIOUS_ID, 'name': 'existing', 'reusable': True,
                'decision': 'allow', 'include': [{'email': {'email': 'example@example.invalid'}}]}

    def pages(self, path):
        if path == '/access/apps':
            return [dict(self.app)]
        if path == '/access/service_tokens':
            return [dict(self.token)] if self.token else []
        if path == '/access/policies':
            return [dict(self.policy)] if self.policy else []
        raise AssertionError(path)

    def get(self, path):
        if path == '/access/organizations':
            return {'auth_domain': 'team.cloudflareaccess.com'}
        if path == '/access/apps/' + APP_ID:
            if self.broad:
                return dict(self.app, policies=[{'id': PREVIOUS_ID, 'decision': 'non_identity',
                                                  'include': [{'any_valid_service_token': {}}]}])
            return dict(self.app, policies=[dict(p) for p in self.app['policies']])
        if path == '/devices/policies':
            return []
        if path == '/access/policies/' + PREVIOUS_ID:
            return self.previous_policy()
        if path == '/access/policies/' + POLICY_ID:
            return dict(self.policy)
        if path == '/access/service_tokens/' + TOKEN_ID:
            return dict(self.token)
        raise AssertionError(path)

    def request(self, method, path, body=None):
        self.writes.append((method, path, body))
        if method == 'POST' and path == '/access/service_tokens':
            self.token = {'id': TOKEN_ID, 'name': body['name'], 'enabled': True,
                          'duration': body['duration'], 'client_id': 'client-id',
                          'expires_at': '2099-01-01T00:00:00Z'}
            return {'result': dict(self.token, client_secret='test-secret')}
        if method == 'POST' and path == '/access/policies':
            self.policy = dict(body, id=POLICY_ID, reusable=True)
            return {'result': dict(self.policy)}
        if method == 'PUT' and path == '/access/apps/' + APP_ID:
            self.app['policies'] = ([dict(self.previous_policy(), precedence=1)] if self.previous else []) + [
                dict(self.policy, precedence=body['policies'][-1]['precedence'])]
            return {'result': dict(self.app)}
        raise AssertionError((method, path))


class ProvisionTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve() / 'state'
        self.root.mkdir(mode=0o700)

    def test_check_only_reads_and_creates_no_directory(self):
        api = FakeAPI()
        self.assertEqual(len(mod.inventory(api, 'stackarr')), 5)
        self.assertFalse((self.root / 'privacy').exists())
        self.assertEqual(api.writes, [])

    def test_ensure_creates_reusable_policy_and_private_file_then_reuses(self):
        api = FakeAPI(previous=True)
        self.assertIn('provisioned', mod.ensure(api, 'stackarr', self.root))
        path = self.root / 'privacy' / 'warp' / 'mdm.xml'
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(path.parent.stat().st_mode & 0o777, 0o700)
        self.assertIn('test-secret', path.read_text())
        self.assertEqual(api.writes[1][2]['include'], [{'service_token': {'token_id': TOKEN_ID}}])
        self.assertEqual(api.writes[2][2]['policies'], [{'id': PREVIOUS_ID, 'precedence': 1},
                                                        {'id': POLICY_ID, 'precedence': 2}])
        self.assertIn('already provisioned', mod.ensure(api, 'stackarr', self.root))
        self.assertEqual(len(api.writes), 3)

    def test_resume_after_policy_created_but_attachment_failed(self):
        api = FakeAPI(previous=True)
        mod.ensure(api, 'stackarr', self.root)
        api.app['policies'] = [dict(api.previous_policy(), precedence=1)]
        api.writes.clear()
        self.assertIn('provisioned', mod.ensure(api, 'stackarr', self.root))
        self.assertEqual([write[0] for write in api.writes], ['PUT'])
        self.assertEqual(api.writes[0][2]['policies'][-1]['precedence'], 2)

    def test_no_policy_precedence_ambiguity(self):
        api = FakeAPI(previous=True)
        api.app['policies'].append(dict(api.previous_policy(), precedence=1))
        with self.assertRaises(mod.Refusal):
            mod.ensure(api, 'stackarr', self.root)
        self.assertEqual(api.writes, [])

    def test_orphan_token_without_file_refuses_without_write(self):
        api = FakeAPI()
        api.token = {'id': TOKEN_ID, 'name': 'stackarr-warp-enrollment', 'enabled': True,
                     'duration': mod.DURATION, 'client_id': 'client-id',
                     'expires_at': '2099-01-01T00:00:00Z'}
        with self.assertRaises(mod.Refusal):
            mod.ensure(api, 'stackarr', self.root)
        self.assertEqual(api.writes, [])

    def test_broad_service_auth_refuses(self):
        api = FakeAPI(broad=True)
        with self.assertRaises(mod.Refusal):
            mod.ensure(api, 'stackarr', self.root)
        self.assertEqual(api.writes, [])

    def test_existing_mdm_mismatch_and_symlink_refused(self):
        api = FakeAPI()
        mod.ensure(api, 'stackarr', self.root)
        path = self.root / 'privacy' / 'warp' / 'mdm.xml'
        path.write_text(mod.xml_content('wrong', 'client-id', 'test-secret'))
        with self.assertRaises(mod.Refusal):
            mod.ensure(api, 'stackarr', self.root)
        path.unlink()
        path.symlink_to(self.root / 'elsewhere')
        with self.assertRaises(mod.Refusal):
            mod.ensure(api, 'stackarr', self.root)
        self.assertEqual(len(api.writes), 3)

    def test_managed_resolver_is_local_and_refuses_symlinks(self):
        api = FakeAPI()
        mod.ensure(api, 'stackarr', self.root)
        resolver = self.root / 'privacy' / 'warp' / 'resolv.conf'
        self.assertEqual(resolver.read_text(), 'nameserver 127.0.2.2\nnameserver 127.0.2.3\n')
        resolver.unlink()
        resolver.symlink_to(self.root / 'elsewhere')
        with self.assertRaises(mod.Refusal):
            mod.ensure(api, 'stackarr', self.root)
        self.assertFalse((self.root / 'elsewhere').exists())

    def test_cli_redacted_failure(self):
        with patch.dict(os.environ, {'CLOUDFLARE_API_TOKEN': 'top-secret'}, clear=True):
            from contextlib import redirect_stdout
            import io
            output = io.StringIO()
            with redirect_stdout(output):
                self.assertEqual(mod.main(['check']), 1)
            self.assertNotIn('top-secret', output.getvalue())
            self.assertIn('"ok": false', output.getvalue())


if __name__ == '__main__':
    unittest.main()
