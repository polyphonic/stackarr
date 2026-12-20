import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const control = require('../../../stackarr/scripts/storage-control.cjs');
const { preflight } = require('../../../stackarr/scripts/storage-watch.cjs');

test('installer requires both a working listener and a mount table and releases probes on failure', async () => {
  let closes = 0;
  const subscribe = ({ onReady }: { onReady: () => void }) => {
    onReady();
    return () => closes++;
  };
  await preflight({ subscribe, mountTable: () => [{ mountPoint: '/' }] });
  await assert.rejects(preflight({ subscribe, mountTable: () => [] }), /root mount/);
  await assert.rejects(preflight({ subscribe: () => () => closes++ }, 10), /did not arm/);
  assert.equal(closes, 3);
});
const root = (mountPoint: string) => ({
  mountPoint,
  path: `${mountPoint}/data`,
  realPath: `${mountPoint}/data`,
  uuid: mountPoint,
  filesystem: 'apfs'
});
function fixture(t: import('node:test').TestContext, simulateProof = false) {
  const dir = mkdtempSync(path.join(tmpdir(), 'quiet-storage-'));
  const file = path.join(dir, 'storage-policy.json');
  const bridge = control.bridgeDir(file);
  mkdirSync(bridge);
  const policy = {
    version: 1,
    project: 'fixture',
    roots: [root('/media'), root('/config')],
    observations: [root('/library')]
  };
  writeFileSync(file, JSON.stringify(policy));
  const probes: string[] = [];
  const stops: string[][] = [];
  const faults = new Map<string, Error>();
  const mounts = ['/media', '/config', '/library'].map((mountPoint) => ({
    mountPoint,
    device: mountPoint,
    readOnly: false
  }));
  const callbacks = { onReady: () => {}, onChange: () => {}, onError: () => {} };
  let time = Date.now();
  let requests = 0;
  const watcher = control.watch(file, {
    checkProof: simulateProof
      ? () => {
          requests++;
          const error = faults.get('/media');
          if (error) throw Object.assign(error, { storageRootIndex: 0 });
        }
      : undefined,
    subscribe: (handlers: typeof callbacks) => {
      Object.assign(callbacks, handlers);
      return () => {};
    },
    mountTable: () => mounts,
    verify: ({ mountPoint }: ReturnType<typeof root>) => {
      probes.push(mountPoint);
      if (faults.has(mountPoint)) throw faults.get(mountPoint);
    },
    contain: (project: string, roots: ReturnType<typeof root>[]) => {
      assert.equal(project, 'fixture');
      stops.push(roots.map((r) => r.mountPoint));
      return ['consumer'];
    },
    stopProject: () => {
      stops.push(['all']);
      return 1;
    },
    now: () => time,
    log: () => {},
    schedule: () => () => {}
  });
  t.after(() => {
    watcher.close();
    rmSync(dir, { force: true, recursive: true });
  });
  return {
    file,
    callbacks,
    watcher,
    requests: () => requests,
    mounts,
    stops,
    faults,
    probes,
    advance: (ms: number) => {
      time += ms;
      watcher.pulse();
    },
    status: () => JSON.parse(readFileSync(path.join(bridge, 'storage-status.json'), 'utf8'))
  };
}

test('arming precedes verification, and idle heartbeats and unrelated mounts never re-probe enrolled drives', (t) => {
  const f = fixture(t);
  assert.deepEqual(f.probes, []);
  f.callbacks.onReady();
  assert.deepEqual(f.probes.sort(), ['/config', '/library', '/media']);
  const initial = f.status();
  assert.equal(initial.status, 'connected');
  for (let i = 0; i < 180; i++) f.advance(1000);
  f.mounts.push({ mountPoint: '/other', device: 'other', readOnly: false });
  f.callbacks.onChange();
  assert.ok(f.status().updatedAt > initial.updatedAt);
  assert.equal(f.probes.length, 3);
  assert.deepEqual(f.stops, []);
});

