"""Validate the subset of provider WireGuard files Gluetun can consume. No wg-quick hooks."""
import base64
import configparser
import ipaddress
import os
from pathlib import Path
import re
import sys
import tempfile


def profile(text):
    if not text or len(text) > 16384 or '\x00' in text:
        raise ValueError
    cfg = configparser.ConfigParser(interpolation=None, delimiters=('=',), strict=True,
                                    inline_comment_prefixes=('#', ';'))
    cfg.optionxform = lambda optionstr: optionstr
    cfg.read_string(text)
    if cfg.sections() != ['Interface', 'Peer'] or cfg.defaults():
        raise ValueError
    client, peer = cfg['Interface'], cfg['Peer']
    if (set(client) - {'PrivateKey', 'Address', 'DNS', 'MTU', 'ListenPort'} or
            set(peer) - {'PublicKey', 'PresharedKey', 'Endpoint', 'AllowedIPs', 'PersistentKeepalive'}):
        raise ValueError
    for key in (client['PrivateKey'], peer['PublicKey'], peer.get('PresharedKey', client['PrivateKey'])):
        raw = base64.b64decode(key, validate=True)
        if len(raw) != 32 or not any(raw) or base64.b64encode(raw).decode() != key:
            raise ValueError
    address = [ipaddress.ip_interface(item.strip()) for item in client['Address'].split(',')]
    if not any(ip.version == 4 for ip in address) or any('%' in str(ip) for ip in address):
        raise ValueError
    ip, port = peer['Endpoint'].rsplit(':', 1)
    if not ipaddress.IPv4Address(ip).is_global or not re.fullmatch('[0-9]{1,5}', port) or not 1 <= int(port) <= 65535:
        raise ValueError
    routes = {item.strip() for item in peer['AllowedIPs'].split(',')}
    if '0.0.0.0/0' not in routes or routes - {'0.0.0.0/0', '::/0'}:
        raise ValueError
    # Emit only supported data, never comments, helper commands or a provider DNS override.
    result = ['[Interface]', 'PrivateKey = ' + client['PrivateKey'],
              'Address = ' + ', '.join(map(str, address)), '', '[Peer]',
              'PublicKey = ' + peer['PublicKey'], 'Endpoint = ' + peer['Endpoint'],
              'AllowedIPs = ' + ', '.join(sorted(routes))]
    if 'PresharedKey' in peer:
        result.append('PresharedKey = ' + peer['PresharedKey'])
    return '\n'.join(result) + '\n'


def install(root, content):
    if not root.is_absolute():
        raise ValueError
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    directory = root
    for name in ('privacy', 'gluetun'):
        directory = directory / name
        directory.mkdir(mode=0o700, exist_ok=True)
        if directory.is_symlink() or not directory.is_dir() or directory.stat().st_mode & 0o077:
            raise ValueError
    resolver = directory.parent / 'resolv.conf'
    if resolver.is_symlink():
        raise ValueError
    if not resolver.exists():
        with resolver.open('x') as output:
            output.write('nameserver 127.0.0.1\n')
        resolver.chmod(0o644)
    if not resolver.is_file() or resolver.read_text() != 'nameserver 127.0.0.1\n':
        raise ValueError
    target = directory / 'wg0.conf'
    if target.is_symlink():
        raise ValueError
    if target.is_file() and target.stat().st_mode & 0o777 == 0o600 and target.read_text() == content:
        return
    fd, tmp = tempfile.mkstemp(dir=directory)
    try:
        with os.fdopen(fd, 'w') as output:
            output.write(content)
            output.flush()
            os.fsync(output.fileno())
        os.replace(tmp, target)
    finally:
        Path(tmp).unlink(missing_ok=True)


if __name__ == '__main__':
    try:
        if sys.argv[1:] == ['check']:
            profile(sys.stdin.read(16385))
        elif sys.argv[1:] == ['install']:
            install(Path(os.environ['STATE_ROOT']), profile(os.environ['GLUETUN_WIREGUARD_CONFIG']))
        else:
            raise ValueError
    except (ValueError, KeyError, OSError, configparser.Error):
        sys.exit('Cannot prepare Gluetun. Check the full-tunnel WireGuard profile, IPv4 endpoint and private state folder.')
