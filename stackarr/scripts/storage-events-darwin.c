/* Build at staging: cc -std=c11 -D_DARWIN_C_SOURCE -O2 -Wall -Wextra
 * -o storage-events-darwin storage-events-darwin.c
 * The monitor calls the executable beside storage-events.cjs. No SDK at runtime.
 */
#include <err.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/event.h>
#include <sys/mount.h>
#include <unistd.h>

static int snapshot(struct statfs **rows) {
    // Unlike /sbin/mount, do not query attributes on any mount point.
    int count = getmntinfo(rows, MNT_NOWAIT);
    if (count <= 0) errx(EXIT_FAILURE, "Cannot read cached mount table");
    return count;
}

static void flush_output(void) {
    if (fflush(stdout) == EOF || ferror(stdout)) err(EXIT_FAILURE, "Mount event pipe");
}

static void list(void) {
    struct statfs *rows;
    int count = snapshot(&rows);
    for (int i = 0; i < count; i++) {
        // NUL framing preserves whitespace, newlines, and punctuation in paths.
        printf("%s%c%s%c%c%c", rows[i].f_mntonname, 0, rows[i].f_mntfromname, 0,
            (rows[i].f_flags & MNT_RDONLY) ? '1' : '0', 0);
    }
    flush_output();
}

static int same_mount(const struct statfs *a, const struct statfs *b) {
    return a->f_flags == b->f_flags &&
        memcmp(&a->f_fsid, &b->f_fsid, sizeof(a->f_fsid)) == 0 &&
        strcmp(a->f_fstypename, b->f_fstypename) == 0 &&
        strcmp(a->f_mntonname, b->f_mntonname) == 0 &&
        strcmp(a->f_mntfromname, b->f_mntfromname) == 0;
}

static void watch(void) {
    int queue = kqueue();
    if (queue < 0) err(EXIT_FAILURE, "kqueue");
    struct kevent changes[2];
    EV_SET(&changes[0], 0, EVFILT_FS, EV_ADD | EV_CLEAR, VQ_MOUNT | VQ_UNMOUNT | VQ_UPDATE, 0, NULL);
    EV_SET(&changes[1], STDIN_FILENO, EVFILT_READ, EV_ADD, 0, 0, NULL);
    if (kevent(queue, changes, 2, NULL, 0, NULL) < 0) err(EXIT_FAILURE, "Arm mount listener");

    struct statfs *rows, *previous = NULL;
    int previous_count = 0;
    for (;;) {
        int count = snapshot(&rows);
        int changed = count != previous_count;
        for (int i = 0; !changed && i < count; i++) {
            changed = !same_mount(&rows[i], &previous[i]);
        }
        if (changed) {
            // getmntinfo owns a buffer invalidated by the next snapshot.
            size_t bytes = (size_t)count * sizeof(*rows);
            struct statfs *copy = realloc(previous, bytes);
            if (copy == NULL) err(EXIT_FAILURE, "Copy mount table");
            previous = memcpy(copy, rows, bytes);
            puts(previous_count ? "change" : "ready");
            flush_output();
            previous_count = count;
        }

        struct kevent event;
        int received;
        do {
            received = kevent(queue, NULL, 0, &event, 1, NULL);
        } while (received < 0 && errno == EINTR);
        if (received < 0) err(EXIT_FAILURE, "Wait for mount change");
        if (event.flags & EV_ERROR) errc(EXIT_FAILURE, (int)event.data, "Lost mount listener");
        if (event.filter == EVFILT_READ) break; // Parent closed or wrote to stdin.
    }
    free(previous);
    close(queue);
}

int main(int argc, char **argv) {
    if (argc == 2 && strcmp(argv[1], "list") == 0) list();
    else if (argc == 2 && strcmp(argv[1], "watch") == 0) watch();
    else errx(EXIT_FAILURE, "Expected list or watch");
    return EXIT_SUCCESS;
}
