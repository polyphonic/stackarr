"""Conservative recovery journal for routes published by Stackarr.

Never infer ownership from a hostname or a Stackarr-looking application name. Only
record identities observed at a successful publish and compare them again before
removing anything. The tunnel and reusable policies are deliberately out of scope.
"""
import json
import os
import fcntl
import subprocess
import pathlib
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request


class ProviderError(Exception):
    pass


class Provider:
    def __init__(self, token):
        self.token = token

    def request(self, method, path, body=None):
        data = None if body is None else json.dumps(body).encode()
        base = os.environ.get('STACKARR_CLOUDFLARE_API_BASE', 'https://api.cloudflare.com/client/v4')
        req = urllib.request.Request(
            base + path,
            data=data,
            method=method,
            headers={'Authorization': 'Bearer ' + self.token, 'Content-Type': 'application/json'},
        )
        try:
            with urllib.request.urlopen(req, timeout=15) as response:
                payload = json.load(response)
        except urllib.error.HTTPError as error:
            if method == 'GET' and error.code == 404:
                return None
            raise ProviderError(f'Cloudflare {method} {path} failed: HTTP {error.code}') from error
        except (urllib.error.URLError, TimeoutError, ValueError) as error:
            raise ProviderError(f'Cloudflare {method} {path} failed: {error}') from error
        if payload.get('success') is False or 'result' not in payload:
            raise ProviderError(f'Cloudflare {method} {path} returned an unsuccessful response')
        return payload['result']


def load(file):
    if not file.exists():
        return []
    data = json.loads(file.read_text())
    if not isinstance(data, list):
        raise ValueError('Invalid Cloudflare ownership journal')
    return data


