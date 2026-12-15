import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { visiblePoll } from '../../../apps/frontend/src/components/visiblePoll';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

test('dashboard settings are isolated between overlapping reads and invalidated on write', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'stackarr-dashboard-'));
  process.env.STACKARR_DATABASE_FILE = path.join(dir, 'dashboard.db');
  process.env.STACKARR_DATABASE_MODE = 'sqlite';
  process.env.STACKARR_DATABASE_URL = '';
  const { readJsonSetting, withDashboardSettings, writeJsonSetting } = await import('@stackarr/core/database');
  const key = 'stackarr.settings';
  const load = () => readJsonSetting(key, { version: 0 });
  writeJsonSetting(key, { version: 1 });
  const barrier = deferred();
  const first = withDashboardSettings(async () => {
    const result = load();
    assert.equal(result.version, 1);
    result.version = 99;
    await barrier.promise;
    assert.equal(load().version, 1);
  });
  await withDashboardSettings(() => {
    assert.equal(load().version, 1);
    writeJsonSetting(key, { version: 2 });
    assert.equal(load().version, 2);
  });
  barrier.resolve();
  await first;
  assert.equal((await withDashboardSettings(load)).version, 2);
});

test('polling waits for completion, pauses while hidden, and aborts on unmount', async () => {
  const tab = Object.assign(new EventTarget(), { hidden: false });
  const timers = new Map<number, () => Promise<void>>();
  let id = 0;
  const environment = {
    setTimeout(callback: () => Promise<void>) {
      timers.set(++id, callback);
      return id;
    },
    clearTimeout(key: number) {
      timers.delete(key);
    }
  };
  Object.assign(globalThis, { document: tab, window: environment });
  const change = (hidden: boolean) => {
    tab.hidden = hidden;
    tab.dispatchEvent(new Event('visibilitychange'));
  };
  const reads: AbortSignal[] = [];
  const barrier = deferred();
  const stop = visiblePoll(
    async (signal) => {
      reads.push(signal);
      await barrier.promise;
    },
    () => 30000
  );
  try {
    assert.equal(reads.length, 0);
    change(true);
    assert.equal(timers.size, 0);
    change(false);
    change(true);
    assert.equal(reads[0]?.aborted, true);
    change(false);
    assert.equal(reads.length, 1);
    assert.equal(timers.size, 0);
    barrier.resolve();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(timers.size, 1);
    change(true);
    assert.equal(timers.size, 0);
    change(false);
    stop();
    assert.equal(reads[1]?.aborted, true);
    change(false);
    assert.equal(reads.length, 2);
  } finally {
    stop();
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'document');
  }
});
