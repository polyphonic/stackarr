#!/usr/bin/env python3
"""Account-scoped, fail-closed Cloudflare One headless WARP enrollment.

Usage: python3 privacy_cloudflare.py check|ensure. No secrets in arguments or output.
The account API token stays on the controller; only the service credential goes
into STATE_ROOT/privacy/warp/mdm.xml. This does not configure routing or enroll.
"""
import json
import os
import re
import ssl
import stat
import sys
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

ACCOUNT = re.compile(r"[a-fA-F0-9]{32}\Z")
UUID = re.compile(r"[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}\Z")
PROJECT = re.compile(r"[a-z][a-z0-9_-]{2,39}\Z")
TEAM = re.compile(r"[a-z0-9][a-z0-9-]{1,62}\Z")
DURATION = "8760h"  # finite; operator must renew before expiry
APP_WRITABLE = {'type', 'name', 'domain', 'allowed_idps', 'session_duration',
                'auto_redirect_to_identity', 'custom_deny_url',
                'custom_non_identity_deny_url', 'custom_pages'}
APP_READONLY = {'id', 'uid', 'aud', 'created_at', 'updated_at', 'tags'}


class Refusal(Exception):
    pass


def require(condition, message):
    if not condition:
        raise Refusal(message)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class API:
    def __init__(self, account, token):
        self.prefix = 'https://api.cloudflare.com/client/v4/accounts/' + account
        self.token = token
        context = ssl.create_default_context()
        # The python.org macOS installer may have no OpenSSL certificate bundle.
        # Use the system trust store in that case, never disable verification.
        if (sys.platform == 'darwin' and not context.get_ca_certs()
                and not os.getenv('SSL_CERT_FILE') and not os.getenv('SSL_CERT_DIR')):
            context.load_verify_locations(cafile='/etc/ssl/cert.pem')
        self.opener = urllib.request.build_opener(NoRedirect(), urllib.request.HTTPSHandler(context=context))

    def request(self, method, path, body=None):
        require(path.startswith('/') and not path.startswith('//'), 'invalid API path')
        request = urllib.request.Request(
            self.prefix + path, method=method,
            data=json.dumps(body).encode() if body is not None else None,
            headers={'Authorization': 'Bearer ' + self.token, 'Accept': 'application/json',
                     'Content-Type': 'application/json'})
        try:
            with self.opener.open(request, timeout=20) as response:
                data = json.load(response)
        except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError, ValueError):
            raise Refusal('Cloudflare API request failed; check account scope and permissions') from None
        require(isinstance(data, dict) and data.get('success') is True and 'result' in data,
                'Cloudflare API returned an unsuccessful or malformed response')
        return data

    def get(self, path):
        return self.request('GET', path)['result']

    def pages(self, path):
        result = []
        for page in range(1, 101):
            suffix = ('&' if '?' in path else '?') + urllib.parse.urlencode({'page': page, 'per_page': 100})
            data = self.request('GET', path + suffix)
            info, rows = data.get('result_info'), data['result']
            if rows == [] and page == 1 and isinstance(info, dict) and info.get('total_count') == 0 and info.get('count') == 0:
                return []
            require(isinstance(rows, list) and isinstance(info, dict)
                    and type(info.get('page')) is int and info['page'] == page
                    and type(info.get('total_pages')) is int and page <= info['total_pages'] <= 100
                    and type(info.get('count')) is int and info['count'] == len(rows)
                    and type(info.get('per_page')) is int and info['per_page'] > 0,
                    'incomplete Access inventory pagination')
            result.extend(rows)
            if page == info['total_pages']:
                return result
        raise Refusal('Access inventory exceeds page bound')


def settings():
    env = os.environ
    account, project, token = (env.get(k, '') for k in
                               ('CLOUDFLARE_ACCOUNT_ID', 'COMPOSE_PROJECT_NAME', 'CLOUDFLARE_API_TOKEN'))
    require(bool(ACCOUNT.fullmatch(account)), 'invalid CLOUDFLARE_ACCOUNT_ID')
    require(bool(PROJECT.fullmatch(project)), 'invalid COMPOSE_PROJECT_NAME')
    root = Path(env.get('STATE_ROOT', ''))
    require(root.is_absolute() and '..' not in root.parts, 'absolute state path required')
    if not token:
        for file in (root / 'cloudflare-api-token', Path('/stackarr-state/cloudflare-api-token')):
            if file.is_file() and not file.is_symlink() and file.stat().st_mode & 0o077 == 0:
                token = file.read_text().strip()
                if token:
                    break
    require(bool(token) and token == token.strip() and not any(c in token for c in '\r\n'),
            'CLOUDFLARE_API_TOKEN is required')
    return account, project, token, root