def save(file, entries):
    file.parent.mkdir(parents=True, exist_ok=True)
    fd, temp = tempfile.mkstemp(prefix='.cloudflare-routes-', dir=file.parent)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, 'w') as output:
            json.dump(entries, output, separators=(',', ':'))
            output.flush()
            os.fsync(output.fileno())
        os.replace(temp, file)
        directory = os.open(file.parent, os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def exact_ingress(config, hostname):
    if not isinstance(config, dict) or not isinstance(config.get('config'), dict) or not isinstance(config['config'].get('ingress'), list):
        raise ProviderError('Tunnel ingress unavailable; refusing to infer absence')
    ingress = config['config']['ingress']
    matches = [rule for rule in ingress if isinstance(rule, dict) and rule.get('hostname', '').lower() == hostname]
    return ingress, matches


def dns_records(provider, entry):
    path = '/zones/{}/dns_records?name={}'.format(entry['zone_id'], urllib.parse.quote(entry['hostname']))
    result = provider.request('GET', path)
    if not isinstance(result, list):
        raise ProviderError('DNS list unavailable; refusing to infer absence')
    return [record for record in result
            if record.get('name', '').lower() == entry['hostname']]


def dns_matches(record, entry):
    # An ID and CNAME target do not establish ownership after metadata edits.
    return isinstance(entry.get('dns_snapshot'), dict) and record == entry['dns_snapshot']


def check_owned_dns(provider, entry):
    if not isinstance(entry.get('dns_snapshot'), dict):
        raise ProviderError(f'DNS ownership snapshot missing for {entry["hostname"]}; manual review required')
    records = [r for r in dns_records(provider, entry) if r.get('id') == entry['dns_id']]
    if records and (len(records) != 1 or not dns_matches(records[0], entry)):
        raise ProviderError(f'DNS record for {entry["hostname"]} changed; preserving it for manual review')
    return records


def app_matches(app, entry):
    return (app.get('id') == entry['app_id'] and app.get('name') == entry['app_name']
            and app.get('domain', '').lower() == entry['hostname']
            and app.get('type') == 'self_hosted'
            and [item.get('id') for item in app.get('policies', [])] == entry['policy_ids']
            and (not entry.get('app_snapshot') or app == entry['app_snapshot']))


def cleanup_entry(provider, entry, save_progress):
    """Retry incomplete stages, and never interpret an unobservable resource as absent."""
    account, tunnel, hostname = entry['account_id'], entry['tunnel_id'], entry['hostname']
    # Validate the complete remaining ownership set before the first delete.
    app = None
    if entry.get('app_id') and not entry.get('app_done'):
        app = provider.request('GET', f'/accounts/{account}/access/apps/{entry["app_id"]}')
        if app is not None and not app_matches(app, entry):
            raise ProviderError(f'Access app for {hostname} changed; preserving it for manual review')
    url = f'/accounts/{account}/cfd_tunnel/{tunnel}/configurations'
    if not entry.get('ingress_done') and entry.get('ingress'):
        config = provider.request('GET', url)
        ingress, matches = exact_ingress(config, hostname)
        if len(matches) > 1 or (matches and matches[0] != entry['ingress']):
            raise ProviderError(f'Ingress for {hostname} changed; preserving it for manual review')
    if entry.get('dns_id') and not entry.get('dns_done'):
        records = check_owned_dns(provider, entry)
    # Remove publication first. An API error or uncertain readback must never
    # leave a publicly reachable hostname with its Access application deleted.
    if not entry.get('ingress_done') and entry.get('ingress'):
        url = f'/accounts/{account}/cfd_tunnel/{tunnel}/configurations'
        config = provider.request('GET', url)
        ingress, matches = exact_ingress(config, hostname)
        if len(matches) > 1 or (matches and matches[0] != entry['ingress']):
            raise ProviderError(f'Ingress for {hostname} changed; preserving it for manual review')
        if matches:
            new_config = dict(config.get('config', {}))
            new_config['ingress'] = [rule for rule in ingress if rule is not matches[0]]
            provider.request('PUT', url, {'config': new_config})
        _, remaining = exact_ingress(provider.request('GET', url), hostname)
        if remaining:
            raise ProviderError(f'Ingress for {hostname} still present after removal; preserving Access')
        entry['ingress_done'] = True
        save_progress()
    if entry.get('dns_id') and not entry.get('dns_done'):
        records = check_owned_dns(provider, entry)
        if records:
            provider.request('DELETE', f'/zones/{entry["zone_id"]}/dns_records/{entry["dns_id"]}')
        if any(r.get('id') == entry['dns_id'] for r in dns_records(provider, entry)):
            raise ProviderError(f'DNS for {hostname} still present after removal; preserving Access')
        entry['dns_done'] = True
        save_progress()
    if entry.get('app_id') and not entry.get('app_done'):
        # A retry may find stages already journaled; verify publication is
        # actually gone before removing the protection, even across runs.
        _, remaining = exact_ingress(provider.request('GET', url), hostname)
        if remaining or dns_records(provider, entry):
            raise ProviderError(f'Publication for {hostname} still present; preserving Access')
        path = f'/accounts/{account}/access/apps/{entry["app_id"]}'
        app = provider.request('GET', path)
        if app is not None:
            if not app_matches(app, entry):
                raise ProviderError(f'Access app for {hostname} changed; preserving it for manual review')
            provider.request('DELETE', path)
        if provider.request('GET', path) is not None:
            raise ProviderError(f'Access app for {hostname} still present after removal')
        entry['app_done'] = True
        save_progress()


def reconcile(provider, file, configured):
    entries = load(file)
    for entry in list(entries):
        if entry['hostname'] in configured:
            continue
        def progress():
            save(file, entries)
        cleanup_entry(provider, entry, progress)
        entries.remove(entry)
        save(file, entries)


def record_ingress(provider, file, account, tunnel, zone, hostname, target):
    config = provider.request('GET', f'/accounts/{account}/cfd_tunnel/{tunnel}/configurations')
    _, matches = exact_ingress(config, hostname)
    if len(matches) != 1 or matches[0].get('service') != target:
        raise ProviderError(f'Cannot journal ingress for {hostname}: exact target not found')
    entries = load(file)
    if any(e['hostname'] == hostname and (e['account_id'] != account or e['tunnel_id'] != tunnel)
           for e in entries):
        raise ProviderError(f'Ownership changed for {hostname}')
    entry = next((e for e in entries if e['hostname'] == hostname),
                 dict(account_id=account, tunnel_id=tunnel, zone_id=zone, hostname=hostname))
    if entry.get('ingress') and entry['ingress'] != matches[0]:
        raise ProviderError(f'Ingress ownership changed for {hostname}')
    entry['ingress'] = matches[0]
    save(file, [e for e in entries if e['hostname'] != hostname] + [entry])


def record_app(provider, file, account, tunnel, zone, hostname, app_id):
    app = provider.request('GET', f'/accounts/{account}/access/apps/{app_id}')
    if not app or app.get('domain', '').lower() != hostname or app.get('type') != 'self_hosted':
        raise ProviderError(f'Cannot journal Access app for {hostname}: identity mismatch')
    entries = load(file)
    if any(e['hostname'] == hostname and (e.get('app_id') not in (None, app_id)
                                            or e['account_id'] != account or e['tunnel_id'] != tunnel) for e in entries):
        raise ProviderError(f'Ownership changed for {hostname}; manual review required')
    entry = next((e for e in entries if e['hostname'] == hostname),
                 dict(account_id=account, tunnel_id=tunnel, zone_id=zone, hostname=hostname))
    entry.update(app_id=app_id, app_name=app.get('name'), app_snapshot=app,
                 policy_ids=[item.get('id') for item in app.get('policies', [])])
    save(file, [e for e in entries if e['hostname'] != hostname] + [entry])


def preflight(provider, file, account, tunnel, zone, hostname, target):
    entries = [e for e in load(file) if e['hostname'] == hostname]
    if entries and (len(entries) != 1 or entries[0]['account_id'] != account
                    or entries[0]['tunnel_id'] != tunnel or entries[0]['zone_id'] != zone):
        raise ProviderError(f'Ownership identity changed for {hostname}')
    config = provider.request('GET', f'/accounts/{account}/cfd_tunnel/{tunnel}/configurations')
    _, matches = exact_ingress(config, hostname)
    records = dns_records(provider, {'zone_id': zone, 'hostname': hostname})
    if len(matches) > 1 or len(records) > 1:
        raise ProviderError(f'Ambiguous remote route for {hostname}')
    if matches and (not entries or matches[0] != entries[0].get('ingress')):
        raise ProviderError(f'Ingress for {hostname} is external or was edited')
    if matches and matches[0].get('service') != target:
        raise ProviderError(f'Ingress target for {hostname} changed; explicit migration required')
    if records and (not entries or records[0].get('id') != entries[0].get('dns_id')
                    or not dns_matches(records[0], entries[0])):
        raise ProviderError(f'DNS for {hostname} is external or was edited')
    if entries and entries[0].get('dns_id') and not isinstance(entries[0].get('dns_snapshot'), dict):
        raise ProviderError(f'DNS ownership snapshot missing for {hostname}; manual review required')
    if entries and entries[0].get('app_id') and not entries[0].get('app_done'):
        app = provider.request('GET', f'/accounts/{account}/access/apps/{entries[0]["app_id"]}')
        if app is not None and not app_matches(app, entries[0]):
            raise ProviderError(f'Access app for {hostname} changed')

def record_dns(provider, file, account, tunnel, zone, hostname, dns_id, created='false'):
    entries = load(file)
    matching = [e for e in entries if e['hostname'] == hostname]
    if len(matching) != 1 or any(matching[0][key] != value for key, value in
                                  [('account_id', account), ('tunnel_id', tunnel), ('zone_id', zone)]):
        raise ProviderError(f'Cannot journal DNS without route ownership for {hostname}')
    records = [r for r in dns_records(provider, matching[0]) if r.get('id') == dns_id]
    if len(records) != 1 or records[0].get('type') != 'CNAME' or records[0].get('content', '').lower() != f'{tunnel}.cfargotunnel.com'.lower():
        raise ProviderError(f'DNS identity mismatch for {hostname}')
    if matching[0].get('dns_id') not in (None, dns_id):
        raise ProviderError(f'DNS ownership changed for {hostname}')
    if matching[0].get('dns_id') and not dns_matches(records[0], matching[0]):
        raise ProviderError(f'DNS ownership changed for {hostname}; manual review required')
    if not matching[0].get('dns_id') and created != 'true':
        raise ProviderError(f'DNS for {hostname} is external or unjournaled; refusing adoption')
    matching[0]['dns_id'] = dns_id
    matching[0]['dns_snapshot'] = records[0]
    save(file, entries)

def record(provider, file, account, tunnel, zone, hostname, target, app_id=''):
    config = provider.request('GET', f'/accounts/{account}/cfd_tunnel/{tunnel}/configurations')
    _, matches = exact_ingress(config, hostname)
    if len(matches) != 1 or matches[0].get('service') != target:
        raise ProviderError(f'Cannot journal ingress for {hostname}: exact target not found')
    records = [r for r in dns_records(provider, {'zone_id': zone, 'hostname': hostname})
               if r.get('type') == 'CNAME' and r.get('content', '').lower() == f'{tunnel}.cfargotunnel.com'.lower()]
    if len(records) != 1:
        raise ProviderError(f'Cannot journal DNS for {hostname}: unique tunnel CNAME not found')
    entry = dict(account_id=account, tunnel_id=tunnel, zone_id=zone, hostname=hostname,
                 ingress=matches[0], dns_id=records[0]['id'], dns_snapshot=records[0])
    if app_id:
        app = provider.request('GET', f'/accounts/{account}/access/apps/{app_id}')
        if not isinstance(app, dict) or app.get('domain', '').lower() != hostname or app.get('type') != 'self_hosted':
            raise ProviderError(f'Cannot journal Access app for {hostname}: identity mismatch')
        entry.update(app_id=app_id, app_name=app.get('name'), app_snapshot=app,
                     policy_ids=[item.get('id') for item in app.get('policies', [])])
    entries = load(file)
    for old in entries:
        if old['hostname'] == hostname and not app_id and old.get('app_id'):
            entry.update(app_id=old['app_id'], app_name=old['app_name'], policy_ids=old['policy_ids'])
            if old.get('app_snapshot'):
                entry['app_snapshot'] = old['app_snapshot']
        if old['hostname'] == hostname and old != entry:
            if old['account_id'] != account or old['tunnel_id'] != tunnel or old.get('app_id') != entry.get('app_id'):
                raise ProviderError(f'Ownership changed for {hostname}; manual review required')
            if (old.get('dns_id') != entry['dns_id'] or old.get('dns_snapshot') != entry['dns_snapshot']
                    or old.get('ingress') != entry['ingress']):
                raise ProviderError(f'Remote route changed for {hostname}; manual review required')
    save(file, [e for e in entries if e['hostname'] != hostname] + [entry])


def assert_empty(provider, file, account, tunnel):
    if load(file):
        raise ProviderError('Incomplete ownership cleanup')
    config = provider.request('GET', f'/accounts/{account}/cfd_tunnel/{tunnel}/configurations')
    ingress, _ = exact_ingress(config, '')
    if any(rule.get('hostname') or rule.get('service') != 'http_status:404' for rule in ingress):
        raise ProviderError('Tunnel contains external ingress; preserving shared tunnel')


def main():
    action, filename, *args = sys.argv[1:]
    if action == 'lock':
        lock = pathlib.Path(filename)
        lock.parent.mkdir(parents=True, exist_ok=True)
        with lock.open('a+') as handle:
            fcntl.flock(handle, fcntl.LOCK_EX)
            env = dict(os.environ, STACKARR_CLOUDFLARE_LOCKED='1')
            return subprocess.call(['bash', *args], env=env)
    provider = Provider(os.environ['CLOUDFLARE_API_TOKEN'])
    file = pathlib.Path(filename)
    if action == 'reconcile':
        reconcile(provider, file, {r['hostname'] for r in json.loads(args[0])})
    elif action == 'preflight':
        preflight(provider, file, *args)
    elif action == 'record_ingress':
        record_ingress(provider, file, *args)
    elif action == 'record_app':
        record_app(provider, file, *args)
    elif action == 'record_dns':
        record_dns(provider, file, *args)
    elif action == 'assert_empty':
        assert_empty(provider, file, *args)
    elif action == 'record':
        record(provider, file, *args)
    else:
        raise ValueError('Unknown ownership action')


if __name__ == '__main__':
    try:
        sys.exit(main() or 0)
    except (ProviderError, ValueError, KeyError) as error:
        print(f'Cloudflare route recovery held: {error}', file=sys.stderr)
        sys.exit(1)
