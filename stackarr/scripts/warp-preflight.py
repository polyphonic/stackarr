#!/usr/bin/env python3
"""Read-only, secret-blind gate for manual retained-device WARP startup."""
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

VENDOR = re.compile(r'^cloudflare/mesh:(?:20[0-9]{2}\.[0-9]{1,2}\.[0-9]+)$')
VOLUME = re.compile(r'^[a-zA-Z0-9][a-zA-Z0-9_.-]+$')
METADATA = ('{"Id":{{json .Id}},"Name":{{json .Name}},"Mounts":{{json .Mounts}},'
            '"Config":{"Image":{{json .Config.Image}},"Labels":{{json .Config.Labels}}},'
            '"State":{"Running":{{json .State.Running}}},'
            '"HostConfig":{"NetworkMode":{{json .HostConfig.NetworkMode}}}}')


def docker(*args):
    return subprocess.check_output(['docker', *args], text=True, stderr=subprocess.DEVNULL).strip()


def check():
    if os.environ.get('ENABLE_WARP', '').lower() != 'true':
        raise ValueError('ENABLE_WARP=true is required')
    image = os.environ.get('WARP_IMAGE') or 'cloudflare/mesh:2026.10.0'
    if not VENDOR.fullmatch(image):
        raise ValueError('only a pinned upstream cloudflare/mesh version is allowed')
    volume = os.environ.get('WARP_STATE_VOLUME') or 'stackarr-warp-official-state'
    if not VOLUME.fullmatch(volume):
        raise ValueError('invalid retained state volume name')
    path = Path(os.environ.get('WARP_MDM_FILE', ''))
    if not path.is_absolute() or path.is_symlink() or not path.is_file():
        raise ValueError('an absolute, private regular WARP_MDM_FILE is required')
    if path.stat().st_mode & 0o077 or path.stat().st_uid != os.geteuid() or not stat.S_ISREG(path.stat().st_mode):
        raise ValueError('WARP_MDM_FILE must be owner-private')
    repo = Path(__file__).resolve().parents[2]
    if repo == path.resolve() or repo in path.resolve().parents:
        raise ValueError('WARP_MDM_FILE must live outside the source tree')
    # Inspect metadata only; never print or read credential or registration data.
    if json.loads(docker('volume', 'inspect', volume))[0]['Name'] != volume:
        raise ValueError('retained state volume does not exist')
    ids = docker('ps', '-aq', '--no-trunc').splitlines()
    items = [json.loads(docker('inspect', '--format', METADATA, ident)) for ident in ids]
    state_owners = {alias for item in items if any(m.get('Name') == volume for m in item['Mounts'])
                    for alias in (item['Id'], item['Id'][:12], item['Name'].lstrip('/'))}
    for item in items:
        config = item.get('Config') or {}
        host = item.get('HostConfig') or {}
        mounts = item.get('Mounts') or []
        labels = config.get('Labels') or {}
        running = item.get('State', {}).get('Running', False)
        uses_state = any(m.get('Name') == volume for m in mounts)
        if running and (uses_state or config.get('Image', '').startswith('cloudflare/mesh:')
                        or labels.get('com.docker.compose.service') == 'warp'):
            raise ValueError('another WARP owner or retained state mount is running')
        same_role = (labels.get('com.docker.compose.service') == 'warp'
                     and labels.get('com.docker.compose.project') == os.environ.get('STACKARR_COMPOSE_PROJECT_NAME', 'stackarr'))
        if same_role and not uses_state:
            raise ValueError('existing worker belongs to a different retained volume')
        if uses_state and (labels.get('com.docker.compose.service') != 'warp'
                           or labels.get('com.docker.compose.project') != os.environ.get('STACKARR_COMPOSE_PROJECT_NAME', 'stackarr')
                           or config.get('Image') != image):
            raise ValueError('stopped owner identity or vendor image differs; manual migration required')
        # A stopped owner may have dependents in another project, even if this
        # project's Compose labels cannot see them. Never strand that namespace.
        if host.get('NetworkMode', '').startswith('container:'):
            target = host['NetworkMode'].split(':', 1)[1]
            if target.lstrip('/') in state_owners:
                raise ValueError('retained owner has an attached dependent')
    # Inspect only presence, not content; this helper has no network, write
    # access, device, or vendor entrypoint. Never create a blank volume here.
    if os.environ.get('WARP_RETAINED_DEVICE_CONFIRMED') != 'yes':
        raise ValueError('verify the existing registration, then confirm retained device')
    digests = json.loads(docker('image', 'inspect', '--format', '{{json .RepoDigests}}', image)) or []
    if not any(re.fullmatch(r'cloudflare/mesh@sha256:[0-9a-f]{64}', d) for d in digests):
        raise ValueError('image must be pulled from the official registry repository')
    docker('run', '--rm', '--pull', 'never', '--network', 'none', '--read-only',
           '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
           '--mount', f'type=volume,src={volume},dst=/retained,readonly',
           '--entrypoint', '/bin/sh', image, '-ec',
           'test ! -L /retained/reg.json && test -f /retained/reg.json && test -s /retained/reg.json')


if __name__ == '__main__':
    try:
        check()
    except (ValueError, OSError, KeyError, IndexError, subprocess.CalledProcessError):
        print('WARP startup refused: check retained volume, private MDM, vendor image, and isolated ownership', file=sys.stderr)
        sys.exit(1)
    print('Retained-device metadata preflight passed; registration and tunnel still require manual verification')
