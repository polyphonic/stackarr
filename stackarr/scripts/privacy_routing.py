#!/usr/bin/env python3
"""Compile a resolved Compose model into a conservative VPN namespace model.

This is intentionally not an additive overlay. No Docker calls or secret reads.
Unsupported egress/dependency topologies are refused before stdout is written.
"""
import copy
import json
import os
from pathlib import Path
import re
import sys

PORTS = {'transmission': 9091, 'qbittorrent': None, 'prowlarr': 9696, 'flaresolverr': 8191}
FORBIDDEN = {'privileged', 'cap_add', 'devices', 'network_mode', 'pid', 'ipc',
             'extra_hosts', 'dns_search', 'dns_opt', 'sysctls', 'volumes_from',
             'external_links', 'links', 'network_mode', 'use_api_socket'}
IMAGE = 'qmcgaw/gluetun:v3.41.3'
HELPER_IMAGE = 'python:3.12.16-alpine'


class Refused(ValueError):
    pass


def enabled(env, key, default):
    value = env.get(key, default).strip().lower()
    if value not in ('true', 'false'):
        raise Refused('invalid enable flag')
    return value == 'true'


def safe_state(env, provider):
    root = env.get('STATE_ROOT', '')
    path = Path(root)
    if not path.is_absolute() or '..' in path.parts or not root or '\n' in root:
        raise Refused('STATE_ROOT must be an absolute Docker-host path')
    project = env.get('COMPOSE_PROJECT_NAME', '')
    if not re.fullmatch(r'[a-z0-9][a-z0-9_-]*', project):
        raise Refused('COMPOSE_PROJECT_NAME must be explicit and valid')
    # These paths are passed to Docker as bind sources; they are never opened here.
    return str(path / 'privacy' / provider / ('wg0.conf' if provider == 'gluetun' else 'mdm.xml'))


def management(service, name):
    if any(service.get(field) for field in FORBIDDEN) or service.get('network_mode'):
        raise Refused('unsupported namespace or privilege option')
    networks = service.get('networks', {'default': None})
    if networks != {'default': None} and networks != {'default': {}}:
        raise Refused('custom workload networks require review')
    port = PORTS[name]
    if port is None:
        port = int(str(service.get('environment', {}).get('WEBUI_PORT', '0')))
    if not 1 <= port <= 65535:
        raise Refused('invalid management target')
    entries = service.get('ports', [])
    mgmt = [p for p in entries if isinstance(p, dict) and p.get('target') == port]
    if len(mgmt) != 1 or len(entries) not in (1, 2, 3):
        raise Refused('unexpected management or peer publication')
    p = mgmt[0]
    if (p.get('host_ip') != '127.0.0.1' or p.get('protocol', 'tcp') != 'tcp'
            or not str(p.get('published', '')).isdigit()):
        raise Refused('management port must be loopback TCP')
    if not 1 <= int(p['published']) <= 65535:
        raise Refused('invalid published port')
    peers = [other for other in entries if other is not p]
    if peers:
        if (name not in ('transmission', 'qbittorrent') or len(peers) != 2
                or {other.get('protocol', 'tcp') for other in peers} != {'tcp', 'udp'}
                or len({other.get('target') for other in peers}) != 1
                or any(not isinstance(other.get('target'), int) or
                       not 1 <= other['target'] <= 65535 for other in peers)):
            raise Refused('unexpected extra publication')
    return copy.deepcopy(p)


