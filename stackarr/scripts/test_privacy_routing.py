"""Offline tests for the privacy Compose compiler. No Docker daemon access."""
import copy
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).with_name('privacy_routing.py')
spec = importlib.util.spec_from_file_location('privacy_routing', SCRIPT)
assert spec is not None and spec.loader is not None
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
ENV = {'STATE_ROOT': '/absolute/example/state', 'COMPOSE_PROJECT_NAME': 'example',
       'PRIVACY_PROVIDER': 'gluetun', 'PREFERRED_TORRENT_CLIENT': 'transmission'}


def fixture():
    return {'name': 'example', 'services': {
        'transmission': {'image': 'lscr.io/linuxserver/transmission:latest',
                         'networks': {'default': None},
                         'environment': {'PASS': 'literal$secret'},
                         'ports': [
                             {'host_ip': '127.0.0.1', 'published': '9091', 'target': 9091, 'protocol': 'tcp'},
                             {'host_ip': '0.0.0.0', 'published': '6881', 'target': 6881, 'protocol': 'tcp'},
                             {'host_ip': '0.0.0.0', 'published': '6881', 'target': 6881, 'protocol': 'udp'}]},
        'prowlarr': {'image': 'lscr.io/linuxserver/prowlarr:latest',
                     'networks': {'default': None}, 'dns': ['1.1.1.1', '1.0.0.1'],
                     'environment': {'Prowlarr__Postgres__Host': ''},
                     'ports': [{'host_ip': '127.0.0.1', 'published': '9696',
                                'target': 9696, 'protocol': 'tcp'}]},
    }, 'networks': {'default': {'name': 'example_default'}}}


