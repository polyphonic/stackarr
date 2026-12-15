import importlib.util
import pathlib
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('ownership', pathlib.Path(__file__).with_name('cloudflare_route_ownership.py'))
own = importlib.util.module_from_spec(spec)
spec.loader.exec_module(own)


class Provider:
    def __init__(self):
        self.rule = {'hostname': 'app.example.test', 'service': 'http://127.0.0.1:7777', 'originRequest': {}}
        self.ingress = [self.rule, {'hostname': 'other.example.test', 'service': 'http://other:8080'}, {'service': 'http_status:404'}]
        self.record: dict | None = {'id': 'dns-1', 'name': 'app.example.test', 'type': 'CNAME', 'content': 'tunnel-1.cfargotunnel.com'}
        self.app: dict | None = {'id': 'app-1', 'name': 'Stackarr App', 'domain': 'app.example.test', 'type': 'self_hosted', 'policies': [{'id': 'owner-1'}]}
        self.calls = []
        self.error: tuple[str, str] | None = None

    def request(self, method, path, body=None):
        self.calls.append((method, path))
        if self.error and method == self.error[0] and self.error[1] in path:
            raise own.ProviderError('permission denied')
        if '/configurations' in path:
            if method == 'PUT':
                self.ingress = body['config']['ingress']
            return {'config': {'ingress': self.ingress}}
        if '/dns_records?' in path:
            return [self.record] if self.record else []
        if '/dns_records/' in path and method == 'DELETE':
            self.record = None
            return {}
        if '/access/apps/' in path:
            if method == 'DELETE':
                self.app = None
                return {}
            return self.app
        raise AssertionError((method, path))


class OwnershipTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.file = pathlib.Path(self.temp.name) / 'journal.json'
        self.provider = Provider()
        self.args = ('account-1', 'tunnel-1', 'zone-1', 'app.example.test', 'http://127.0.0.1:7777')

    def record(self):
        own.record(self.provider, self.file, *self.args, 'app-1')

    def test_removes_only_exact_owned_resources_and_preserves_shared_rules(self):
        self.record()
        own.reconcile(self.provider, self.file, set())
        self.assertIsNone(self.provider.app)
        self.assertIsNone(self.provider.record)
        self.assertEqual(len(self.provider.ingress), 2)
        self.assertEqual(own.load(self.file), [])
        mutations = [method for method, _ in self.provider.calls if method in ('PUT', 'DELETE')]
        self.assertEqual(mutations, ['PUT', 'DELETE', 'DELETE'])
        own.reconcile(self.provider, self.file, set())

    def test_manual_policy_edit_holds_all_deletion(self):
        self.record()
        self.provider.app['policies'].append({'id': 'manual-2'})
        with self.assertRaisesRegex(own.ProviderError, 'changed'):
            own.reconcile(self.provider, self.file, set())
        self.assertEqual(self.provider.ingress[0], self.provider.rule)
        self.assertTrue(own.load(self.file))

    def test_manual_ingress_edit_holds_route_and_dns(self):
        self.record()
        self.provider.ingress[0] = {**self.provider.rule, 'service': 'http://manual:8000'}
        with self.assertRaisesRegex(own.ProviderError, 'changed'):
            own.reconcile(self.provider, self.file, set())
        self.assertIsNotNone(self.provider.record)
        self.assertIsNotNone(self.provider.app)
        self.assertFalse(own.load(self.file)[0].get('app_done', False))

    def test_dns_failure_after_ingress_mutation_preserves_access_until_retry(self):
        self.record()
        self.provider.error = ('DELETE', '/dns_records/dns-1')
        with self.assertRaises(own.ProviderError):
            own.reconcile(self.provider, self.file, set())
        self.assertNotIn(self.provider.rule, self.provider.ingress)
        self.assertIsNotNone(self.provider.record)
        self.assertIsNotNone(self.provider.app)
        self.assertTrue(own.load(self.file)[0]['ingress_done'])
        self.assertFalse(any(method == 'DELETE' and '/access/apps/' in path for method, path in self.provider.calls))
        self.provider.error = None
        own.reconcile(self.provider, self.file, set())
        self.assertIsNone(self.provider.app)

    def test_ingress_readback_failure_preserves_access(self):
        self.record()
        original = self.provider.request
        def unreadable_after_put(method, path, body=None):
            if method == 'GET' and '/configurations' in path and self.provider.rule not in self.provider.ingress:
                raise own.ProviderError('readback unavailable')
            return original(method, path, body)
        self.provider.request = unreadable_after_put
        with self.assertRaisesRegex(own.ProviderError, 'readback unavailable'):
            own.reconcile(self.provider, self.file, set())
        self.assertIsNotNone(self.provider.app)
        self.assertIsNotNone(self.provider.record)
        self.assertFalse(own.load(self.file)[0].get('ingress_done'))

    def test_permission_error_retains_recovery_journal(self):
        self.record()
        self.provider.error = ('DELETE', '/access/apps/')
        with self.assertRaises(own.ProviderError):
            own.reconcile(self.provider, self.file, set())
        self.assertTrue(own.load(self.file))
        self.provider.error = None
        own.reconcile(self.provider, self.file, set())
        self.assertEqual(own.load(self.file), [])

    def test_ingress_is_journaled_when_dns_publish_fails(self):
        self.provider.record = None
        own.record_ingress(self.provider, self.file, *self.args)
        own.reconcile(self.provider, self.file, set())
        self.assertNotIn(self.provider.rule, self.provider.ingress)
        self.assertEqual(own.load(self.file), [])

    def test_created_app_is_journaled_even_before_ingress_publish(self):
        self.provider.ingress.remove(self.provider.rule)
        self.provider.record = None
        own.record_app(self.provider, self.file, 'account-1', 'tunnel-1', 'zone-1', 'app.example.test', 'app-1')
        own.preflight(self.provider, self.file, *self.args)
        own.reconcile(self.provider, self.file, set())
        self.assertIsNone(self.provider.app)
        self.assertEqual(own.load(self.file), [])

    def test_manual_dns_edit_holds_all_deletion(self):
        self.record()
        self.provider.record['content'] = 'other-tunnel.cfargotunnel.com'
        with self.assertRaisesRegex(own.ProviderError, 'changed'):
            own.reconcile(self.provider, self.file, set())
        self.assertIsNotNone(self.provider.app)
        self.assertIn(self.provider.rule, self.provider.ingress)

    def test_dns_proxy_or_metadata_edit_holds_before_any_delete(self):
        for change in ({'proxied': False}, {'comment': 'edited'}, {'tags': ['manual']}):
            with self.subTest(change=change):
                self.provider = Provider()
                own.save(self.file, [])
                assert self.provider.record is not None
                self.provider.record.update(proxied=True, comment='original', tags=[])
                self.record()
                self.provider.record.update(change)
                with self.assertRaisesRegex(own.ProviderError, 'changed'):
                    own.reconcile(self.provider, self.file, set())
                self.assertFalse(any(method in ('PUT', 'DELETE') for method, _ in self.provider.calls))
                with self.assertRaisesRegex(own.ProviderError, 'edited'):
                    own.preflight(self.provider, self.file, *self.args)

    def test_legacy_dns_id_without_snapshot_holds_cleanup_and_preflight(self):
        self.record()
        entries = own.load(self.file)
        entries[0].pop('dns_snapshot')
        own.save(self.file, entries)
        with self.assertRaisesRegex(own.ProviderError, 'snapshot missing'):
            own.reconcile(self.provider, self.file, set())
        with self.assertRaisesRegex(own.ProviderError, 'edited|snapshot missing'):
            own.preflight(self.provider, self.file, *self.args)
        self.assertFalse(any(method in ('PUT', 'DELETE') for method, _ in self.provider.calls))

    def test_incremental_dns_journal_stores_exact_snapshot(self):
        self.provider.record = None
        own.record_ingress(self.provider, self.file, *self.args)
        self.provider.record = {'id': 'dns-1', 'name': 'app.example.test', 'type': 'CNAME',
                                'content': 'tunnel-1.cfargotunnel.com', 'proxied': True,
                                'comment': 'original'}
        own.record_dns(self.provider, self.file, 'account-1', 'tunnel-1', 'zone-1',
                       'app.example.test', 'dns-1', 'true')
        self.assertEqual(own.load(self.file)[0]['dns_snapshot'], self.provider.record)
        self.provider.record['proxied'] = False
        with self.assertRaisesRegex(own.ProviderError, 'changed'):
            own.record_dns(self.provider, self.file, 'account-1', 'tunnel-1', 'zone-1',
                           'app.example.test', 'dns-1', 'false')

    def test_read_permission_error_does_not_treat_resource_as_absent(self):
        self.record()
        self.provider.error = ('GET', '/configurations')
        with self.assertRaises(own.ProviderError):
            own.reconcile(self.provider, self.file, set())
        self.assertIsNotNone(self.provider.app)
        self.assertTrue(own.load(self.file))

    def test_preflight_refuses_external_and_edited_routes(self):
        with self.assertRaisesRegex(own.ProviderError, 'external'):
            own.preflight(self.provider, self.file, *self.args)
        self.record()
        own.preflight(self.provider, self.file, *self.args)
        self.provider.record['content'] = 'another.cfargotunnel.com'
        with self.assertRaisesRegex(own.ProviderError, 'edited'):
            own.preflight(self.provider, self.file, *self.args)

    def test_retarget_requires_explicit_migration_before_write(self):
        self.record()
        with self.assertRaisesRegex(own.ProviderError, 'target.*migration'):
            own.preflight(self.provider, self.file, *self.args[:-1], 'http://127.0.0.1:9999')
        self.assertFalse(any(method in ('PUT', 'DELETE') for method, _ in self.provider.calls))


    def test_dns_journal_requires_exact_id_and_does_not_adopt_external(self):
        self.provider.record = None
        own.record_ingress(self.provider, self.file, *self.args)
        self.provider.record = {'id': 'external', 'name': 'app.example.test', 'type': 'CNAME', 'content': 'tunnel-1.cfargotunnel.com'}
        with self.assertRaisesRegex(own.ProviderError, 'external'):
            own.preflight(self.provider, self.file, *self.args)
        with self.assertRaisesRegex(own.ProviderError, 'DNS identity mismatch'):
            own.record_dns(self.provider, self.file, 'account-1', 'tunnel-1', 'zone-1', 'app.example.test', 'different')
        self.assertNotIn('dns_id', own.load(self.file)[0])

    def test_manual_app_metadata_change_holds_deletion(self):
        self.record()
        self.provider.app['session_duration'] = '24h'
        with self.assertRaisesRegex(own.ProviderError, 'changed'):
            own.reconcile(self.provider, self.file, set())
        self.assertIsNotNone(self.provider.record)
        self.assertIn(self.provider.rule, self.provider.ingress)

    def test_missing_config_never_means_empty(self):
        self.record()
        original = self.provider.request
        self.provider.request = lambda method, path, body=None: {'bad': 'response'} if '/configurations' in path else original(method, path, body)
        with self.assertRaisesRegex(own.ProviderError, 'unavailable'):
            own.reconcile(self.provider, self.file, set())
        self.assertIsNotNone(self.provider.app)

    def test_explicit_tunnel_delete_refuses_shared_ingress(self):
        with self.assertRaisesRegex(own.ProviderError, 'external ingress'):
            own.assert_empty(self.provider, self.file, 'account-1', 'tunnel-1')

if __name__ == '__main__':
    unittest.main()