test('removal contains just writers on the lost mount. A replacement disk cannot rearm it', (t) => {
  const f = fixture(t);
  f.callbacks.onReady();
  const [media] = f.mounts.splice(0, 1);
  f.callbacks.onChange();
  assert.equal(f.status().status, 'disconnected');
  assert.deepEqual(f.status().volumes[0].services, ['consumer']);
  f.advance(90000);
  assert.deepEqual(f.stops, [['/media']]);
  assert.equal(f.probes.length, 3);
  f.faults.set('/media', Object.assign(new Error('wrong UUID'), { storageFailureKind: 'unsafe' }));
  f.mounts.push({ ...media, device: 'other' });
  f.callbacks.onChange();
  assert.equal(f.status().status, 'unverified');
  f.faults.clear();
  f.mounts.splice(-1, 1, media);
  f.callbacks.onChange();
  assert.equal(f.status().status, 'connected');
  assert.equal(f.probes.length, 5);
  assert.deepEqual(f.stops, [['/media']]);
});

test('optional media goes offline without stopping anything. An unsafe writable mount is contained immediately', (t) => {
  const f = fixture(t);
  f.callbacks.onReady();
  f.mounts.pop();
  f.callbacks.onChange();
  assert.equal(f.status().volumes[2].status, 'disconnected');
  assert.deepEqual(f.stops, []);
  f.mounts[1].readOnly = true;
  f.callbacks.onChange();
  assert.deepEqual(f.stops, [['/config']]);
});

test('a lost event source revokes readiness and cached status cannot authorize guest requests', async (t) => {
  const f = fixture(t);
  f.callbacks.onReady();
  f.callbacks.onError();
  assert.equal(f.status().status, 'unverified');
  const denied = control.checkGuest(f.file, { attempts: 1, timeout: 150 });
  f.watcher.pulse();
  await assert.rejects(denied, /blocked/);
  assert.deepEqual(f.stops, []);
  f.advance(6000);
  f.callbacks.onReady();
  assert.equal(f.status().status, 'connected');
  assert.equal(f.probes.length, 6);
});

test('a failed probe retries just the uncertain mount, then stops retrying on recovery', (t) => {
  const f = fixture(t);
  f.faults.set('/media', new Error('temporary failure'));
  f.callbacks.onReady();
  assert.equal(f.status().status, 'unverified');
  f.faults.clear();
  f.advance(5001);
  assert.equal(f.status().status, 'connected');
  f.advance(60000);
  assert.deepEqual(f.probes, ['/media', '/config', '/library', '/media']);
  assert.deepEqual(f.stops, []);
});

test('an interrupted migration revokes readiness without waiting for a mount event', (t) => {
  const f = fixture(t);
  f.callbacks.onReady();
  writeFileSync(path.join(path.dirname(f.file), 'storage-migration.json'), JSON.stringify({ phase: 'copying' }));
  f.advance(1000);
  assert.equal(f.status().status, 'unverified');
  assert.deepEqual(f.stops, [['all']]);
});

test('an enrolled empty project can use fresh proofs, but a stale green dashboard cannot mask a lost policy', async (t) => {
  const f = fixture(t);
  writeFileSync(f.file, JSON.stringify({ version: 1, project: 'fixture', roots: [] }));
  f.callbacks.onReady();
  const accepted = control.checkGuest(f.file, { attempts: 1, timeout: 1000 });
  f.watcher.pulse();
  await accepted;
  assert.equal(f.status().status, 'connected');
  rmSync(f.file);
  f.advance(1000);
  assert.equal(f.status().status, 'unverified');
  assert.deepEqual(f.stops, [['all']]);
});

