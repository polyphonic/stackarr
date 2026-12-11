"""Pure transform tests; never load installed app or private runtime state."""
import unittest

from audio_budget import budget_dispatcher, replace_once


class AudioBudgetTests(unittest.TestCase):
    def test_anchor_must_occur_exactly_once(self):
        with self.assertRaises(RuntimeError):
            replace_once('no match', 'anchor', 'replacement')
        with self.assertRaises(RuntimeError):
            replace_once('anchor anchor', 'anchor', 'replacement')
        self.assertEqual(replace_once('before anchor after', 'anchor', 'new'), 'before new after')

    def test_dispatchers_fail_closed_on_unreviewed_source(self):
        for name in ('retry_pending.py', 'tv-audio/retry_native.py'):
            with self.subTest(name=name), self.assertRaises(RuntimeError):
                budget_dispatcher(name, 'def main(): pass')

    def test_unknown_file_is_unchanged(self):
        source = 'def main(): pass\n'
        self.assertEqual(budget_dispatcher('unknown.py', source), source)

    def test_movie_transform_inserts_safe_boundary_checks(self):
        source = '\n'.join((
            'def discover_new_imports(limit=20):',
            "    discovered = 0\n    for movie in live.arr('movie'):",
            'def main():\n    pending =',
            '    # must not stop independent candidates, and a real new inode is eligible.\n    for record in pending:\n        state = json.loads(record.read_text())',
            '    discovered = discover_new_imports()',
            '    queued = 0\n    for record in pending:',
        ))
        result = budget_dispatcher('retry_pending.py', source)
        self.assertIn('def main(*, clock=None, cycle_seconds=120):', result)
        self.assertIn('discover_new_imports(deadline=deadline, clock=clock)', result)
        self.assertEqual(result.count('if clock() >= deadline:'), 2)
        self.assertIn('if deadline is not None and clock() >= deadline:', result)

    def test_tv_transform_inserts_safe_boundary_checks(self):
        source = '\n'.join((
            'def main():\n    # Do not recover',
            "    for r in json.loads((tv.BASE/'backfill-preflight.json').read_text())['files']:\n        candidates",
            '    for path, ids in pending_journals().items():\n        candidates',
            '        for series in tv.sonarr(\'series\'):\n            if series',
            "            for file in tv.sonarr('episodefile?seriesId=' + str(series['id'])):\n                if not file",
            '        for value, (series_id,file_id) in candidates.items():\n            path =',
        ))
        result = budget_dispatcher('tv-audio/retry_native.py', source)
        self.assertIn('def main(*, clock=None, cycle_seconds=120):', result)
        self.assertEqual(result.count('if clock() >= deadline:'), 5)


if __name__ == '__main__':
    unittest.main()
