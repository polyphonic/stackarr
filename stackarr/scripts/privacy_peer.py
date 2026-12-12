"""Controller-side Unix sockets for fixed local services. No incoming TCP listener."""
import asyncio
import ipaddress
import json
import os
from pathlib import Path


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


async def main(peers):
    # Only the controller and Prowlarr mount this volume. The LinuxServer
    # account can have a different UID and sees a read-only directory.
    allowed = {'sonarr': 8989, 'sonarr4k': 8989, 'radarr': 7878, 'radarr4k': 7878,
               'lidarr': 8686, 'database': 5432}
    os.umask(0o111)
    listeners = []
    for name, (_, port) in peers.items():
        if not isinstance(port, int) or not 1024 <= port <= 65535 or (
                name != 'host.docker.internal' and allowed.get(name) != port):
            raise ValueError('invalid private destination')
        listener = await asyncio.start_unix_server(
            lambda r, w, dest=(name, port): connect(r, w, dest), '/stackarr-links/' + name)
        listeners.append(listener)
    await asyncio.gather(*(server.serve_forever() for server in listeners))


if __name__ == '__main__':
    asyncio.run(main(json.loads(os.environ['STACKARR_PRIVATE_LINKS'])))
