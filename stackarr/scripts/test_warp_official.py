"""Offline acceptance for the standalone official WARP owner (no enrollment)."""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('warp_gate', ROOT / 'scripts/warp-preflight.py')
assert SPEC is not None and SPEC.loader is not None
gate = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(gate)


class OfficialWarpTests(unittest.TestCase):
    def test_targeted_start_never_migrates_unrelated_application_volumes(self):
        script = '''set -eu
source "$1/lib/common.sh"
configure_docker_environment() { :; }
stackarr_storage_guard() { :; }
stackarr_verify_legacy_compose_mounts() { :; }
prepare_compose_runtime_file() { :; }
stackarr_compose_project_dir() { printf /fixture; }
stackarr_compose_file() { printf /fixture/docker-compose.yml; }
migrate_legacy_image_volumes() { printf 'MIGRATION\\n'; }
docker() { printf 'DOCKER %s\\n' "$*"; }
stackarr_compose --profile warp-manual up -d --pull never warp
stackarr_compose up -d ordinary-service
'''
        output = subprocess.check_output(['bash', '-c', script, 'fixture', str(ROOT)], text=True,
                                         env={'PATH': os.environ['PATH'], 'HOME': os.environ['HOME']})
        self.assertEqual(output.count('MIGRATION'), 1)
        self.assertLess(output.index('--pull never warp'), output.index('MIGRATION'))

    def test_rendered_owner_is_manual_vendor_only_and_unattached(self):
        data = json.loads(subprocess.check_output([
            'docker', 'compose', '-f', str(ROOT / 'docker-compose.yml'),
            '--profile', 'warp-manual', 'config', '--no-env-resolution', '--format', 'json'],
            cwd=ROOT, text=True))
        owner = data['services']['warp']
        self.assertEqual(owner['image'], 'cloudflare/mesh:2026.10.0')
        self.assertEqual(owner['profiles'], ['warp-manual'])
        self.assertEqual(owner['environment'], {'SRCNAT_ENABLED': 'false'})
        self.assertNotIn('build', owner)
        self.assertNotIn('ports', owner)
        self.assertNotIn('network_mode', owner)
        self.assertIsNone(owner['entrypoint'])
        self.assertEqual(owner['restart'], 'no')
        self.assertEqual(owner['volumes'][0]['source'], 'warp-official-state')
        self.assertTrue(data['volumes']['warp-official-state']['external'])
        self.assertEqual(data['volumes']['warp-official-state']['name'], 'stackarr-warp-official-state')
        self.assertEqual(owner['secrets'][0]['target'], '/var/lib/cloudflare-warp/mdm.xml')
        self.assertTrue(owner['read_only'])
        self.assertEqual(data['services']['warp-resolver-init']['network_mode'], 'none')
        for name, service in data['services'].items():
            if name != 'warp':
                self.assertNotEqual(service.get('network_mode'), 'service:warp')
        source = (ROOT / 'lib/common.sh').read_text()
        profile_function = source.split('compose_profile_args() {', 1)[1].split('\n}', 1)[0]
        self.assertNotIn('warp-manual', profile_function)

    def test_gate_refuses_blank_or_duplicate_and_accepts_retained_only(self):
        with tempfile.TemporaryDirectory() as directory:
            mdm = Path(directory) / 'mdm.xml'
            mdm.write_text('synthetic only')
            mdm.chmod(0o600)
            env = {'ENABLE_WARP': 'true', 'WARP_MDM_FILE': str(mdm),
                   'WARP_STATE_VOLUME': 'fixture-state', 'WARP_RETAINED_DEVICE_CONFIRMED': 'yes'}
            owner = {'Id': 'a'*64, 'Name': '/fixture-warp-1', 'Config': {'Image': 'cloudflare/mesh:2026.10.0',
                     'Labels': {'com.docker.compose.service': 'warp', 'com.docker.compose.project': 'stackarr'}},
                     'State': {'Running': False}, 'Mounts': [{'Name': 'fixture-state'}],
                     'HostConfig': {'NetworkMode': 'bridge'}}
            inventory = [owner]
            def docker(*args):
                if args[:2] == ('volume', 'inspect'):
                    return json.dumps([{'Name': 'fixture-state'}])
                if args[:2] == ('ps', '-aq'):
                    return '\n'.join(str(i['Id']) for i in inventory)
                if args[0] == 'inspect':
                    self.assertEqual(args[1], '--format')
                    return json.dumps(next(i for i in inventory if i['Id'] == args[-1]))
                if args[:2] == ('image', 'inspect'):
                    return json.dumps(['cloudflare/mesh@sha256:' + 'a'*64])
                if args[0] == 'run':
                    return ''
                raise AssertionError(args)
            with patch.dict(os.environ, env, clear=True), patch.object(gate, 'docker', side_effect=docker):
                gate.check()
                inventory.append({'Id': 'b'*64, 'Name': '/other-app', 'Mounts': [], 'Config': {},
                                  'HostConfig': {'NetworkMode': 'container:fixture-warp-1'}})
                with self.assertRaisesRegex(ValueError, 'attached dependent'):
                    gate.check()
                inventory.pop()
                owner['State']['Running'] = True
                with self.assertRaisesRegex(ValueError, 'another WARP owner'):
                    gate.check()
                owner['State']['Running'] = False
                owner['Config']['Image'] = 'cloudflare/mesh:2026.9.0'
                with self.assertRaisesRegex(ValueError, 'image differs'):
                    gate.check()
                owner['Config']['Image'] = 'cloudflare/mesh:2026.10.0'
                with patch.dict(os.environ, {'WARP_RETAINED_DEVICE_CONFIRMED': ''}):
                    with self.assertRaisesRegex(ValueError, 'confirm retained'):
                        gate.check()
                with patch.dict(os.environ, {'WARP_IMAGE': 'example/custom:1'}):
                    with self.assertRaisesRegex(ValueError, 'upstream'):
                        gate.check()
                with patch.object(gate, 'docker', side_effect=subprocess.CalledProcessError(1, 'docker')):
                    with self.assertRaises(subprocess.CalledProcessError):
                        gate.check()
            mdm.chmod(0o644)
            with patch.dict(os.environ, env, clear=True):
                with self.assertRaisesRegex(ValueError, 'owner-private'):
                    gate.check()


if __name__ == '__main__':
    unittest.main()
