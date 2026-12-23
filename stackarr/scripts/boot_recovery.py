"""Recover an interrupted, storage-enrolled Compose project at macOS login.

No Compose invocation, new containers, image changes or restart policy edits.
Docker records the interrupted VM's exits together when restoring its state.
An isolated exit, a clean stop or a monitor stop is not a reboot signal.
"""
import datetime
import fcntl
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
from typing import NamedTuple

SCRIPTS = Path(__file__).resolve().parent
GATEWAYS = {'warp', 'gluetun'}
PROTECTED = {'transmission', 'qbittorrent', 'prowlarr', 'flaresolverr'}
ONESHOTS = {'app-updater', 'image-cleanup', 'warp-resolver-init', 'database-init', 'warp-client-init'}
FIRST = ('database', 'redis', 'youtarr-db', 'mosquitto', 'stackarr', 'warp', 'gluetun')


class Hold(Exception):
    """Only fixed diagnostics and validated service names may leave this process."""


def require(ok, reason):
    if not ok:
        raise Hold(reason)


class Container(NamedTuple):
    name: str
    cid: str
    phase: str
    code: int
    oom: bool
    restart: str
    started: float
    finished: float
    health: str
    network: str
    gateway: str
    depends: str
    networks: dict
    binds: tuple


def vm_shutdown(item, boot):
    # A process can handle SIGTERM before Docker records the other VM exits.
    # Neither 143 alone nor proximity to a reboot proves this was a VM stop.
    if not (item.phase == 'exited' and item.code == 143 and not item.oom and item.restart == 'no'
            and 0 < item.started < boot - 120 <= item.finished < boot):
        return False
    log = Path.home() / '.orbstack/log/vmgr.1.log'
    try:
        if log.is_symlink() or not log.is_file():
            return False
        with log.open('rb') as stream:
            info = os.fstat(stream.fileno())
            if not item.finished <= info.st_mtime < boot:
                return False
            stream.seek(max(0, info.st_size - 65536))
            lines = stream.read(65536).decode('utf-8', 'replace').splitlines()
    except OSError:
        return False
    # The previous VM's supervisor timestamps are UTC with one-second resolution.
    times = {time.strftime('%m-%d %H:%M:%S', time.gmtime(int(item.finished) - i)) for i in range(1, 11)}
    shutdown = False
    for line in lines:
        event = re.fullmatch(r'📦 scon \| time="([0-9: -]+)" level=info msg=(.*)', line)
        if not event or event[1] not in times:
            continue
        if event[2] == '"stopping all containers"':
            shutdown = True
        elif shutdown and event[2] == '"stopping container" container=docker':
            return True
    return False


def cohort(rows, boot):
    candidates = [r for r in rows.values() if r.phase == 'exited' and r.code == 255
                  and not r.oom and r.restart == 'no' and 0 < r.started < boot <= r.finished <= boot + 900]
    if len(candidates) < 2:
        return []
    require(max(r.finished for r in candidates) - min(r.finished for r in candidates) < 2,
            'ambiguous exit groups; review stopped services')
    candidates.extend(r for r in rows.values() if vm_shutdown(r, boot))
    return sorted(candidates, key=lambda r: (FIRST.index(r.name) if r.name in FIRST else len(FIRST),
                                             r.name == 'pulsarr', r.name))


def dependencies(item):
    for dep in item.depends.split(','):
        if not dep:
            continue
        parts = dep.split(':')
        require(len(parts) >= 2 and parts[1] in ('service_started', 'service_healthy'),
                'unsupported startup dependency: ' + item.name)
        yield parts[0], parts[1]


def startup_order(pending, running):
    # Compose labels describe this installation, not the full optional catalog.
    # Keep the existing priority for otherwise independent services.
    available = set(running)
    remaining = list(pending)
    ordered = []
    while remaining:
        for item in remaining:
            if all(name in available for name, _ in dependencies(item)):
                remaining.remove(item)
                available.add(item.name)
                ordered.append(item)
                break
        else:
            raise Hold('missing, stopped or cyclic startup dependency: ' + remaining[0].name)
    return ordered


