import hashlib
import hmac
import json
from pathlib import Path
import tempfile
import unittest

from friends_access_reconcile import Refused, authenticate, config, reconcile


class Fake:
    def __init__(self, apps=None, include=None):
        self.policy = {'id': 'friends-id', 'name': 'Friends', 'decision': 'allow',
                       'include': [{'email': {'email': x}} for x in (include or ['owner@example.org'])],
                       'exclude': [], 'require': [], 'session_duration': '12h'}
        self.apps = apps if apps is not None else [
            {'id': 'games-id', 'type': 'self_hosted', 'policies': [{'id': 'friends-id'}]},
            {'id': 'owner-id', 'type': 'self_hosted', 'policies': [{'id': 'owner-policy'}]}]
        self.writes = []
        self.incomplete = False

    def request(self, method, path, body=None):
        if '/policies/friends-id' in path:
            if method == 'PUT':
                self.writes.append(body)
                self.policy = {**self.policy, **body}
            return {'success': True, 'result': self.policy}
        if '/apps?' in path:
            if self.incomplete:
                return {'success': True, 'result': self.apps}
            return {'success': True, 'result': self.apps, 'result_info': {'total_pages': 1}}
        raise AssertionError(path)


class FriendsTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.state = Path(self.tmp.name) / 'journal.json'
        self.args = ('account-id', 'friends-id', {'games-id'}, ['owner@example.org'], self.state)

    def run_sync(self, fake, nonce, members):
        return reconcile(fake, *self.args, nonce, members, 1000)

    def test_default_off_and_private_secret(self):
        with self.assertRaisesRegex(Refused, 'disabled'):
            config({})
        secret = Path(self.tmp.name) / 'secret'
        token = Path(self.tmp.name) / 'token'
        secret.write_bytes(b'x' * 32)
        token.write_text('token')
        env = {'CLOUDFLARE_FRIENDS_RECONCILE_ENABLED': 'true', 'CLOUDFLARE_ACCOUNT_ID': 'account-id',
               'CLOUDFLARE_FRIENDS_POLICY_ID': 'friends-id', 'CLOUDFLARE_FRIENDS_APP_IDS': 'games-id',
               'CLOUDFLARE_FRIENDS_PINNED_EMAILS': 'owner@example.org',
               'CLOUDFLARE_FRIENDS_HOOK_SECRET_FILE': str(secret), 'CLOUDFLARE_FRIENDS_API_TOKEN_FILE': str(token),
               'STATE_ROOT': self.tmp.name}
        with self.assertRaisesRegex(Refused, 'private'):
            config(env)
        secret.chmod(0o600)
        token.chmod(0o600)
        self.assertEqual(config(env)[2], {'games-id'})

    def test_hmac_fresh_complete_and_replay(self):
        secret = b'z' * 32
        raw = json.dumps({'timestamp': 1000, 'nonce': 'nonce-1234567890', 'complete': True,
                          'emails': [' F@example.org ', 'f@example.org']}).encode()
        sig = hmac.new(secret, raw, hashlib.sha256).hexdigest()
        self.assertEqual(authenticate(raw, sig, secret, 1000)[1], ['f@example.org'])
        with self.assertRaises(Refused):
            authenticate(raw, '0' * 64, secret, 1000)
        with self.assertRaisesRegex(Refused, 'Expired'):
            authenticate(raw, sig, secret, 2000)
        partial = raw.replace(b'true', b'false')
        with self.assertRaisesRegex(Refused, 'Partial'):
            authenticate(partial, hmac.new(secret, partial, hashlib.sha256).hexdigest(), secret, 1000)

    def test_provenance_remove_only_synced_keep_owner_and_existing_pins(self):
        fake = Fake(include=['owner@example.org', 'existing@example.org'])
        self.run_sync(fake, 'first-nonce-123456', ['A@example.org', 'a@example.org'])
        self.assertEqual(fake.writes[-1]['session_duration'], '12h')
        self.assertEqual(self.run_sync(fake, 'second-nonce-12345', [])['allowed_count'], 2)
        self.assertEqual({r['email']['email'] for r in fake.policy['include']},
                         {'owner@example.org', 'existing@example.org'})
        self.assertEqual(json.loads(self.state.read_text())['pinned'], ['existing@example.org', 'owner@example.org'])
        with self.assertRaisesRegex(Refused, 'Replayed'):
            self.run_sync(fake, 'second-nonce-12345', [])

    def test_shared_owner_app_refused(self):
        fake = Fake(apps=[{'id': 'games-id', 'policies': [{'id': 'friends-id'}]},
                          {'id': 'owner-id', 'policies': [{'id': 'friends-id'}]}])
        with self.assertRaisesRegex(Refused, 'shared'):
            self.run_sync(fake, 'first-nonce-123456', ['friend@example.org'])
        self.assertEqual(fake.writes, [])

    def test_mixed_policy_app_refused(self):
        fake = Fake(apps=[{'id': 'games-id', 'type': 'self_hosted',
                           'policies': [{'id': 'friends-id'}, {'id': 'owner-policy'}]}])
        with self.assertRaisesRegex(Refused, 'mixed-policy'):
            self.run_sync(fake, 'first-nonce-123456', [])
        self.assertEqual(fake.writes, [])

    def test_missing_or_incomplete_inventory_and_broad_policy_refused(self):
        missing = Fake(apps=[])
        with self.assertRaisesRegex(Refused, 'exactly'):
            self.run_sync(missing, 'first-nonce-123456', ['friend@example.org'])
        incomplete = Fake()
        incomplete.incomplete = True
        with self.assertRaisesRegex(Refused, 'Incomplete'):
            self.run_sync(incomplete, 'first-nonce-123456', ['friend@example.org'])
        fake = Fake()
        fake.policy['include'] = [{'everyone': {}}]
        with self.assertRaisesRegex(Refused, 'non-email'):
            self.run_sync(fake, 'first-nonce-123456', [])
        self.assertFalse(self.state.exists())

    def test_remote_drift_refused(self):
        fake = Fake()
        self.run_sync(fake, 'first-nonce-123456', ['friend@example.org'])
        fake.policy['include'] = [{'email': {'email': 'owner@example.org'}}]
        with self.assertRaisesRegex(Refused, 'drifted'):
            self.run_sync(fake, 'second-nonce-12345', [])
        self.assertEqual(len(fake.writes), 1)


if __name__ == '__main__':
    unittest.main()
