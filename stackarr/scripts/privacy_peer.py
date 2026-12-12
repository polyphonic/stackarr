"""Fixed TCP-to-Unix peer adapters for Prowlarr's local services.

No target address comes from an incoming request. The bridge half has no
listening network socket. The VPN half has no Docker socket or default DNS
requirement. Only the peer adapters mount their private socket volume.
"""
import asyncio
import ipaddress
import json
import os
from pathlib import Path
import sys


async def pump(reader, writer):
    while True:
        data = await reader.read(65536)
        if not data:
            if writer.can_write_eof():
                writer.write_eof()
            return
        writer.write(data)
        await writer.drain()


async def connect(reader, writer, target):
    remote = None
    try:
        if isinstance(target, str):
            connection = asyncio.open_unix_connection(target)
        else:
            host, port = target
            # Never forward to a public DNS answer, even after a service is removed.
            if host == 'host.docker.internal':
                # Use only Docker's explicit host-gateway entry. Never resolve
                # this special name via DNS or grant a subnet exception.
                rows = (line.partition('#')[0].split() for line in Path('/etc/hosts').read_text().splitlines())
                ips = {row[0] for row in rows if host in row[1:] and ':' not in row[0]}
            else:
                addresses = await asyncio.get_running_loop().getaddrinfo(host, port, family=2, type=1)
                ips = {item[4][0] for item in addresses}
            if len(ips) != 1:
                return
            ip = ipaddress.ip_address(ips.pop())
            if not (host == 'host.docker.internal' and ip.is_private and not ip.is_unspecified) and not any(
                    ip in ipaddress.ip_network(block) for block in ('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16')):
                return
            connection = asyncio.open_connection(str(ip), port)
        incoming, remote = await asyncio.wait_for(connection, 10)
        await asyncio.gather(pump(reader, remote), pump(incoming, writer))
    except (OSError, asyncio.TimeoutError):
        pass
    finally:
        writer.close()
        if remote:
            remote.close()


async def main(side, peers):
    os.umask(0o077)
    listeners = []
    for name, (address, port) in peers.items():
        socket = '/links/' + name
        if side == 'bridge':
            listener = await asyncio.start_unix_server(
                lambda r, w, dest=(name, port): connect(r, w, dest), socket)
        elif side == 'private':
            if not Path(socket).is_socket():
                raise RuntimeError('missing private link')
            listener = await asyncio.start_server(lambda r, w, dest=socket: connect(r, w, dest), address, port)
        else:
            raise ValueError('unknown adapter')
        listeners.append(listener)
    Path('/tmp/ready').touch()
    await asyncio.gather(*(server.serve_forever() for server in listeners))


if __name__ == '__main__':
    asyncio.run(main(sys.argv[1], json.loads(sys.argv[2])))