def check_privacy(rows, provider):
    require(provider in GATEWAYS | {'off'}, 'unknown privacy provider')
    owners = GATEWAYS.intersection(rows)
    if provider == 'off':
        require(not owners and not any(rows[n].network.startswith('container:') for n in PROTECTED.intersection(rows)),
                'privacy configuration changed')
        return
    require(owners == {provider} and rows[provider].gateway == provider, 'unmanaged or missing gateway')
    require('prowlarr' in rows and len({'qbittorrent', 'transmission'}.intersection(rows)) == 1,
            'incomplete privacy project')
    for name in PROTECTED.intersection(rows):
        require(rows[name].network == 'container:' + rows[provider].cid, 'wrong VPN attachment: ' + name)


def recover(ops, boot):
    ops.proof()
    original = ops.inventory()
    require(original, 'no existing managed services')
    pending = cohort(original, boot)
    count = len(pending)
    ids = {n: r.cid for n, r in original.items()}
    running = {n for n, r in original.items() if r.phase == 'running'}

    def refresh():
        live = ops.inventory()
        require({n: r.cid for n, r in live.items()} == ids, 'project generation changed')
        require(all(live[n].phase == 'running' for n in running), 'service stopped during recovery')
        return live

    def start(item):
        ops.proof()
        live = refresh()
        require(live[item.name] == item, 'stop state changed: ' + item.name)
        if item.name in PROTECTED and ops.provider != 'off':
            check_privacy(live, ops.provider)
            ops.verify_gateway(live[ops.provider])
        ops.start(item.cid)
        running.add(item.name)

    # A bundled database cannot supply authoritative settings while stopped.
    # Start only its verified pre-existing ID before reading those settings.
    if pending and pending[0].name == 'database':
        start(pending.pop(0))
    if 'database' in original:
        require('database' in running and ops.ready(original['database']), 'database not ready')
    ops.load_settings(original.get('database'))
    check_privacy(original, ops.provider)
    for item in startup_order(pending, running):
        for name, condition in dependencies(item):
            if condition == 'service_healthy':
                require(ops.ready(original[name]), 'dependency not healthy: ' + name)
        start(item)
        if item.name == 'pulsarr' and not ops.ready(item):
            # Only retry a plugin timeout from the exact start we just issued.
            failed = ops.inventory()['pulsarr']
            require(failed.cid == item.cid and failed.started >= boot and failed.phase == 'exited'
                    and failed.code == 1 and not failed.oom and ops.plugin_timeout(failed), 'Pulsarr failed startup')
            running.remove(item.name)
            ops.backoff()
            start(failed)
            require(ops.ready(failed), 'Pulsarr retry failed')
    live = refresh()
    stopped = sorted(set(live) - running)
    require(not stopped, 'preserved stopped services: ' + ', '.join(stopped))
    if ops.provider != 'off':
        ops.verify_gateway(live[ops.provider])
        if ops.provider == 'warp':
            ops.verify_returns(live)
    print(f'Login verified {len(live)} running services. Recovered {count}.')


def timestamp(value):
    if value.startswith('0001-'):
        return 0
    # Docker uses RFC3339Nano. Normalize fractional seconds for older Python.
    normalized = re.sub(r'\.(\d+)', lambda m: '.' + m[1][:6].ljust(6, '0'), value)
    return datetime.datetime.fromisoformat(normalized.replace('Z', '+00:00')).timestamp()


def command(*args, timeout=60):
    return subprocess.check_output(args, text=True, timeout=timeout, stderr=subprocess.DEVNULL).strip()


# Select only lifecycle metadata. Do not load Docker Config.Env or health logs.
FIELDS = ('Id', 'State.Status', 'State.ExitCode', 'State.OOMKilled', 'State.StartedAt', 'State.FinishedAt',
          'HostConfig.RestartPolicy.Name', 'HostConfig.NetworkMode', 'Mounts', 'NetworkSettings.Networks')
