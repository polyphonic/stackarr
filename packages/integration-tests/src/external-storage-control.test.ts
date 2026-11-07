import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const control = require('../../../stackarr/scripts/storage-control.cjs');
const { render } = require('../../../stackarr/scripts/storage-monitor-install.cjs');
const root = fileURLToPath(new URL('../../../', import.meta.url));
function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), 'stackarr-storage-control-'));
  const file = path.join(dir, 'storage-policy.json');
  writeFileSync(file, JSON.stringify({ version: 1, project: 'fixture', roots: [] }));
  mkdirSync(control.bridgeDir(file));
  return { dir, file };
}

test('host bridge requires a fresh nonce-bound affirmative response', async () => {
  const { dir, file } = fixture();
  try {
    const timer = setInterval(() => control.respond(file, () => {}), 20);
    try {
      await control.checkGuest(file, { timeout: 1000 });
    } finally {
      clearInterval(timer);
    }
    const denied = setInterval(
      () =>
        control.respond(file, () => {
          throw new Error('wrong UUID');
        }),
      20
    );
    try {
      await assert.rejects(control.checkGuest(file, { timeout: 1000 }), /blocked/);
    } finally {
      clearInterval(denied);
    }
    await assert.rejects(control.checkGuest(file, { timeout: 120 }), /blocked/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('host capacity is limited to enrolled roots and internal control state', () => {
  const { dir, file } = fixture();
  try {
    const root = path.join(dir, 'media');
    mkdirSync(root);
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        project: 'fixture',
        roots: [{ path: root, realPath: root, mountPoint: root, uuid: 'fixture', filesystem: 'apfs' }]
      })
    );
    const run = (_bin: string, args: string[]) => {
      assert.deepEqual(args, ['-kP', root]);
      return `Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk9s1 11718883328 10801067928 916617768 93% ${root}\n`;
    };
    const usage = control.usageForRoot(file, root, run, () => {});
    assert.equal(usage.totalKilobytes, 11718883328);
    assert.equal(usage.mountPoint, root);
    assert.throws(() => control.usageForRoot(file, '/etc', run), /Unenrolled/);
    assert.throws(() => control.usageForRoot(file, `${root}/child`, run, () => {}), /ENOENT/);
    assert.throws(
      () =>
        control.usageForRoot(
          file,
          root,
          () => 'Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk9s1 100 50 50 50% /\n',
          () => {}
        ),
      /Invalid host capacity/
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('symlinked configuration root is pinned to its original real path and UUID', () => {
  const { dir, file } = fixture();
  try {
    const original = path.join(dir, 'original');
    const replacement = path.join(dir, 'replacement');
    const link = path.join(dir, 'config-link');
    mkdirSync(original);
    mkdirSync(replacement);
    symlinkSync(original, link);
    const { captureRoot, verifyRoot } = require('../../../stackarr/scripts/storage-policy.cjs');
    let uuid = 'original-id';
    const probe = () => ({ mountPoint: realpathSync(dir), uuid, filesystem: 'apfs', readOnly: false });
    const record = captureRoot(link, { probe });
    writeFileSync(file, JSON.stringify({ version: 1, project: 'fixture', roots: [], observations: [record] }));
    const df = () =>
      `Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk9 1000 200 800 20% ${realpathSync(dir)}\n`;
    const verify = (value: unknown) => verifyRoot(value, { probe });
    assert.equal(control.usageForRoot(file, link, df, verify).volumeId, 'original-id');
    uuid = 'different-id';
    assert.throws(() => control.usageForRoot(file, link, df, verify), /identity changed/);
    uuid = 'original-id';
    unlinkSync(link);
    symlinkSync(replacement, link);
    assert.throws(() => control.usageForRoot(file, link, df, verify), /symlink retargeted/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('observation supports read-only libraries but cannot weaken protected writable roots', () => {
  const { dir, file } = fixture();
  try {
    const library = path.join(dir, 'read-only-library');
    mkdirSync(library);
    const probe = () => ({ mountPoint: realpathSync(dir), uuid: 'media-id', filesystem: 'apfs', readOnly: true });
    const { captureRoot, verifyRoot } = require('../../../stackarr/scripts/storage-policy.cjs');
    assert.throws(() => captureRoot(library, { probe }), /read-only/);
    const record = captureRoot(library, { probe, allowReadOnly: true });
    writeFileSync(file, JSON.stringify({ version: 1, project: 'fixture', roots: [], observations: [record] }));
    control.checkHost(file);
    const use = control.usageForRoot(
      file,
      library,
      () =>
        `Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk9 1000 200 800 20% ${realpathSync(dir)}\n`,
      (value: unknown, options: object) => verifyRoot(value, { ...options, probe })
    );
    assert.equal(use.volumeId, 'media-id');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('capacity-only observations verify identity without becoming lifecycle dependencies', () => {
  const { dir, file } = fixture();
  try {
    const root = path.join(dir, 'archive');
    const record = { path: root, realPath: root, mountPoint: root, uuid: 'archive-id', filesystem: 'apfs' };
    writeFileSync(file, JSON.stringify({ version: 1, project: 'fixture', roots: [], observations: [record] }));
    // Observation root is absent, but normal application lifecycle checks still pass.
    control.checkHost(file);
    let verified = false;
    const usage = control.usageForRoot(
      file,
      root,
      () => `Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk9 1000 200 800 20% ${root}\n`,
      (value: unknown) => {
        assert.deepEqual(value, record);
        verified = true;
      }
    );
    assert.equal(verified, true);
    assert.equal(usage.volumeId, 'archive-id');
    assert.throws(
      () =>
        control.usageForRoot(
          file,
          root,
          () => '',
          () => {
            throw new Error('identity changed');
          }
        ),
      /identity changed/
    );
    assert.throws(() => control.usageForRoot(file, '/etc'), /Unenrolled/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('unfinished journal blocks boot even when every volume is present', () => {
  const { dir, file } = fixture();
  try {
    writeFileSync(path.join(dir, 'storage-migration.json'), JSON.stringify({ phase: 'copying' }));
    assert.throws(() => control.checkHost(file, () => {}), /unfinished/);
    writeFileSync(path.join(dir, 'storage-migration.json'), JSON.stringify({ phase: 'completed' }));
    control.checkHost(file, () => {});
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('dangling migration journal symlink blocks host checks', () => {
  const { dir, file } = fixture();
  try {
    symlinkSync(path.join(dir, 'missing-journal'), path.join(dir, 'storage-migration.json'));
    assert.throws(() => control.checkHost(file, () => {}), /journal is a symlink/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('host-check diagnostics classify failures without leaking paths or stderr', () => {
  assert.equal(
    control.hostFailureReason(new Error('Storage migration is unfinished; recover it before starting services')),
    'migration-invalid-or-unfinished'
  );
  assert.equal(
    control.hostFailureReason(new Error('storage root volume identity changed or mount unavailable')),
    'volume-identity-or-mount'
  );
  assert.equal(
    control.hostFailureReason(Object.assign(new Error('private /Volumes/path'), { code: 'ETIMEDOUT' })),
    'io-etimedout'
  );
  assert.equal(control.hostFailureReason(new Error('private /Volumes/path token=secret')), 'unclassified');
  assert.equal(
    control.hostFailureReason(
      Object.assign(new Error('storage root volume identity changed or mount unavailable; token=secret'), {
        storageRootIndex: 2
      })
    ),
    'volume-identity-or-mount root-index=2'
  );
  assert.equal(
    control.hostFailureReason(Object.assign(new Error('secret'), { storageRootIndex: '/Volumes/private' })),
    'unclassified'
  );
});

test('policy check identifies failing enrolled root by ordinal without changing its rejection', () => {
  const { dir, file } = fixture();
  try {
    const policy = require('../../../stackarr/scripts/storage-policy.cjs');
    const mount = realpathSync(dir);
    const root = path.join(mount, 'root');
    mkdirSync(root);
    const record = policy.captureRoot(root, {
      probe: () => ({ mountPoint: mount, uuid: 'pinned', filesystem: 'apfs', readOnly: false })
    });
    writeFileSync(file, JSON.stringify({ version: 1, project: 'fixture', roots: [record, record] }));
    let checks = 0;
    assert.throws(
      () =>
        policy.checkPolicy(file, {
          probe: () => ({
            mountPoint: mount,
            uuid: ++checks === 1 ? 'pinned' : 'wrong',
            filesystem: 'apfs',
            readOnly: false
          })
        }),
      (error: Error & { storageRootIndex?: number }) => {
        assert.equal(error.storageRootIndex, 1);
        assert.equal(control.hostFailureReason(error), 'volume-identity-or-mount root-index=1');
        return true;
      }
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('disconnect containment is project-scoped and disables restarts before stopping', () => {
  const { dir, file } = fixture();
  const calls: string[][] = [];
  try {
    const count = control.stopProject(file, (args: string[]) => {
      calls.push(args);
      return args[0] === 'ps' ? 'fixture-a\nfixture-b\n' : '';
    });
    assert.equal(count, 2);
    assert.deepEqual(calls[0], ['ps', '-aq', '--filter', 'label=com.docker.compose.project=fixture']);
    assert.deepEqual(calls.slice(1), [
      ['update', '--restart=no', 'fixture-a'],
      ['update', '--restart=no', 'fixture-b'],
      ['stop', '--time', '30', 'fixture-a', 'fixture-b']
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('guarded Compose retains normal restart policy and carries proof policy into controller and worker', () => {
  const { dir, file } = fixture();
  try {
    const config = control.composeOverride(file, path.join(root, 'stackarr/docker-compose.yml'));
    assert.ok(Object.keys(config.services).length > 20);
    for (const [name, service] of Object.entries(config.services) as [string, { restart: string }][])
      assert.equal(service.restart, ['image-cleanup', 'app-updater'].includes(name) ? 'no' : 'unless-stopped');
    for (const name of ['stackarr', 'app-updater']) {
      assert.equal(config.services[name].environment.STACKARR_STORAGE_POLICY, file);
      assert.equal(config.services[name].volumes[0].read_only, true);
      assert.equal(config.services[name].volumes[0].bind.create_host_path, false);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('transient probe recovers without stopping; persistent failure stops once and recovery rearms', () => {
  let time = 0;
  let unavailable = true;
  let stops = 0;
  const messages: string[] = [];
  const tick = control.createWatchGuard('fixture', {
    check: () => {
      if (unavailable) throw new Error('df did not return a mounted filesystem');
    },
    stop: () => {
      stops++;
      return 18;
    },
    now: () => time,
    log: (text: string) => messages.push(text),
    graceMs: 30000
  });
  assert.equal(tick(), 'grace');
  time = 29000;
  assert.equal(tick(), 'grace');
  unavailable = false;
  assert.equal(tick(), 'ready');
  assert.equal(stops, 0);
  unavailable = true;
  assert.equal(tick(), 'grace');
  time = 59000;
  assert.equal(tick(), 'stopped');
  assert.equal(tick(), 'stopped');
  assert.equal(stops, 1);
  assert.match(messages.at(-1)!, /unavailable for 30000ms: stopped 18.*df-mount/);
  unavailable = false;
  assert.equal(tick(), 'ready');
  unavailable = true;
  assert.equal(tick(), 'grace');
  time = 89000;
  assert.equal(tick(), 'stopped');
  assert.equal(stops, 2);
});

test('monitor restart grants a fresh bounded transient window without starting stopped services', () => {
  let time = 0;
  let stops = 0;
  const options = {
    check: () => {
      throw new Error('df did not return a mounted filesystem');
    },
    stop: () => {
      stops++;
      return 18;
    },
    now: () => time,
    log: () => {},
    graceMs: 30000
  };
  const first = control.createWatchGuard('fixture', options);
  assert.equal(first(), 'grace');
  time = 31000;
  assert.equal(first(), 'stopped');
  const restarted = control.createWatchGuard('fixture', options);
  assert.equal(restarted(), 'grace');
  time = 61000;
  assert.equal(restarted(), 'stopped');
  assert.equal(stops, 2);
});

test('wrong pinned identity and confirmed unsafe state stop without grace', () => {
  let stops = 0;
  for (const error of [
    Object.assign(new Error('storage root volume identity changed or mount unavailable'), {
      storageFailureKind: 'unsafe'
    }),
    new Error('volume is read-only'),
    new Error('Storage migration is unfinished')
  ]) {
    const tick = control.createWatchGuard('fixture', {
      check: () => {
        throw error;
      },
      stop: () => {
        stops++;
        return 18;
      },
      now: () => 0,
      log: () => {}
    });
    assert.equal(tick(), 'stopped');
  }
  assert.equal(stops, 3);
});

test('recovery Compose policy replaces containment restart=no without changing maintenance policy', () => {
  const { dir, file } = fixture();
  try {
    const calls: string[][] = [];
    control.stopProject(file, (args: string[]) => {
      calls.push(args);
      return args[0] === 'ps' ? 'fixture-controller\n' : '';
    });
    assert.deepEqual(calls[1], ['update', '--restart=no', 'fixture-controller']);
    const desired = control.composeOverride(file, path.join(root, 'stackarr/docker-compose.yml'));
    assert.equal(desired.services.stackarr.restart, 'unless-stopped');
    assert.equal(desired.services['app-updater'].restart, 'no');
    assert.equal(desired.services['image-cleanup'].restart, 'no');
    // Recovery must recreate/reconcile from generated Compose; stopProject itself never starts.
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('monitor launchers quote paths and reject external or Homebrew runtime dependencies', () => {
  const plist = render(
    'darwin',
    '/usr/local/bin/node',
    '/Users/test/App Support/storage.cjs',
    '/Users/test/state/storage-policy.json',
    '/Users/test/logs'
  );
  assert.match(plist, /com.stackarr.storage/);
  assert.match(plist, /KeepAlive/);
  assert.throws(
    () => render('darwin', '/opt/homebrew/bin/node', '/internal/storage.cjs', '/internal/policy', '/internal/logs'),
    /internal/
  );
  assert.throws(
    () => render('darwin', '/usr/bin/node', '/Volumes/Disk/storage.cjs', '/internal/policy', '/internal/logs'),
    /internal/
  );
  assert.match(
    render('linux', '/usr/bin/node', '/home/test/a b/storage.cjs', '/home/test/state/policy', '/home/test/logs'),
    /"\/home\/test\/a b\/storage.cjs"/
  );
});

test('internal-only CLI status does not enroll or create storage state', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'stackarr-storage-cli-'));
  try {
    const out = execFileSync('bash', [path.join(root, 'stackarr/bin/stackarr'), 'storage', 'status'], {
      env: { ...process.env, APP_ROOT_DEFAULT_OVERRIDE: dir, STACKARR_STORAGE_POLICY: '' },
      encoding: 'utf8'
    });
    assert.match(out, /not enabled/);
    assert.throws(() => readFileSync(path.join(dir, 'state/storage-policy.json')), /ENOENT/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('guard ordering covers bootstrap DB reads, generated Compose and backup publication', () => {
  const common = readFileSync(path.join(root, 'stackarr/lib/common.sh'), 'utf8');
  const load = common.slice(common.indexOf('load_env() {'));
  assert.ok(load.indexOf('stackarr_storage_guard') < load.indexOf('load_sqlite_runtime_config'));
  const backup = readFileSync(path.join(root, 'stackarr/scripts/backup-run.sh'), 'utf8');
  assert.match(backup, /stackarr_storage_guard\nprogress 97/);
});