test('repeated listener failures do not reset the safety grace or trigger disk checks', (t) => {
  const f = fixture(t);
  f.callbacks.onReady();
  f.callbacks.onError();
  for (let i = 0; i < 8; i++) {
    f.advance(5000);
    f.callbacks.onError();
  }
  assert.equal(f.status().status, 'unverified');
  assert.equal(f.probes.length, 3);
  assert.deepEqual(f.stops, [['all']]);
});

function timeout() {
  return Object.assign(new Error('identity probe timed out'), { code: 'ETIMEDOUT' });
}

async function deniedRequest(f: ReturnType<typeof fixture>) {
  const request = control.checkGuest(f.file, { attempts: 1, timeout: 1000 });
  f.watcher.pulse();
  await assert.rejects(request, /denied/);
}

test('same mounted disk: defer requests, back off per mount and recover without a stop or remount', async (t) => {
  const f = fixture(t, true);
  f.callbacks.onReady();
  f.faults.set('/media', timeout());
  await deniedRequest(f);
  assert.equal(f.status().volumes[0].busy, true);
  assert.equal(f.status().status, 'unverified');
  await deniedRequest(f);
  assert.equal(f.requests(), 1);
  assert.equal(f.probes.length, 3);
  for (const delay of [5000, 10000, 20000, 30000]) {
    const before: number = f.probes.length;
    f.advance(delay - 1);
    assert.equal(f.probes.length, before);
    f.advance(1);
    assert.equal(f.probes.length, before + 1);
    assert.equal(f.probes.at(-1), '/media');
  }
  f.faults.clear();
  f.advance(30000);
  assert.equal(f.status().status, 'connected');
  const accepted = control.checkGuest(f.file, { attempts: 1, timeout: 1000 });
  f.watcher.pulse();
  await accepted;
  assert.equal(f.requests(), 2);
  f.advance(180000);
  assert.equal(f.probes.length, 8);
  assert.deepEqual(f.stops, []);
});

test('a sustained timeout stops only affected writers at the deadline and rearms without a mount event', async (t) => {
  const f = fixture(t, true);
  f.callbacks.onReady();
  f.faults.set('/media', timeout());
  await deniedRequest(f);
  f.advance(119999);
  assert.deepEqual(f.stops, []);
  f.advance(1);
  assert.deepEqual(f.stops, [['/media']]);
  assert.deepEqual(f.status().volumes[0].services, ['consumer']);
  f.advance(30000);
  f.faults.clear();
  f.advance(30000);
  assert.equal(f.status().status, 'connected');
  f.mounts.shift();
  f.callbacks.onChange();
  assert.deepEqual(f.stops, [['/media'], ['/media']]);
});

test('startup and device changes never inherit the busy allowance, and retries eventually go quiet', (t) => {
  const f = fixture(t, true);
  f.faults.set('/media', timeout());
  f.callbacks.onReady();
  f.advance(30000);
  assert.deepEqual(f.stops, [['/media']]);
  f.advance(1200000);
  const count = f.probes.length;
  f.advance(300000);
  assert.equal(f.probes.length, count);
  f.faults.clear();
  f.callbacks.onReady();
  f.faults.set('/media', timeout());
  f.mounts[0].device = 'replacement';
  f.callbacks.onChange();
  f.advance(30000);
  assert.deepEqual(f.stops, [['/media'], ['/media']]);
});

test('a read-only change interrupts backoff immediately', async (t) => {
  const f = fixture(t, true);
  f.callbacks.onReady();
  f.faults.set('/media', timeout());
  await deniedRequest(f);
  f.mounts[0].readOnly = true;
  f.callbacks.onChange();
  assert.deepEqual(f.stops, [['/media']]);
});

test('hard I/O errors are not busy timeouts', async (t) => {
  const f = fixture(t, true);
  f.callbacks.onReady();
  f.faults.set('/media', Object.assign(new Error('disk I/O failure'), { code: 'EIO' }));
  await deniedRequest(f);
  assert.deepEqual(f.stops, [['/media']]);
});
