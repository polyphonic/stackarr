// Test-only cached mount table and optional scripted kqueue wakeups.
#include <assert.h>
#include <stdlib.h>
#include <string.h>
#include <sys/event.h>
#include <sys/mount.h>
#include <unistd.h>

static int phase;

static int fixture_getmntinfo(struct statfs **rows, int flags) {
    static struct statfs table[2];
    assert(flags == MNT_NOWAIT);
    memset(table, 0, sizeof(table));
    strcpy(table[0].f_mntonname, "/");
    strcpy(table[0].f_mntfromname, "fixture root");
    strcpy(table[1].f_mntonname, "/cache/a on b (c)\n");
    strcpy(table[1].f_mntfromname, "fixture volume");
    table[1].f_flags = phase >= 2 ? 0 : MNT_RDONLY;
    *rows = table;
    return phase == 3 ? 1 : 2;
}

static int fixture_kevent(int fd, const struct kevent *changes, int nchanges,
    struct kevent *events, int nevents, const struct timespec *timeout) {
    if (!getenv("STACKARR_TEST_VFS_EVENTS")) {
        return kevent(fd, changes, nchanges, events, nevents, timeout);
    }
    if (nchanges) {
        assert(nchanges == 2 && changes[0].filter == EVFILT_FS && changes[1].filter == EVFILT_READ);
        assert((changes[0].fflags & (VQ_MOUNT | VQ_UNMOUNT | VQ_UPDATE)) ==
            (VQ_MOUNT | VQ_UNMOUNT | VQ_UPDATE));
        return 0;
    }
    assert(nevents == 1 && !timeout);
    if (++phase <= 4) {
        EV_SET(events, 0, EVFILT_FS, 0, VQ_UPDATE, 0, NULL);
    } else {
        EV_SET(events, STDIN_FILENO, EVFILT_READ, EV_EOF, 0, 0, NULL);
    }
    return 1;
}

#define getmntinfo fixture_getmntinfo
#define kevent(...) fixture_kevent(__VA_ARGS__)
#include "storage-events-darwin.c"
