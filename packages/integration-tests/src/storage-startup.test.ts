import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const script =
  process.env.STACKARR_STARTUP_TEST_CONTROL || require.resolve('../../../stackarr/scripts/storage-control.cjs');
const policy = path.join(path.dirname(script), 'storage-policy.cjs');
const { waitForStorageProof, failureCategory } = require(path.join(path.dirname(script), 'storage-startup.cjs'));

for (const kind of [
  'oversized',
  'directory',
  'symlink',
  'json',
  'null',
  'negative',
  'nonce',
  'digest',
  'stale',
  'absent'
]) {
  test(`real bridge ${kind}: only absent proof may retry to success`, async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'startup-bridge-'));
    const file = path.join(dir, 'storage-policy.json');
    const bridge = path.join(dir, 'storage-bridge');
    mkdirSync(bridge);
    writeFileSync(file, JSON.stringify({ version: 1, roots: [] }));
    const seen = new Set<string>();
    let hosts = 0;
    const responder = setInterval(() => {
      for (const entry of readdirSync(bridge).filter((name) => name.endsWith('.request'))) {
        if (seen.has(entry)) continue;
        seen.add(entry);
        const request = JSON.parse(readFileSync(path.join(bridge, entry), 'utf8'));
        const response = path.join(bridge, entry.replace('.request', '.response'));
        const reply = { ...request, ready: true, at: Date.now() };
        if (seen.size === 1) {
          if (kind === 'absent') continue;
          if (kind === 'directory') {
            mkdirSync(response);
            continue;
          }
          if (kind === 'symlink') {
            symlinkSync(path.join(dir, 'missing'), response);
            continue;
          }
          if (kind === 'oversized') {
            writeFileSync(response, 'x'.repeat(1025));
            continue;
          }
          if (kind === 'json') {
            writeFileSync(response, '{private malformed');
            continue;
          }
          if (kind === 'null') {
            writeFileSync(response, 'null');
            continue;
          }
          if (kind === 'negative') reply.ready = false;
          if (kind === 'nonce') reply.nonce = 'wrong';
          if (kind === 'digest') reply.digest = 'wrong';
          if (kind === 'stale') reply.at = 0;
        }
        writeFileSync(response, JSON.stringify(reply));
      }
    }, 5);
    try {
      const result = waitForStorageProof({
        host: () => {
          hosts++;
        },
        guest: () => require(script).checkGuest(file, { timeout: 250, attempts: kind === 'absent' ? 1 : 2 }),
        timeout: 2000,
        interval: 1
      });
      if (kind === 'absent') await result;
      else await assert.rejects(result, /^Error: Host storage proof denied or invalid; action blocked$/);
      assert.equal(seen.size, kind === 'absent' ? 2 : 1);
      assert.equal(hosts, kind === 'absent' ? 2 : 1);
    } finally {
      clearInterval(responder);
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

for (const code of ['ENOENT', 'ETIMEDOUT', 'EIO', 'ENXIO', 'STORAGE_PROOF_ABSENT']) {
  test(`startup retries ${code}, rechecking host before affirmative proof`, async () => {
    let calls = 0;
    let guests = 0;
    let clock = 0;
    await waitForStorageProof({
      host: () => {
        if (++calls === 1) throw Object.assign(new Error('private'), { code });
      },
      guest: async () => {
        guests++;
      },
      timeout: 10,
      interval: 1,
      now: () => clock,
      sleep: async (ms: number) => {
        clock += ms;
      }
    });
    assert.equal(calls, 2);
    assert.equal(guests, 1);
  });
}

for (const code of ['EPERM', 'EACCES', undefined]) {
  test(`startup never retries denial ${code}`, async () => {
    let calls = 0;
    await assert.rejects(
      waitForStorageProof({
        host: () => {
          calls++;
          throw Object.assign(new Error('identity mismatch'), { code });
        },
        guest: async () => assert.fail('guest must not run'),
        sleep: async () => assert.fail('must not retry')
      }),
      /identity mismatch/
    );
    assert.equal(calls, 1);
  });
}

test('persistent absent proof times out, and negative proof is not retried', async () => {
  let clock = 0;
  let calls = 0;
  await assert.rejects(
    waitForStorageProof({
      host: () => {
        calls++;
      },
      guest: async () => {
        throw Object.assign(new Error('absent'), { code: 'STORAGE_PROOF_ABSENT' });
      },
      timeout: 3,
      interval: 1,
      now: () => clock,
      sleep: async (ms: number) => {
        clock += ms;
      }
    }),
    /absent/
  );
  assert.equal(clock, 3);
  assert.equal(calls, 4);
  await assert.rejects(
    waitForStorageProof({
      host: () => {},
      guest: async () => {
        throw new Error('denied');
      },
      sleep: async () => assert.fail('negative proof must not retry')
    }),
    /denied/
  );
  assert.equal(failureCategory(new Error('secret path')), 'denied-or-invalid');
});

test('real host-check CLI recovers only startup timeout and preserves non-startup failure', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'startup-proof-'));
  const file = path.join(dir, 'storage-policy.json');
  const preload = path.join(dir, 'fixture.cjs');
  mkdirSync(path.join(dir, 'storage-bridge'));
  writeFileSync(file, JSON.stringify({ version: 1, roots: [] }));
  // Synthetic OS timeout at the real CLI seam. No live roots or Docker calls.
  writeFileSync(
    preload,
    `
    let count = 0;
    require(${JSON.stringify(policy)}).checkPolicy = () => {
      if (++count === 1) throw Object.assign(new Error('private diagnostic'), {code:'ETIMEDOUT'});
    };
    setInterval(() => require(${JSON.stringify(script)}).respond(${JSON.stringify(file)}, () => {}), 20).unref();
  `
  );
  try {
    for (const startup of [false, true]) {
      const result = spawnSync(process.execPath, ['--require', preload, script, 'host-check', file], {
        env: { ...process.env, STACKARR_RUN_SOURCE: startup ? 'startup' : '' },
        encoding: 'utf8',
        timeout: 10000
      });
      assert.equal(result.status, startup ? 0 : 1, result.stderr);
      assert.doesNotMatch(result.stderr, /private diagnostic/);
      if (!startup) assert.match(result.stderr, /etimedout/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