LABELS = ('project', 'service', 'oneoff', 'project.working_dir', 'config-hash', 'depends_on')
FORMAT = '[' + ','.join(['{{json .' + k + '}}' for k in FIELDS] + [
    '{{json (index .Config.Labels "com.docker.compose.' + k + '")}}' for k in LABELS] + [
    '{{json (index .Config.Labels "io.stackarr.privacy.gateway")}}',
    '{{with index .State "Health"}}{{json .Status}}{{else}}""{{end}}']) + ']'


class Host:
    def __init__(self, project):
        self.project = project
        self.state = Path(os.environ['STATE_ROOT'])
        self.directory = Path(os.environ['STACKARR_COMPOSE_PROJECT_DIR'])
        self.policy = self.state / 'storage-policy.json'
        self.provider = os.environ.get('PRIVACY_PROVIDER', 'off')
        self.override = self.directory / 'storage-override.json'
        self.services, self.catalog = self.managed_services()
        require(self.state.is_absolute() and self.directory.is_absolute() and
                not (self.state / 'warp-routing-active').exists(), 'unsupported installation layout')
        fd = int(os.environ['STACKARR_MAINTENANCE_LOCK_FD'])
        require(os.path.samestat(os.fstat(fd), (self.state / 'maintenance.lock').stat()), 'invalid lock')
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def managed_services(self):
        require(not self.override.is_symlink(), 'unexpected storage override')
        model = json.loads(self.override.read_text())
        services = model['services']
        require(isinstance(services, dict) and services, 'invalid managed service inventory')
        selected = model.get('x-stackarr-login-services')
        require(isinstance(selected, list) and selected and all(
            isinstance(name, str) and name in services and services[name].get('restart') == 'no'
            for name in selected), 'missing or invalid login inventory; refresh the guarded Compose project')
        return set(selected), set(services)

    def proof(self):
        require(not self.policy.is_symlink() and str(self.policy) == os.environ['STACKARR_STORAGE_POLICY'],
                'unexpected storage policy')
        command('node', str(SCRIPTS / 'storage-control.cjs'), 'boot-check', str(self.policy), self.project)

    def inventory(self):
        expected = (self.services, self.catalog)
        if self.managed_services() != expected:
            # A concurrent legacy renderer can briefly publish bootstrap profiles.
            # Never adopt a different selection, retry a start, or ignore bad input.
            print('Login inventory changed; waiting for the original selection', file=sys.stderr, flush=True)
            for delay in (1, 2, 4, 4, 4):
                time.sleep(delay)
                if self.managed_services() == expected:
                    self.proof()
                    if self.managed_services() == expected:
                        break
            else:
                raise Hold('managed service set changed during recovery')
        ids = command('docker', 'ps', '-aq', '--no-trunc', '--filter',
                      'label=com.docker.compose.project=' + self.project).split()
        require(ids and all(re.fullmatch('[a-f0-9]{64}', cid) for cid in ids), 'no existing project')
        rows = {}
        lines = command('docker', 'inspect', '--format', FORMAT, *ids).splitlines()
        require(len(lines) == len(ids), 'incomplete Docker inventory')
        for expected, line in zip(ids, lines):
            (cid, phase, code, oom, started, finished, restart, mode, mounts, networks,
             project, name, oneoff, directory, digest, depends, gateway, health) = json.loads(line)
            require(cid == expected and project == self.project, 'unexpected Docker owner')
            if oneoff == 'True' or name in ONESHOTS:
                continue
            require(oneoff == 'False' and directory == str(self.directory) and name not in rows
                    and re.fullmatch('[a-f0-9]{64}', digest) and re.fullmatch('[a-z][a-z0-9-]*', name),
                    'unexpected Compose generation')
            # Privacy gateways are applied separately from normal app profiles.
            if name not in self.services and not (name == gateway == self.provider and name in GATEWAYS):
                # A retired profile may have an old stopped container. Never
                # start it or require its retired bind paths to recover other apps.
                require(name in self.catalog and phase == 'exited', 'unmanaged service: ' + name)
                continue
            binds = tuple(m['Source'] for m in mounts if m['Type'] == 'bind' and m['Source'] != '/var/run/docker.sock')
            require(all(Path(p).is_absolute() and Path(p).exists() for p in binds), 'missing bind: ' + name)
            rows[name] = Container(name, cid, phase, code, oom, restart, timestamp(started), timestamp(finished),
                                   health, mode, gateway, depends, networks, binds)
        return rows

    def start(self, cid):
        command('docker', 'start', cid)

    def ready(self, item):
        deadline = time.monotonic() + 180
        while True:
            now = self.inventory()[item.name]
            if now.cid != item.cid or now.phase != 'running':
                return False
            if now.health == 'healthy':
                return True
            if not now.health and item.name == 'pulsarr':
                if command('docker', 'exec', item.cid, 'node', '-e',
                           "fetch('http://127.0.0.1:'+(process.env.listenPort||3003)+'/health',"
                           "{signal:AbortSignal.timeout(3000)}).then(r=>console.log(r.status)).catch(()=>{})") == '200':
                    return True
            if time.monotonic() >= deadline:
                return False
            time.sleep(3)

    def load_settings(self, database):
        if database:
            # Never run compose exec: it prepares a fresh generated project.
            result = command('docker', 'exec', database.cid, 'psql', '-XAt', '-v', 'ON_ERROR_STOP=1',
                             '-U', os.environ.get('DATABASE_SUPERUSER') or 'postgres',
                             '-d', os.environ.get('STACKARR_POSTGRES_DATABASE') or 'stackarr-main',
                             '-c', "select value::json->>'PRIVACY_PROVIDER' from app_settings "
                                   "where key='stackarr.runtimeConfig'")
            require((result or 'off') == self.provider, 'saved privacy selection differs from installation')
        elif os.environ.get('STACKARR_DATABASE_MODE') == 'postgres':
            require(os.environ.get('STACKARR_BOOT_DATABASE_READY') == 'true', 'host database unavailable')

    def verify_gateway(self, gateway):
        require(self.ready(gateway), 'VPN gateway not healthy')
        if gateway.name == 'warp':
            rules = command('docker', 'exec', gateway.cid, 'nft', 'list', 'chain', 'inet', 'stackarr_privacy', 'out')
            require('policy drop' in rules and gateway.cid in rules and 'ct direction reply' in rules,
                    'WARP guard unavailable')

    def verify_returns(self, rows):
        for name in ('stackarr', 'sonarr', 'radarr', 'sonarr4k', 'radarr4k', 'cleanuparr', 'lidarr'):
            if name not in rows:
                continue
            common = rows[name].networks.keys() & rows['warp'].networks.keys()
            require(len(common) == 1, 'missing or ambiguous management network: ' + name)
            ip = rows[name].networks[next(iter(common))]['IPAddress']
            route = command('docker', 'exec', rows['prowlarr'].cid, 'ip', 'route', 'get', ip)
            require(' dev eth0 ' in route, 'WARP management return missing: ' + name)

    def plugin_timeout(self, item):
        output = subprocess.run(['docker', 'logs', '--since', str(int(item.started)), '--tail', '80', item.cid],
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=15, check=True).stdout
        return b'Plugin did not start in time' in output

    def backoff(self):
        time.sleep(15)


if __name__ == '__main__':
    try:
        require(sys.platform == 'darwin' and os.environ.get('STACKARR_RUN_SOURCE') == 'startup',
                'requires the macOS login agent')
        match = re.search(r'\bsec = (\d+)', command('/usr/sbin/sysctl', '-n', 'kern.boottime'))
        if not match:
            raise Hold('cannot determine current boot')
        recover(Host(sys.argv[1]), int(match[1]))
    except Exception as exc:
        print('Login recovery blocked:', str(exc) if isinstance(exc, Hold) else type(exc).__name__, file=sys.stderr)
        sys.exit(1)
