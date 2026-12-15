"""Fail-closed budget transforms for reviewed audio dispatchers.

Pure source transform; no runtime paths, protected reads, signing or dispatch.
"""

def replace_once(text, before, after):
    """Fail closed if an upstream dispatcher changes its reviewed seam."""
    if text.count(before) != 1:
        raise RuntimeError('cycle budget transform anchor missing or ambiguous: ' + before[:80])
    return text.replace(before, after, 1)

def budget_dispatcher(name, text):
    """Instrument copied dispatchers, never the historical source files."""
    if name == 'retry_pending.py':
        text = replace_once(text, 'def discover_new_imports(limit=20):',
                            'def discover_new_imports(limit=20, deadline=None, clock=None):')
        text = replace_once(text, '    discovered = 0\n    for movie in live.arr(\'movie\'):',
                            '    discovered = 0\n    clock = clock or time.monotonic\n    for movie in live.arr(\'movie\'):\n        if deadline is not None and clock() >= deadline:\n            break')
        text = replace_once(text, 'def main():\n    pending =',
                            'def main(*, clock=None, cycle_seconds=120):\n    clock = clock or time.monotonic\n    deadline = clock() + cycle_seconds\n    pending =')
        text = replace_once(text, '    # must not stop independent candidates, and a real new inode is eligible.\n    for record in pending:\n        state = json.loads(record.read_text())',
                            '    # must not stop independent candidates, and a real new inode is eligible.\n    for record in pending:\n        if clock() >= deadline:\n            break\n        state = json.loads(record.read_text())')
        text = replace_once(text, '    discovered = discover_new_imports()',
                            '    discovered = discover_new_imports(deadline=deadline, clock=clock)')
        text = replace_once(text, '    queued = 0\n    for record in pending:',
                            '    queued = 0\n    for record in pending:\n        if clock() >= deadline:\n            break')
    elif name == 'tv-audio/retry_native.py':
        text = replace_once(text, 'def main():\n    # Do not recover',
                            'def main(*, clock=None, cycle_seconds=120):\n    clock = clock or time.monotonic\n    deadline = clock() + cycle_seconds\n    # Do not recover')
        text = replace_once(text, "    for r in json.loads((tv.BASE/'backfill-preflight.json').read_text())['files']:\n        candidates",
                            "    for r in json.loads((tv.BASE/'backfill-preflight.json').read_text())['files']:\n        if clock() >= deadline:\n            break\n        candidates")
        text = replace_once(text, '    for path, ids in pending_journals().items():\n        candidates',
                            '    for path, ids in pending_journals().items():\n        if clock() >= deadline:\n            break\n        candidates')
        text = replace_once(text, "        for series in tv.sonarr('series'):\n            if series",
                            "        for series in tv.sonarr('series'):\n            if clock() >= deadline:\n                break\n            if series")
        text = replace_once(text, "            for file in tv.sonarr('episodefile?seriesId=' + str(series['id'])):\n                if not file",
                            "            for file in tv.sonarr('episodefile?seriesId=' + str(series['id'])):\n                if clock() >= deadline:\n                    break\n                if not file")
        text = replace_once(text, '        for value, (series_id,file_id) in candidates.items():\n            path =',
                            '        for value, (series_id,file_id) in candidates.items():\n            if clock() >= deadline:\n                break\n            path =')
    return text