def warp_gateway(model, apps, ports, mdm):
    services = model['services']
    worker = services.pop('warp', {})
    image = worker.get('image', '')
    if not re.fullmatch(r'cloudflare/mesh:20\d{2}\.\d{1,2}\.\d+', image) or 'warp-resolver-init' not in services:
        raise Refused('missing official WARP image or resolver initializer')
    # Use a new registration volume, never the standalone operator's identity.
    model.setdefault('volumes', {})['privacy-warp-state'] = {}
    model['volumes'].pop('warp-official-state', None)
    model['volumes'].pop('warp-resolver', None)
    model['volumes']['privacy-resolver'] = {}
    # The network-disabled initializer only needs a shell, not another VPN image.
    services['warp-resolver-init']['image'] = HELPER_IMAGE
    services['warp-resolver-init']['volumes'] = [
        {'type': 'volume', 'source': 'privacy-resolver', 'target': '/resolver'}]
    model.get('secrets', {}).pop('warp-mdm', None)
    # Only the vendor process tree may establish transport outside the tunnel.
    # The cgroup must resolve to a Docker leaf, not the root of a private view.
    # An unsupported kernel or stale namespace fails before /entrypoint runs.
    script = r'''test -f /sys/fs/cgroup/cgroup.controllers
group=$(awk -F: '$1=="0" {print $3}' /proc/self/cgroup)
printf '%s\n' "$group" | grep -Eq '^/([a-zA-Z0-9_.-]+/)*(docker-)?[a-f0-9]{64}(\.scope)?$'
level=$(printf '%s\n' "$group" | awk -F/ '{print NF-1}')
nft -f - <<RULES
create table inet stackarr_privacy
add chain inet stackarr_privacy out { type filter hook output priority -150; policy drop; }
add rule inet stackarr_privacy out socket cgroupv2 level $level "${group#/}" accept
add rule inet stackarr_privacy out ip daddr 127.0.0.11 drop
add rule inet stackarr_privacy out oifname "lo" accept
add rule inet stackarr_privacy out oifname "CloudflareWARP" accept
add rule inet stackarr_privacy out oifname "eth0" ip daddr { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 } ct direction reply ct state established tcp sport { PORTS } accept
add rule inet stackarr_privacy out counter drop
RULES
exec /entrypoint'''.replace('PORTS', ', '.join(str(p['target']) for p in ports))
    return {
        'container_name': 'vpn', 'image': image, 'entrypoint': ['/bin/sh', '-ec'], 'command': [script],
        'cgroup': 'host', 'read_only': True, 'restart': 'no', 'ports': ports,
        'labels': {'io.stackarr.privacy.provider': 'warp', 'io.stackarr.privacy.gateway': 'warp'},
        'networks': {'default': {'aliases': apps}},
        'cap_drop': ['ALL'], 'cap_add': ['NET_ADMIN', 'SETUID', 'SETGID'],
        'security_opt': ['no-new-privileges:true'], 'devices': ['/dev/net/tun:/dev/net/tun'],
        'environment': {'SRCNAT_ENABLED': 'false'},
        'tmpfs': ['/run', '/run/dbus', '/tmp', '/var/log/cloudflare-warp'],
        'depends_on': {'warp-resolver-init': {'condition': 'service_completed_successfully'}},
        'volumes': [
            {'type': 'volume', 'source': 'privacy-warp-state', 'target': '/var/lib/cloudflare-warp'},
            {'type': 'volume', 'source': 'privacy-resolver', 'target': '/etc/resolv.conf',
             'volume': {'subpath': 'resolv.conf'}},
            {'type': 'bind', 'source': mdm, 'target': '/var/lib/cloudflare-warp/mdm.xml',
             'read_only': True, 'bind': {'create_host_path': False}}],
        'healthcheck': {'test': ['CMD-SHELL', 'nft list chain inet stackarr_privacy out | grep -q "policy drop" && test -d /sys/class/net/CloudflareWARP && warp-cli --accept-tos status | grep -q "Status update: Connected"'],
                        'interval': '10s', 'timeout': '6s', 'retries': 6, 'start_period': '90s'}}