class RoutingTests(unittest.TestCase):
    def run_cli(self, source, env=ENV):
        return subprocess.run([sys.executable, str(SCRIPT)], input=json.dumps(source),
                              text=True, capture_output=True, env={**os.environ, **env})

    def test_compiles_complete_model_without_peer_publications(self):
        source = fixture()
        out = self.run_cli(source)
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertEqual(out.stderr, '')
        model = json.loads(out.stdout)
        self.assertEqual(source['services']['transmission']['environment']['PASS'], 'literal$secret')
        self.assertEqual(model['services']['transmission']['environment']['PASS'], 'literal$$secret')
        self.assertEqual(model['services']['transmission']['network_mode'], 'service:gluetun')
        self.assertEqual(model['services']['transmission']['volumes'][0]['target'], '/etc/resolv.conf')
        self.assertEqual(model['services']['transmission']['volumes'][0]['bind']['create_host_path'], False)
        self.assertNotIn('ports', model['services']['transmission'])
        gateway = model['services']['gluetun']
        self.assertEqual(gateway['ports'][0]['host_ip'], '127.0.0.1')
        self.assertEqual(gateway['labels'], {
            'io.stackarr.privacy.provider': 'gluetun', 'io.stackarr.privacy.gateway': 'gluetun'})
        self.assertEqual(gateway['healthcheck']['test'],
                         ['CMD', '/gluetun-entrypoint', 'healthcheck'])
        self.assertEqual(len(gateway['ports']), 2)
        self.assertNotIn('FIREWALL_OUTBOUND_SUBNETS', gateway['environment'])
        self.assertNotIn('command', model['services']['prowlarr'])
        self.assertNotIn('private-sockets', model.get('volumes', {}))
        self.assertEqual(gateway['image'], 'qmcgaw/gluetun:v3.41.3')
        self.assertIn('NET_RAW', gateway['cap_add'])
        self.assertIn('NET_RAW', model['services']['transmission']['cap_drop'])
        self.assertEqual(gateway['volumes'][0]['bind']['create_host_path'], False)
        self.assertEqual(set(model['services']), {'transmission', 'prowlarr', 'gluetun'})

    def test_optional_qbit_and_helper_are_attached_without_peer_ports(self):
        source = fixture()
        source['services']['qbittorrent'] = source['services'].pop('transmission')
        source['services']['qbittorrent']['environment']['WEBUI_PORT'] = '8081'
        source['services']['qbittorrent']['ports'][0].update(published='8081', target=8081)
        source['services']['flaresolverr'] = {
            'image': 'ghcr.io/flaresolverr/flaresolverr:latest',
            'networks': {'default': None}, 'ports': [
                {'host_ip': '127.0.0.1', 'published': '8191', 'target': 8191, 'protocol': 'tcp'}]}
        env = {**ENV, 'PREFERRED_TORRENT_CLIENT': 'qbittorrent', 'ENABLE_FLARESOLVERR': 'true'}
        out = self.run_cli(source, env)
        self.assertEqual(out.returncode, 0, out.stderr)
        model = json.loads(out.stdout)
        self.assertEqual(set(model['services']['gluetun']['networks']['default']['aliases']),
                         {'qbittorrent', 'prowlarr', 'flaresolverr'})
        self.assertEqual(len(model['services']['gluetun']['ports']), 3)

    def test_host_database_stays_behind_fixed_private_link(self):
        source = fixture()
        app = source['services']['prowlarr']
        app['environment'].update({'Prowlarr__Postgres__Host': 'host.docker.internal',
                                   'Prowlarr__Postgres__Port': '5544'})
        app['extra_hosts'] = ['host.docker.internal=host-gateway']
        source['services']['stackarr'] = {'image': 'example/controller:1'}
        source['services']['other'] = {'image': 'example/app:1', 'extra_hosts': app['extra_hosts'] * 2}
        result = self.run_cli(source)
        self.assertEqual(result.returncode, 0, result.stderr)
        model = json.loads(result.stdout)
        services = model['services']
        self.assertNotIn('extra_hosts', services['prowlarr'])
        for name in ('stackarr', 'other'):
            self.assertEqual(services[name]['extra_hosts'], {'host.docker.internal': 'host-gateway'})
        self.assertEqual(services['gluetun']['extra_hosts']['host.docker.internal'], '127.77.0.6')
        self.assertEqual(json.loads(services['stackarr']['environment']['STACKARR_PRIVATE_LINKS']),
                         {'host.docker.internal': ['127.77.0.6', 5544]})
        self.assertNotIn('configs', services['prowlarr'])
        self.assertEqual(services['prowlarr']['image'], app['image'])
        self.assertNotIn('build', services['prowlarr'])
        self.assertNotIn('sidecar', services)
        self.assertTrue(services['prowlarr']['volumes'][-1]['read_only'])
        self.assertNotIn('privacy-bridge', services)
        self.assertNotIn('privacy-private', services)
        for attr, override in [('entrypoint', ['/custom-init']), ('command', ['custom']),
                               ('volumes', [{'type': 'bind', 'source': '/example', 'target': '/custom-services.d'}])]:
            altered = copy.deepcopy(source)
            altered['services']['prowlarr'][attr] = override
            self.assertNotEqual(self.run_cli(altered).returncode, 0)
        unhosted = copy.deepcopy(source)
        del unhosted['services']['stackarr']
        self.assertNotEqual(self.run_cli(unhosted).returncode, 0)
        for hosts in ([], ['host.docker.internal=8.8.8.8'], app['extra_hosts'] + ['extra=host-gateway']):
            app['extra_hosts'] = hosts
            self.assertNotEqual(self.run_cli(source).returncode, 0)

    def test_rejects_unsafe_topologies_without_leaking_secret(self):
        base = fixture()
        scenarios = []
        for name in ('gluetun', 'privacy-bridge', 'privacy-private'):
            conflict = copy.deepcopy(base)
            conflict['services'][name] = {'image': 'example/other:1'}
            scenarios.append(conflict)
        occupied = copy.deepcopy(base); occupied['services']['vpn'] = {'image': 'example/other:1'}
        scenarios.append(occupied)
        named = copy.deepcopy(base); named['services']['other'] = {'container_name': 'vpn'}
        scenarios.append(named)
        db = copy.deepcopy(base); db['services']['prowlarr']['environment']['Prowlarr__Postgres__Host'] = 'database'
        scenarios.append(db)
        public = copy.deepcopy(base); public['services']['prowlarr']['ports'][0]['host_ip'] = '0.0.0.0'
        scenarios.append(public)
        privileged = copy.deepcopy(base); privileged['services']['transmission']['cap_add'] = ['NET_ADMIN']
        scenarios.append(privileged)
        peer = copy.deepcopy(base); peer['services']['prowlarr']['ports'].append({'target': 1234, 'published': '1234'})
        scenarios.append(peer)
        external = copy.deepcopy(base)
        external['services']['prowlarr']['environment'].update({'Prowlarr__Postgres__Host': 'external', 'Prowlarr__Postgres__Port': '5432'})
        scenarios.append(external)
        unselected = copy.deepcopy(base); unselected['services']['qbittorrent'] = {'image': 'example/qbit:1'}
        scenarios.append(unselected)
        mount = copy.deepcopy(base); mount['services']['prowlarr']['volumes'] = [
            {'type': 'bind', 'source': '/example', 'target': '/etc/resolv.conf'}]
        scenarios.append(mount)
        for source in scenarios:
            with self.subTest(source=source):
                out = self.run_cli(source)
                self.assertNotEqual(out.returncode, 0)
                self.assertEqual(out.stdout, '')
                self.assertNotIn('secret', out.stderr)

    def test_warp_refuses_without_official_image(self):
        out = self.run_cli(fixture(), {**ENV, 'PRIVACY_PROVIDER': 'warp'})
        self.assertNotEqual(out.returncode, 0)
        self.assertEqual(out.stdout, '')

    def test_generated_stack_provider_matrix(self):
        for provider in ('warp', 'gluetun'):
            for client in ('transmission', 'qbittorrent'):
                with self.subTest(provider=provider, client=client), tempfile.TemporaryDirectory() as tmp:
                    root = Path(tmp).resolve()
                    env = dict(PATH=os.environ['PATH'], HOME=str(root), APP_ROOT=str(root),
                               DOCKER_CONFIG=os.environ.get('DOCKER_CONFIG', str(Path.home() / '.docker')),
                               STACKARR_WEB_ENABLED='true', STACKARR_DATABASE_MODE='postgres', STACKARR_DATABASE_FILE=str(root / 'empty.db'),
                               STACKARR_COMPOSE_PROJECT_DIR=str(root / 'compose'), STACKARR_COMPOSE_PROJECT_NAME='privacy-fixture',
                               PREFERRED_TORRENT_CLIENT=client, PRIVACY_PROVIDER=provider, ENABLE_FLARESOLVERR='true',
                               ENABLE_TV_SHOWS='true', ENABLE_MOVIES='true', PASSWORD='literal$fixture')
                    proc = subprocess.run(['bash', '-c', 'source stackarr/lib/common.sh; load_env; write_compose_env_file; stackarr_compose config --format json'],
                                          cwd=SCRIPT.resolve().parents[2], capture_output=True, text=True, env=env, timeout=45)
                    self.assertEqual(proc.returncode, 0, proc.stderr[-300:])
                    model = json.loads(proc.stdout)
                    services = model['services']
                    gateway = services[provider]
                    self.assertEqual(gateway['container_name'], provider)
                    self.assertNotIn('vpn', services)
                    self.assertNotIn('gluetun' if provider == 'warp' else 'warp', services)
                    self.assertNotIn('warp-network', services)
                    self.assertEqual([name for name, service in services.items() if
                                      service['image'].startswith(('cloudflare/mesh:', 'qmcgaw/gluetun:'))], [provider])
                    self.assertNotIn('privacy-gateway', services)
                    self.assertEqual(gateway['labels']['io.stackarr.privacy.provider'], provider)
                    self.assertEqual({p['target'] for p in gateway['ports']}, {9091 if client == 'transmission' else 8081, 9696, 8191})
                    for name in (client, 'prowlarr', 'flaresolverr'):
                        self.assertEqual(services[name]['network_mode'], 'service:' + provider)
                        self.assertNotIn('ports', services[name])
                        self.assertNotIn('dns', services[name])
                    self.assertNotIn('network_mode', services['sonarr'])
                    self.assertNotIn('network_mode', services['stackarr'])
                    self.assertIn('database', services['stackarr']['environment']['STACKARR_PRIVATE_LINKS'])
                    self.assertIn('flaresolverr=127.0.0.1', gateway['extra_hosts'])
                    self.assertIn('database=127.77.0.6', gateway['extra_hosts'])
                    self.assertIn('sonarr=127.77.0.1', gateway['extra_hosts'])
                    self.assertFalse({'privacy-private', 'privacy-bridge'} & services.keys())
                    self.assertNotIn('sidecar', services)
                    self.assertEqual(services['prowlarr']['image'], 'lscr.io/linuxserver/prowlarr:latest')
                    self.assertNotIn('build', services['prowlarr'])
                    self.assertEqual(services['prowlarr']['depends_on']['stackarr']['condition'], 'service_started')
                    self.assertEqual({k for k, v in services.items() if any(
                        mount.get('source') == 'private-sockets' for mount in v.get('volumes', []))},
                                     {'stackarr', 'prowlarr'})
                    if client == 'transmission':
                        self.assertEqual(services[client]['environment']['PASS'], 'literal$$fixture')
                    if provider == 'warp':
                        self.assertNotIn('warp-official-state', model.get('volumes', {}))
                        self.assertNotIn('warp-resolver-init', services)
                        self.assertNotIn('privacy-resolver', model['volumes'])
                        resolver = next(v for v in gateway['volumes'] if v['target'] == '/etc/resolv.conf')
                        self.assertTrue(resolver['source'].endswith('/privacy/warp/resolv.conf'))
                        self.assertFalse(resolver['bind']['create_host_path'])
                        self.assertIn('socket cgroupv2', gateway['command'][0])
                        self.assertIn('policy drop', gateway['command'][0])
                        self.assertNotIn('CLOUDFLARE_API_TOKEN', gateway['environment'])
                    else:
                        self.assertNotIn('FIREWALL_OUTBOUND_SUBNETS', gateway['environment'])

    def test_compose_renders_compiled_complete_json_and_dollar_literal(self):
        out = self.run_cli(fixture())
        self.assertEqual(out.returncode, 0, out.stderr)
        # Compose -f - accepts JSON and re-interpolates it. No real stack started.
        rendered = subprocess.run(['docker', 'compose', '-f', '-', 'config', '--format', 'json'],
                                  input=out.stdout, text=True, capture_output=True,
                                  env={**os.environ, 'COMPOSE_PROJECT_NAME': 'example'})
        self.assertEqual(rendered.returncode, 0, rendered.stderr)
        model = json.loads(rendered.stdout)
        # Docker Compose config --format json retains the escaped spelling.
        # No container is started here to check runtime env unescaping.
        self.assertEqual(model['services']['transmission']['environment']['PASS'], 'literal$$secret')
        self.assertEqual(model['services']['transmission']['network_mode'], 'service:gluetun')
        self.assertEqual(len(model['services']['gluetun']['ports']), 2)


if __name__ == '__main__':
    unittest.main()
