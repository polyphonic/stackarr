#!/usr/bin/env python3
"""Explicit, signed complete-snapshot trigger for a dedicated Friends Access policy.

No Plex membership event is assumed. The caller is responsible for obtaining and
validating a complete membership snapshot; this command never queries Plex.
"""
import argparse
import fcntl
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import time
import urllib.error
import urllib.request

EMAIL = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
ID = re.compile(r"^[a-zA-Z0-9_-]{1,128}$")


class Refused(Exception):
    pass


def emails(values):
    if not isinstance(values, list) or len(values) > 1000:
        raise Refused('Expected at most 1000 email addresses')
    result = set()
    for value in values:
        if not isinstance(value, str) or not EMAIL.fullmatch(value.strip()):
            raise Refused('Invalid email address in snapshot or pins')
        result.add(value.strip().lower())
    return sorted(result)


def config(env):
    if env.get('CLOUDFLARE_FRIENDS_RECONCILE_ENABLED') != 'true':
        raise Refused('Friends reconciliation is disabled')
    account, policy = (env.get(k, '') for k in ('CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_FRIENDS_POLICY_ID'))
    apps = env.get('CLOUDFLARE_FRIENDS_APP_IDS', '').split(',')
    if not account or not ID.fullmatch(account) or not ID.fullmatch(policy) or not apps or any(not ID.fullmatch(a.strip()) for a in apps):
        raise Refused('Configure an explicit account, Friends policy ID and permitted app IDs')
    app_ids = set(a.strip() for a in apps)
    if len(app_ids) != len(apps):
        raise Refused('Duplicate permitted app IDs')
    secret_file = Path(env.get('CLOUDFLARE_FRIENDS_HOOK_SECRET_FILE', ''))
    if not secret_file.is_file() or secret_file.stat().st_mode & 0o077:
        raise Refused('Hook secret file must exist and be private (mode 0600)')
    secret = secret_file.read_bytes().strip()
    if len(secret) < 32:
        raise Refused('Hook secret must be at least 32 bytes')
    pins = emails([v.strip() for v in env.get('CLOUDFLARE_FRIENDS_PINNED_EMAILS', '').split(',') if v.strip()])
    if not pins:
        raise Refused('Configure at least one pinned owner email')
    token_file = Path(env.get('CLOUDFLARE_FRIENDS_API_TOKEN_FILE', ''))
    if not token_file.is_file() or token_file.stat().st_mode & 0o077:
        raise Refused('Cloudflare API token file must exist and be private (mode 0600)')
    token = token_file.read_text().strip()
    if not token:
        raise Refused('Cloudflare API token is empty')
    state = Path(env.get('STATE_ROOT', '')) / 'friends-access-reconcile.json'
    return account, policy, app_ids, pins, secret, token, state


def authenticate(raw, signature, secret, now):
    if len(raw) > 100000 or not re.fullmatch(r'[0-9a-f]{64}', signature):
        raise Refused('Invalid signed trigger')
    expected = hmac.new(secret, raw, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, signature):
        raise Refused('Invalid signed trigger')
    try:
        payload = json.loads(raw)
    except ValueError as exc:
        raise Refused('Invalid JSON trigger') from exc
    if not isinstance(payload, dict) or set(payload) != {'timestamp', 'nonce', 'complete', 'emails'}:
        raise Refused('Trigger must specify timestamp, nonce, complete and emails')
    if type(payload['timestamp']) is not int or abs(now - payload['timestamp']) > 300:
        raise Refused('Expired trigger')
    if not isinstance(payload['nonce'], str) or not re.fullmatch(r'[a-zA-Z0-9_-]{16,128}', payload['nonce']):
        raise Refused('Invalid nonce')
    if payload['complete'] is not True:
        raise Refused('Partial lists cannot revoke or update the policy')
    return payload['nonce'], emails(payload['emails'])


class Provider:
    def __init__(self, token):
        self.token = token

    def request(self, method, path, body=None):
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request('https://api.cloudflare.com/client/v4' + path, data=data, method=method,
                                     headers={'Authorization': 'Bearer ' + self.token, 'Content-Type': 'application/json'})
        try:
            with urllib.request.urlopen(req, timeout=15) as response:
                payload = json.load(response)
        except (urllib.error.HTTPError, urllib.error.URLError, ValueError) as exc:
            raise Refused(f'Cloudflare {method} failed') from exc
        if not payload.get('success') or 'result' not in payload:
            raise Refused(f'Cloudflare {method} returned an unsuccessful response')
        return payload


