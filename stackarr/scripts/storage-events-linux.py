"""Watch Linux mount namespace changes until the parent closes stdin."""
import select


def snapshot(mountinfo):
    mountinfo.seek(0)
    data = mountinfo.read()
    if not data.endswith(b'\n'):
        raise OSError('Incomplete mountinfo snapshot')
    return data


def watch(mountinfo, parent_fd):
    fd = mountinfo.fileno()
    events = select.poll()
    events.register(parent_fd, select.POLLIN)
    # procfs records the namespace event counter at open. POLLPRI/POLLERR
    # means it advanced, even if it advanced during the initial snapshot.
    # Never register POLLIN on mountinfo: it is always readable.
    events.register(fd, select.POLLPRI | select.POLLERR)
    previous = snapshot(mountinfo)
    print('ready', flush=True)
    while True:
        for event_fd, mask in events.poll():
            if event_fd == parent_fd:
                return  # Only liveness is communicated over stdin.
            if mask & (select.POLLHUP | select.POLLNVAL):
                raise OSError('Lost mountinfo listener')
            current = snapshot(mountinfo)
            if current != previous:
                previous = current
                print('change', flush=True)


if __name__ == '__main__':
    with open('/proc/self/mountinfo', 'rb') as file:
        watch(file, 0)
