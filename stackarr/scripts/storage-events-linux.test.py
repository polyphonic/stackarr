"""Isolated tests of the Linux helper's procfs/poll boundary."""
import contextlib
import importlib.util
import io
from pathlib import Path
import select
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    'storage_events_linux', Path(__file__).with_name('storage-events-linux.py'))
assert spec is not None and spec.loader is not None
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)


class Fixture(io.BytesIO):
    def fileno(self):
        return 7

    def replace(self, data):
        self.seek(0)
        self.truncate()
        self.write(data)


class StorageEventsTests(unittest.TestCase):
    def test_mount_snapshots_are_read_only_on_kernel_wake_and_changed_only(self):
        mountinfo = Fixture(b'original table\n')
        poll_calls = []
        registrations = []
        wakes = iter([
            (b'original table\n', select.POLLERR | select.POLLPRI),
            (b'updated table\n', select.POLLERR | select.POLLPRI),
            (b'updated table\n', select.POLLERR | select.POLLPRI),
            (b'original table\n', select.POLLERR | select.POLLPRI),
            (None, select.POLLHUP),
        ])

        class Poll:
            def register(self, fd, mask):
                registrations.append((fd, mask))

            def poll(self, *args):
                poll_calls.append(args)
                data, mask = next(wakes)
                if data is None:
                    return [(0, mask)]
                mountinfo.replace(data)
                return [(7, mask)]

        output = io.StringIO()
        with patch.object(helper.select, 'poll', Poll), contextlib.redirect_stdout(output):
            helper.watch(mountinfo, 0)
        self.assertEqual(output.getvalue(), 'ready\nchange\nchange\n')
        self.assertEqual(registrations, [(0, select.POLLIN), (7, select.POLLPRI | select.POLLERR)])
        self.assertEqual(poll_calls, [()] * 5)

    def test_invalid_descriptor_is_terminal(self):
        with patch.object(helper.select, 'poll') as factory, contextlib.redirect_stdout(io.StringIO()):
            factory.return_value.poll.return_value = [(7, select.POLLNVAL)]
            with self.assertRaisesRegex(OSError, 'Lost mountinfo'):
                helper.watch(Fixture(b'table\n'), 0)

    def test_incomplete_baseline_never_reports_ready(self):
        output = io.StringIO()
        with patch.object(helper.select, 'poll'), contextlib.redirect_stdout(output):
            with self.assertRaisesRegex(OSError, 'Incomplete'):
                helper.watch(Fixture(b''), 0)
        self.assertEqual(output.getvalue(), '')


if __name__ == '__main__':
    unittest.main()