def policy_refs(app):
    refs = app.get('policies')
    require(isinstance(refs, list), 'WARP app policy references unavailable')
    require(all(isinstance(p, dict) and UUID.fullmatch(str(p.get('id', '')))
                and p.get('reusable') is True and type(p.get('precedence')) is int
                and p['precedence'] >= 1 for p in refs), 'legacy or incomplete WARP policy references')
    require(len({p['id'] for p in refs}) == len(refs)
            and len({p['precedence'] for p in refs}) == len(refs)
            and [p['precedence'] for p in refs] == sorted(p['precedence'] for p in refs),
            'ambiguous WARP policy order')
    return [{'id': p['id'], 'precedence': p['precedence']} for p in refs]


def owned_policy(policy, name, token_id):
    return (isinstance(policy, dict) and policy.get('name') == name
            and policy.get('reusable') is True and policy.get('decision') == 'non_identity'
            and policy.get('include') == [{'service_token': {'token_id': token_id}}]
            and not policy.get('exclude') and not policy.get('require'))


def inventory(api, project):
    org = api.get('/access/organizations')
    require(isinstance(org, dict) and isinstance(org.get('auth_domain'), str)
            and org['auth_domain'].endswith('.cloudflareaccess.com'),
            'account organization unavailable')
    team = org['auth_domain'].removesuffix('.cloudflareaccess.com')
    require(bool(TEAM.fullmatch(team)), 'invalid organization team name')
    apps = api.pages('/access/apps')
    warp = [app for app in apps if isinstance(app, dict) and app.get('type') == 'warp']
    require(len(warp) == 1 and UUID.fullmatch(str(warp[0].get('id', ''))),
            'expected exactly one WARP enrollment application')
    app_id = warp[0]['id']
    app = api.get('/access/apps/' + app_id)
    require(isinstance(app, dict) and app.get('id') == app_id and app.get('type') == 'warp',
            'WARP enrollment app changed')
    refs = policy_refs(app)
    tokens = api.pages('/access/service_tokens')
    policies = api.pages('/access/policies')
    profiles = api.get('/devices/policies')
    require(isinstance(profiles, list), 'device profiles unavailable')
    token_name = project + '-warp-enrollment'
    policy_name = project + '-warp-service-auth'
    matching_tokens = [t for t in tokens if isinstance(t, dict) and t.get('name') == token_name]
    matching_policies = [p for p in policies if isinstance(p, dict) and p.get('name') == policy_name]
    require(len(matching_tokens) <= 1 and len(matching_policies) <= 1,
            'ambiguous owned Cloudflare resource names')
    token = matching_tokens[0] if matching_tokens else None
    policy = matching_policies[0] if matching_policies else None
    if token:
        require(UUID.fullmatch(str(token.get('id', ''))), 'owned token ID missing')
        token = api.get('/access/service_tokens/' + token['id'])
        require(isinstance(token, dict) and token.get('name') == token_name
                and token.get('enabled') is True and isinstance(token.get('client_id'), str)
                and token.get('duration') == DURATION and isinstance(token.get('expires_at'), str),
                'owned service token disabled, expired or drifted')
        from datetime import datetime, timezone
        try:
            expiry = datetime.fromisoformat(token['expires_at'].replace('Z', '+00:00'))
            require(expiry.tzinfo is not None and expiry > datetime.now(timezone.utc),
                    'owned service token expired')
        except ValueError:
            raise Refusal('owned service token expiry malformed') from None
    if policy:
        require(UUID.fullmatch(str(policy.get('id', ''))), 'owned policy ID missing')
        policy = api.get('/access/policies/' + policy['id'])
        require(token and owned_policy(policy, policy_name, token['id']),
                'owned policy differs or token unavailable')
        require(sum(p['id'] == policy['id'] for p in refs) <= 1,
                'duplicate owned policy attachment')
    # A wildcard Service Auth rule on *any* app could grant a newly minted token
    # access elsewhere. Fail closed rather than silently widening access.
    for candidate in apps:
        require(isinstance(candidate, dict) and UUID.fullmatch(str(candidate.get('id', ''))),
                'app inventory incomplete')
        detail = app if candidate['id'] == app_id else api.get('/access/apps/' + candidate['id'])
        require(isinstance(detail, dict) and isinstance(detail.get('policies'), list),
                'app policy inventory incomplete')
        for ref in detail['policies']:
            require(isinstance(ref, dict) and isinstance(ref.get('include'), list)
                    and ref.get('decision') in ('allow', 'deny', 'bypass', 'non_identity'),
                    'app policy selectors incomplete')
            if ref['decision'] == 'non_identity':
                require(bool(ref['include']) and all(
                    isinstance(rule, dict) and set(rule) == {'service_token'}
                    and isinstance(rule['service_token'], dict)
                    and set(rule['service_token']) == {'token_id'}
                    and UUID.fullmatch(str(rule['service_token']['token_id']))
                    for rule in ref['include']), 'broad Service Auth rule blocks safe provisioning')
                if token and candidate['id'] != app_id:
                    require(all(rule['service_token']['token_id'] != token['id']
                                for rule in ref['include']),
                            'owned token is authorized by a different application')
    return team, app, refs, token, policy


