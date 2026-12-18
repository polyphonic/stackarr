const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { PassThrough } = require('node:stream');
const { test } = require('node:test');
const vm = require('node:vm');

const filename = require.resolve('./storage-events.cjs');
const source = fs.readFileSync(filename, 'utf8');

function load(platform, dependencies) {
  const mod = { exports: {} };
  vm.runInThisContext(`(function(require, module, __dirname, process) {${source}\n})`, { filename })(
    (name) => dependencies[name] ?? require(name),
    mod,
    __dirname,
    { platform }
  );
  return mod.exports;
}

function listener(platform = 'darwin') {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    killCount: 0,
    kill() {
      this.killCount++;
    }
  });
  const calls = [];
  const { subscribe } = load(platform, {
    'node:child_process': {
      spawn(exe, args) {
        calls.push([exe, args]);
        return child;
      }
    }
  });
  const errors = [];
  const stop = subscribe({
    onReady: () => calls.push('ready'),
    onChange: () => calls.push('change'),
    onError: (error) => errors.push(error)
  });
  return { child, calls, errors, stop };
}

test('subscribe waits for the armed helper, relays changes, and cleans up silently', () => {
  const { child, calls, errors, stop } = listener();
  assert.match(calls[0][0], /\/storage-events-darwin$/);
  assert.deepEqual(calls[0][1], ['watch']);
  child.stdout.write('rea');
  assert.equal(calls.length, 1);
  child.stdout.write('dy\nchange\ncha');
  child.stdout.write('nge\n');
  assert.deepEqual(calls.slice(1), ['ready', 'change', 'change']);
  stop();
  stop();
  child.stdout.write('change\n');
  child.emit('close', 0, null);
  assert.deepEqual(calls.slice(1), ['ready', 'change', 'change']);
  assert.deepEqual(errors, []);
  assert.equal(child.stdin.destroyed, true);
  assert.equal(child.killCount, 1);
});

test('subscribe reports terminal failures exactly once before or after ready', () => {
  const before = listener('linux');
  assert.equal(before.calls[0][0], '/usr/bin/python3');
  assert.match(before.calls[0][1].at(-1), /\/storage-events-linux\.py$/);
  before.child.emit('error', new Error('ENOENT'));
  before.child.emit('close', -2, null);
  assert.equal(before.calls.length, 1);
  assert.equal(before.errors.length, 1);
  assert.match(before.errors[0].message, /ENOENT/);

  const after = listener();
  after.child.stdout.write('ready\n');
  after.child.emit('close', null, 'SIGKILL');
  assert.deepEqual(after.calls.slice(1), ['ready']);
  assert.equal(after.errors.length, 1);
  assert.match(after.errors[0].message, /SIGKILL/);
});

test('subscribe fails closed if the helper changes before arming or sends a second ready', () => {
  for (const messages of ['change\n', 'ready\nready\nchange\n']) {
    const { child, calls, errors } = listener();
    child.stdout.write(messages);
    assert.equal(calls.includes('change'), false);
    assert.equal(errors.length, 1);
    assert.equal(child.killCount, 1);
  }
});

test('Linux mountTable decodes mountinfo and honors mount and superblock ro flags', () => {
  const mountinfo =
    String.raw`19 12 0:4 / / rw,nosuid shared:1 - apfs /dev/root rw
20 19 8:1 /bind\040root /mnt/test\040a\011b\012c\134040 ro,nosuid shared:2 master:1 - ext4 /dev/name\134disk rw
21 19 8:2 / /mnt/super rw - ext4 /dev/ro ro,nosuid
22 19 8:3 / /mnt/test\040a\011b\012c\134040 rw - ext4 /dev/over rw` + '\n';
  const { mountTable } = load('linux', {
    'node:fs': {
      readFileSync(file, encoding) {
        assert.equal(file, '/proc/self/mountinfo');
        assert.equal(encoding, 'utf8');
        return mountinfo;
      }
    }
  });
  assert.deepEqual(mountTable(), [
    { mountPoint: '/', device: '/dev/root', readOnly: false },
    { mountPoint: '/mnt/test a\tb\nc\\040', device: '/dev/name\\disk', readOnly: true },
    { mountPoint: '/mnt/super', device: '/dev/ro', readOnly: true },
    { mountPoint: '/mnt/test a\tb\nc\\040', device: '/dev/over', readOnly: false }
  ]);
});

test('Darwin mountTable uses the cached native snapshot without interpreting names', () => {
  const { mountTable } = load('darwin', {
    'node:child_process': {
      execFileSync(exe, args) {
        assert.match(exe, /\/storage-events-darwin$/);
        assert.deepEqual(args, ['list']);
        return '/mnt/a on b (c)\n\0/dev/d\0' + '1\0/\0root\0' + '0\0';
      }
    }
  });
  assert.deepEqual(mountTable(), [
    { mountPoint: '/mnt/a on b (c)\n', device: '/dev/d', readOnly: true },
    { mountPoint: '/', device: 'root', readOnly: false }
  ]);
});

test('mountTable does not turn empty or malformed metadata into a missing-mount result', () => {
  for (const raw of ['', 'garbage\n']) {
    assert.throws(load('linux', { 'node:fs': { readFileSync: () => raw } }).mountTable, /mountinfo/);
    assert.throws(
      load('darwin', {
        'node:child_process': { execFileSync: () => raw }
      }).mountTable,
      /mount table/
    );
  }
});

test('Darwin native helper arms real kqueue and filters synthetic table changes', {
  skip: process.platform !== 'darwin',
  timeout: 15_000
}, async (t) => {
  const scratch = fs.mkdtempSync(join(tmpdir(), 'stackarr-storage-events-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const binary = join(scratch, 'storage-events-darwin');
  execFileSync(
    '/usr/bin/cc',
    [
      '-std=c11',
      '-D_DARWIN_C_SOURCE',
      '-O2',
      '-Wall',
      '-Wextra',
      '-Werror',
      '-o',
      binary,
      join(__dirname, 'storage-events-darwin.test.c')
    ],
    { stdio: 'pipe', timeout: 10_000 }
  );
  const stagedModule = join(scratch, 'storage-events.cjs');
  fs.copyFileSync(filename, stagedModule);
  const { mountTable, subscribe } = require(stagedModule);
  assert.deepEqual(mountTable(), [
    { mountPoint: '/', device: 'fixture root', readOnly: false },
    { mountPoint: '/cache/a on b (c)\n', device: 'fixture volume', readOnly: true }
  ]);
  assert.equal(
    execFileSync(binary, ['watch'], {
      env: { ...process.env, STACKARR_TEST_VFS_EVENTS: '1' },
      encoding: 'utf8',
      timeout: 2000
    }),
    'ready\nchange\nchange\nchange\n'
  );
  await new Promise((resolve, reject) => {
    const stop = subscribe({
      onReady() {
        stop();
        resolve();
      },
      onChange() {
        reject(new Error('Static fixture produced a change'));
      },
      onError: reject
    });
    t.after(stop);
  });
});