def private_links(model, apps):
    services = model['services']
    pg = services['prowlarr'].get('environment', {})
    host = pg.get('Prowlarr__Postgres__Host', '')
    port = str(pg.get('Prowlarr__Postgres__Port', ''))
    local = host == 'host.docker.internal'
    if local:
        if not re.fullmatch('[1-9][0-9]{3,4}', port) or not 1024 <= int(port) <= 65535:
            raise Refused('invalid host PostgreSQL port')
    elif (host or port) and (host != 'database' or port != '5432' or 'database' not in services):
        raise Refused('expected managed PostgreSQL')
    targets = {'sonarr': 8989, 'sonarr4k': 8989, 'radarr': 7878, 'radarr4k': 7878, 'lidarr': 8686}
    if host:
        targets[host] = int(port)
    peers = {name: (f'127.77.0.{i}', port) for i, (name, port) in enumerate(targets.items(), 1)
             if name in services or name == host}
    # Docker uses the network owner's hosts file for all joiners. A config
    # targeting /etc/hosts on Prowlarr alone can render but never be mounted.
    hosts = {name: '127.0.0.1' for name in apps}
    hosts.update({name: ip for name, (ip, _) in peers.items()})
    if not peers:
        return hosts
    model.setdefault('volumes', {})['privacy-links'] = {}
    script = Path(__file__).with_name('privacy_peer.py').read_text()
    for side in ('bridge', 'private'):
        helper = {'image': HELPER_IMAGE, 'entrypoint': ['python3', '-IB', '-c'],
                  'command': [script, side, json.dumps(peers)], 'restart': 'no', 'read_only': True,
                  'cap_drop': ['ALL'], 'security_opt': ['no-new-privileges:true'], 'tmpfs': ['/tmp'],
                  'volumes': [{'type': 'volume', 'source': 'privacy-links', 'target': '/links', 'read_only': side == 'private'}],
                  'healthcheck': {'test': ['CMD-SHELL', 'test -f /tmp/ready'], 'interval': '3s', 'retries': 5}}
        if side == 'private':
            helper['network_mode'] = 'service:vpn'
            helper['depends_on'] = {name: {'condition': 'service_healthy'} for name in ('vpn', 'privacy-bridge')}
        elif local:
            helper['extra_hosts'] = {'host.docker.internal': 'host-gateway'}
        services['privacy-' + side] = helper
    services['prowlarr']['depends_on']['privacy-private'] = {'condition': 'service_healthy'}
    return hosts