def private_file(root):
    # Never follow pre-existing symlinks or insecure parent components.
    require(root.is_dir() and not root.is_symlink() and root.resolve() == root
            and root.stat().st_mode & 0o022 == 0, 'state directory must not be group or world writable')
    repo = Path(__file__).resolve().parents[2]
    require(repo != root and repo not in root.parents, 'private state must be outside repository')
    parent = root
    for part in ('privacy', 'warp'):
        parent = parent / part
        if parent.is_symlink():
            raise Refusal('secret directory symlink refused')
        if not parent.exists():
            parent.mkdir(mode=0o700)
        require(parent.is_dir() and parent.stat().st_uid == os.getuid()
                and parent.stat().st_mode & 0o077 == 0, 'secret directory must be owner-private')
    path = parent / 'mdm.xml'
    if path.is_symlink():
        raise Refusal('MDM symlink refused')
    if path.exists():
        mode = path.lstat()
        require(stat.S_ISREG(mode.st_mode) and mode.st_uid == os.getuid()
                and mode.st_mode & 0o077 == 0, 'MDM file must be owner-private regular file')
    return path


def xml_content(team, client_id, secret):
    root = ET.Element('dict')
    for key, value in (('organization', team), ('auth_client_id', client_id),
                       ('auth_client_secret', secret)):
        ET.SubElement(root, 'key').text = key
        ET.SubElement(root, 'string').text = value
    return ET.tostring(root, encoding='unicode') + '\n'


def existing_mdm(path, team, client_id):
    try:
        root = ET.fromstring(path.read_bytes())
        require(root.tag == 'dict' and len(root) == 6, 'MDM structure drift')
        pairs = {root[i].text: root[i + 1].text for i in range(0, 6, 2)
                 if root[i].tag == 'key' and root[i + 1].tag == 'string'}
        require(set(pairs) == {'organization', 'auth_client_id', 'auth_client_secret'}
                and pairs['organization'] == team and pairs['auth_client_id'] == client_id
                and bool(pairs['auth_client_secret']), 'MDM identity mismatch')
    except (ET.ParseError, OSError):
        raise Refusal('MDM file unreadable or malformed') from None


def app_payload(app, refs):
    require(set(app) <= APP_WRITABLE | APP_READONLY | {'policies'}
            and app.get('tags') in (None, [])
            and isinstance(app.get('domain'), str) and bool(app['domain'])
            and isinstance(app.get('allowed_idps'), list)
            and isinstance(app.get('session_duration'), str)
            and type(app.get('auto_redirect_to_identity')) is bool,
            'WARP app has unsupported fields; refusing unsafe update')
    return {**{key: app[key] for key in APP_WRITABLE if key in app}, 'policies': refs}