def policy_emails(policy):
    if (policy.get('decision') != 'allow' or policy.get('exclude') or policy.get('require') or
        any(policy.get(k) for k in ('approval_required', 'approval_groups', 'isolation_required',
                                    'purpose_justification_required', 'purpose_justification_prompt'))):
        raise Refused('Friends policy must be a simple allow policy')
    rules = policy.get('include')
    if not isinstance(rules, list) or any(not isinstance(r, dict) or set(r) != {'email'} or
        not isinstance(r['email'], dict) or set(r['email']) != {'email'} for r in rules):
        raise Refused('Friends policy contains non-email rules')
    return emails([r['email']['email'] for r in rules])


def save(state, content):
    state.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(prefix='.friends-access-', dir=state.parent)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, 'w') as stream:
            json.dump(content, stream, sort_keys=True)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(name, state)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def reconcile(provider, account, policy_id, app_ids, pins, state, nonce, incoming, now):
    incoming = emails(incoming)
    # The lock includes the provider round trip and journal write; duplicate deliveries
    # cannot race. Never infer that a truncated app listing proves isolation.
    state.parent.mkdir(parents=True, exist_ok=True)
    with open(str(state) + '.lock', 'a+') as lock:
        os.fchmod(lock.fileno(), 0o600)
        fcntl.flock(lock, fcntl.LOCK_EX)
        previous = json.loads(state.read_text()) if state.exists() else None
        if previous and (previous.get('account') != account or previous.get('policy') != policy_id or
                         set(previous.get('apps', [])) != app_ids):
            raise Refused('Journal binding changed; manual migration required')
        seen = {n: t for n, t in (previous or {}).get('nonces', {}).items() if now - t <= 600}
        if nonce in seen:
            raise Refused('Replayed trigger')
        prefix = f'/accounts/{account}/access'
        policy = provider.request('GET', f'{prefix}/policies/{policy_id}')['result']
        if policy.get('id') != policy_id or policy.get('name') != 'Friends':
            raise Refused('Explicit Friends policy identity does not match')
        current = policy_emails(policy)
        page = 1
        found = set()
        while True:
            response = provider.request('GET', f'{prefix}/apps?per_page=100&page={page}')
            apps = response['result']
            info = response.get('result_info')
            if not isinstance(apps, list) or not isinstance(info, dict) or type(info.get('total_pages')) is not int or info['total_pages'] < page:
                raise Refused('Incomplete Access app inventory')
            for app in apps:
                linked = app.get('policies')
                if not isinstance(linked, list):
                    raise Refused('Access app policy attachment unknown')
                ids = [p.get('id') for p in linked if isinstance(p, dict)]
                if policy_id in ids:
                    if app.get('id') not in app_ids or app.get('type') != 'self_hosted' or ids != [policy_id]:
                        raise Refused('Friends policy is shared with a non-permitted or mixed-policy app')
                    found.add(app['id'])
            if page == info['total_pages']:
                break
            page += 1
        if found != app_ids:
            raise Refused('Friends policy is not attached to exactly the permitted apps')
        old_synced = set((previous or {}).get('synced', []))
        old_pins = set((previous or {}).get('pinned', []))
        # First adoption pins all pre-existing entries rather than attributing them
        # to the connector. Later out-of-band additions are also pinned, never revoked.
        pinned = set(pins) | old_pins | (set(current) - old_synced)
        if previous and not (set(previous['synced']) | old_pins).issubset(set(current)):
            raise Refused('Remote policy drifted since last sync; manual review required')
        desired = sorted(pinned | set(incoming))
        if desired != current:
            body = {'name': 'Friends', 'decision': 'allow',
                    'include': [{'email': {'email': email}} for email in desired],
                    'exclude': [], 'require': [], 'session_duration': policy.get('session_duration', '24h')}
            provider.request('PUT', f'{prefix}/policies/{policy_id}', body)
            verified = provider.request('GET', f'{prefix}/policies/{policy_id}')['result']
            if verified.get('id') != policy_id or policy_emails(verified) != desired:
                raise Refused('Policy update could not be verified; journal not advanced')
        seen[nonce] = now
        save(state, {'account': account, 'policy': policy_id, 'apps': sorted(app_ids),
                     'pinned': sorted(pinned), 'synced': incoming, 'nonces': seen})
        return {'changed': desired != current, 'allowed_count': len(desired),
                'synced_count': len(incoming), 'pinned_count': len(pinned)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('snapshot', help='path to signed complete-snapshot JSON')
    parser.add_argument('signature', help='hex HMAC-SHA256 of exact snapshot file bytes')
    args = parser.parse_args()
    try:
        account, policy, apps, pins, secret, token, state = config(os.environ)
        raw = Path(args.snapshot).read_bytes()
        now = int(time.time())
        nonce, incoming = authenticate(raw, args.signature, secret, now)
        result = reconcile(Provider(token), account, policy, apps, pins, state, nonce, incoming, now)
        print(json.dumps(result))
    except (Refused, OSError, KeyError, TypeError, ValueError) as exc:
        print(f'Friends reconciliation refused: {exc}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