def compile_model(source, env):
    if not isinstance(source, dict) or not isinstance(source.get('services'), dict):
        raise Refused('expected resolved Compose JSON')
    provider = env.get('PRIVACY_PROVIDER', '').lower()
    if provider not in ('warp', 'gluetun'):
        raise Refused('unknown privacy provider')
    path = safe_state(env, provider)
    services = source['services']
    if (any(n in services for n in ('vpn', 'privacy-gateway', 'privacy-guard', 'privacy-private', 'privacy-bridge'))
            or any(s.get('container_name') == 'vpn' for s in services.values() if isinstance(s, dict))):
        raise Refused('existing privacy namespace requires explicit teardown')
    if not isinstance(services.get('prowlarr'), dict):
        raise Refused('Prowlarr is required by this Compose topology')
    client = env.get('PREFERRED_TORRENT_CLIENT', '').strip().lower()
    if client not in ('transmission', 'qbittorrent'):
        raise Refused('PREFERRED_TORRENT_CLIENT must be explicit')
    if client not in services:
        raise Refused('selected torrent client is absent')
    optional = enabled(env, 'ENABLE_FLARESOLVERR', 'false')
    apps = [client, 'prowlarr'] + (['flaresolverr'] if optional else [])
    if optional and 'flaresolverr' not in services:
        raise Refused('enabled FlareSolverr is absent')
    if any(name in services and name not in apps for name in PORTS):
        raise Refused('an unselected workload remains active on a direct network')

    if not isinstance(source.get('name'), str) or source['name'] != env['COMPOSE_PROJECT_NAME']:
        raise Refused('resolved project name mismatch')
    model = copy.deepcopy(source)
    svcs = model['services']
    if provider != 'warp' and ('warp' in svcs or 'warp-resolver-init' in svcs):
        raise Refused('WARP owner cannot coexist with Gluetun in the resolved model')
    ports = []
    for name in apps:
        app = svcs[name]
        if name == 'prowlarr' and app.get('environment', {}).get('Prowlarr__Postgres__Host') == 'host.docker.internal':
            if app.pop('extra_hosts', None) != ['host.docker.internal=host-gateway']:
                raise Refused('expected only the explicit Docker host gateway')
        ports.append(management(app, name))
        if app.get('depends_on') or app.get('extra_hosts') or app.get('dns') and name not in ('prowlarr', 'flaresolverr'):
            raise Refused('unsupported workload dependency or DNS')
        for mount in app.get('volumes', []):
            target = mount.get('target', '') if isinstance(mount, dict) else ''
            if (not isinstance(target, str) or target == '/var/run/docker.sock'
                    or target.startswith(('/etc/', '/proc/', '/sys/', '/dev/'))):
                raise Refused('workload mount could override namespace protection')
        if name == 'prowlarr' and app.get('dns') not in (None, ['1.1.1.1', '1.0.0.1']):
            raise Refused('unreviewed Prowlarr DNS')
        app.pop('ports', None)
        app.pop('networks', None)
        app.pop('dns', None)
        # Docker's embedded 127.0.0.11 resolver can forward via host egress,
        # bypassing a tunnel firewall. A separately provisioned regular file
        # must contain only `nameserver 127.0.0.1` for Gluetun's local DNS.
        resolver = {
            'type': 'bind', 'source': str(Path(env['STATE_ROOT']) / 'privacy' / 'resolv.conf'),
            'target': '/etc/resolv.conf', 'read_only': True,
            'bind': {'create_host_path': False}}
        if provider == 'warp':
            resolver = {'type': 'volume', 'source': 'privacy-resolver', 'target': '/etc/resolv.conf',
                        'read_only': True, 'volume': {'subpath': 'resolv.conf'}}
        app.setdefault('volumes', []).append(resolver)
        app['network_mode'] = 'service:vpn'
        app['depends_on'] = {'vpn': {'condition': 'service_healthy', 'required': True}}
        # LinuxServer init must still chown app data and drop to PUID/PGID.
        app['cap_drop'] = ['NET_RAW', 'NET_ADMIN']
        app['security_opt'] = ['no-new-privileges:true']
        app['restart'] = 'no'
    if len({str(p['published']) for p in ports}) != len(ports):
        raise Refused('conflicting management ports')
    hosts = private_links(model, apps)
    # Compose emits the host gateway in list form but can require a mapping
    # when reading the resolved JSON back. Preserve unrelated entries as-is.
    for service in svcs.values():
        entries = service.get('extra_hosts')
        if isinstance(entries, list) and entries and all(v == 'host.docker.internal=host-gateway' for v in entries):
            service['extra_hosts'] = {'host.docker.internal': 'host-gateway'}
    if provider == 'warp':
        svcs['vpn'] = warp_gateway(model, apps, ports, path)
        svcs['vpn']['extra_hosts'] = hosts
        return model
    # No FIREWALL_OUTBOUND_SUBNETS, no host mode, no peer ports. Gluetun's
    # firewall owns the bridge interface, including during VPN reconnect.
    svcs['vpn'] = {
        'container_name': 'vpn', 'image': IMAGE, 'restart': 'unless-stopped',
        'extra_hosts': hosts,
        'labels': {'io.stackarr.privacy.provider': 'gluetun',
                   'io.stackarr.privacy.gateway': 'gluetun'},
        'cap_drop': ['ALL'], 'cap_add': ['NET_ADMIN', 'NET_RAW', 'CHOWN', 'SETUID', 'SETGID'],
        'devices': ['/dev/net/tun:/dev/net/tun'],
        'security_opt': ['no-new-privileges:true'],
        'environment': {
            'VPN_SERVICE_PROVIDER': 'custom', 'VPN_TYPE': 'wireguard',
            'FIREWALL': 'on', 'DNS_UPSTREAM_RESOLVER_TYPE': 'dot',
            'FIREWALL_INPUT_PORTS': ','.join(str(p['target']) for p in ports),
        },
        'volumes': [{'type': 'bind', 'source': path,
                     'target': '/gluetun/wireguard/wg0.conf', 'read_only': True,
                     'bind': {'create_host_path': False}}],
        'ports': ports,
        'networks': {'default': {'aliases': apps}},
        'healthcheck': {'test': ['CMD', '/gluetun-entrypoint', 'healthcheck'],
                        'interval': '10s', 'timeout': '5s', 'retries': 3, 'start_period': '30s'},
    }
    return model


def main():
    try:
        data = json.load(sys.stdin)
        result = compile_model(data, os.environ)
        # `compose config` already doubles dollars. Preserve those pairs and
        # escape only unmatched dollars in newly generated shell commands.
        def escape(value):
            if isinstance(value, str):
                return value.replace('$$', '$').replace('$', '$$')
            if isinstance(value, list):
                return [escape(x) for x in value]
            if isinstance(value, dict):
                return {k: escape(v) for k, v in value.items()}
            return value
        print(json.dumps(escape(result), separators=(',', ':')))
    except (ValueError, TypeError, KeyError, OverflowError, RecursionError):
        print('privacy routing refused: unsupported or unsafe Compose topology; no model emitted', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