def ensure(api, project, root):
    team, app, refs, token, policy = inventory(api, project)
    path = private_file(root)
    # Mesh updates this file in place. Keep its inode across reconciliations.
    resolver = path.with_name('resolv.conf')
    require(not resolver.is_symlink(), 'resolver symlink refused')
    if not resolver.exists():
        with resolver.open('x') as output:
            output.write('nameserver 127.0.2.2\nnameserver 127.0.2.3\n')
        resolver.chmod(0o644)
    mode = resolver.lstat()
    require(stat.S_ISREG(mode.st_mode) and mode.st_nlink == 1 and mode.st_size < 4096
            and mode.st_mode & 0o022 == 0, 'unsafe resolver file')
    entries = [row.split() for row in resolver.read_text().splitlines()
               if row.strip() and not row.lstrip().startswith('#')]
    require(entries == [['nameserver', '127.0.2.2'], ['nameserver', '127.0.2.3']], 'unexpected resolver')
    if token:
        require(path.exists(), 'owned token exists but private MDM file is missing; manual recovery required')
        existing_mdm(path, team, token['client_id'])
    else:
        require(not path.exists(), 'MDM exists without owned token; manual recovery required')
    require(not policy or token, 'orphaned policy')
    if policy and any(ref['id'] == policy['id'] for ref in refs):
        return 'enrollment credential and Service Auth policy already provisioned; routing not checked'
    # Validate every existing policy before changing the application.
    baseline = {}
    for ref in app['policies']:
        p = api.get('/access/policies/' + ref['id'])
        require(isinstance(p, dict) and p.get('reusable') is True and p.get('id') == ref['id'],
                'existing policy readback unavailable')
        baseline[ref['id']] = p
    app_payload(app, refs)
    require(not refs or refs[-1]['precedence'] < 100000,
            'no safe policy precedence available')
    require(api.get('/access/apps/' + app['id']) == app, 'app changed before provisioning')
    try:
        if not token:
            created = api.request('POST', '/access/service_tokens',
                                  {'name': project + '-warp-enrollment',
                                   'duration': DURATION, 'enabled': True})['result']
            require(isinstance(created, dict) and UUID.fullmatch(str(created.get('id', '')))
                    and created.get('name') == project + '-warp-enrollment'
                    and created.get('enabled') is True and created.get('duration') == DURATION
                    and isinstance(created.get('client_id'), str) and created['client_id']
                    and isinstance(created.get('client_secret'), str) and created['client_secret'],
                    'one-time service credential response incomplete; inspect account manually')
            # Write the one-time secret before any further API operation.
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_NOFOLLOW', 0), 0o600)
            with os.fdopen(fd, 'w') as stream:
                stream.write(xml_content(team, created['client_id'], created['client_secret']))
                stream.flush()
                os.fsync(stream.fileno())
            token = api.get('/access/service_tokens/' + created['id'])
            require(isinstance(token, dict) and token.get('client_id') == created['client_id']
                    and token.get('id') == created['id'] and token.get('enabled') is True,
                    'service token readback mismatch')
        if not policy:
            created = api.request('POST', '/access/policies',
                                  {'name': project + '-warp-service-auth',
                                   'decision': 'non_identity',
                                   'include': [{'service_token': {'token_id': token['id']}}]})['result']
            require(isinstance(created, dict) and UUID.fullmatch(str(created.get('id', ''))),
                    'policy creation response incomplete')
            policy = api.get('/access/policies/' + created['id'])
            require(owned_policy(policy, project + '-warp-service-auth', token['id'])
                    and policy.get('id') == created['id'], 'policy readback mismatch')
        if not any(ref['id'] == policy['id'] for ref in refs):
            require(api.get('/access/apps/' + app['id']) == app, 'app changed before policy attachment')
            for pid, previous in baseline.items():
                require(api.get('/access/policies/' + pid) == previous, 'existing policy changed')
            precedence = refs[-1]['precedence'] + 1 if refs else 1
            desired = refs + [{'id': policy['id'], 'precedence': precedence}]
            api.request('PUT', '/access/apps/' + app['id'], app_payload(app, desired))
            after = api.get('/access/apps/' + app['id'])
            require(isinstance(after, dict) and set(after) == set(app)
                    and all(after[k] == app[k] for k in app if k not in ('policies', 'updated_at'))
                    and policy_refs(after) == desired,
                    'WARP app readback differs; inspect before retry')
            for pid, previous in baseline.items():
                require(api.get('/access/policies/' + pid) == previous, 'existing policy changed after attachment')
        return 'enrollment credential and scoped Service Auth policy provisioned; routing not checked'
    except (Refusal, OSError, ValueError, KeyError, TypeError):
        raise Refusal('provisioning stopped; inspect owned token, policy, WARP app and private MDM file before retry') from None


def run(command):
    account, project, secret, root = settings()
    api = API(account, secret)
    if command == 'check':
        team, app, refs, token, policy = inventory(api, project)
        # Read-only: never touch STATE_ROOT/privacy or write Cloudflare objects.
        require(not policy or any(ref['id'] == policy['id'] for ref in refs),
                'owned Service Auth policy is not attached to WARP app')
        if not policy:
            app_payload(app, refs)
        if token and policy:
            status = 'scoped enrollment policy present'
        elif token:
            status = 'service token present; enrollment policy incomplete'
        else:
            status = 'enrollment not provisioned'
        return ('account, enrollment app, service tokens and device profiles readable; '
                + status + '; write permissions and routing not verified')
    return ensure(api, project, root)


def main(argv=None):
    args = sys.argv[1:] if argv is None else argv
    if len(args) != 1 or args[0] not in ('check', 'ensure'):
        print(json.dumps({'ok': False, 'message': 'usage: privacy_cloudflare.py check|ensure'}))
        return 2
    try:
        message = run(args[0])
        print(json.dumps({'ok': True, 'message': message}))
        return 0
    except (Refusal, OSError, ValueError, TypeError, KeyError):
        # Never include server responses, request URLs, paths or credentials in stdout.
        print(json.dumps({'ok': False, 'message': 'Cloudflare preflight/provision refused; inspect permissions and owned resources safely'}))
        return 1


if __name__ == '__main__':
    sys.exit(main())
