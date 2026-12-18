import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { StackarrEnv } from '../src/env';
import { configuredDiskUsages, refreshConfiguredDiskUsages } from '../src/metrics';

test('enrolled reads never request a proof; manual refresh caches a validated capacity report', async (t) => {
  const state = await mkdtemp(path.join(os.tmpdir(), 'quiet-storage-'));
  t.after(() => rm(state, { force: true, recursive: true }));
  const bridge = path.join(state, 'storage-bridge');
  await mkdir(bridge);
  const policy = '{}';
  const digest = createHash('sha256').update(policy).digest('hex');
  const policyFile = path.join(state, 'storage-policy.json');
  await writeFile(policyFile, policy);
  const env = { STATE_ROOT: state } as StackarrEnv;
  const mountPoint = '/Volumes/Example';
  const library = `${mountPoint}/Library`;
  const status = (value: string, at = Date.now()) =>
    writeFile(
      path.join(bridge, 'storage-status.json'),
      JSON.stringify({
        version: 1,
        digest,
        updatedAt: at,
        status: value,
        volumes: [{ mountPoint, paths: [library], status: value, services: ['plex'] }]
      })
    );

  await status('connected');
  const passive = () =>
    configuredDiskUsages(
      env,
      () => assert.fail('passive enrolled reads must not probe capacity'),
      async () => assert.fail('passive enrolled reads must not discover service storage')
    );
  const requests = async () => (await readdir(bridge)).filter((name) => name.endsWith('.request'));
  const initial = await passive();
  assert.equal(initial[0].storageStatus, 'connected');
  assert.equal(initial[0].totalSpace, null);
  assert.deepEqual(initial[0].impactedServices, []);
  assert.deepEqual(await configuredDiskUsages(env), initial);
  assert.deepEqual(await requests(), []);

  const refresh = refreshConfiguredDiskUsages(env);
  const requestName = await findRequest();
  const request = JSON.parse(await readFile(path.join(bridge, requestName), 'utf8'));
  assert.equal(request.operation, 'capacity-report');
  assert.equal(request.digest, digest);
  assert.equal(requestName, `${request.nonce}.request`);
  await publish({
    ...request,
    ready: true,
    at: Date.now(),
    roots: [{ path: library, service: 'plex', reason: 'Library location', source: 'native-library' }],
    issues: [],
    entries: [
      {
        path: library,
        status: 'available',
        usage: {
          filesystem: '/dev/example',
          volumeId: 'fixture-identity',
          mountPoint,
          requestedPath: library,
          realPath: library,
          totalKilobytes: 1024,
          availableKilobytes: 256,
          usedPercent: 75
        }
      }
    ]
  });
  const refreshed = await refresh;
  assert.equal(refreshed.status, 'refreshed');
  const [cached] = await passive();
  assert.equal(cached.totalSpace, 1048576);
  assert.equal(cached.freeSpace, 262144);
  assert.ok(cached.capacityUpdatedAt);
  assert.equal(cached.associations?.[0].service, 'plex');
  assert.deepEqual(await requests(), []);

  await status('disconnected');
  const [offline] = await passive();
  assert.equal(offline.storageStatus, 'disconnected');
  assert.deepEqual(offline.impactedServices, ['plex']);
  assert.equal(offline.capacityUpdatedAt, cached.capacityUpdatedAt);
  assert.equal(offline.totalSpace, cached.totalSpace);
  await status('disconnected', Date.now() - 36_000);
  const [stale] = await configuredDiskUsages(env);
  assert.equal(stale.storageStatus, 'unverified');
  assert.deepEqual(stale.impactedServices, ['plex']);
  assert.equal(stale.totalSpace, cached.totalSpace);
  assert.deepEqual(await requests(), []);

  const failed = refreshConfiguredDiskUsages(env);
  const deniedRequest = JSON.parse(await readFile(path.join(bridge, await findRequest()), 'utf8'));
  await publish({ ...deniedRequest, ready: false, at: Date.now() });
  assert.equal((await failed).status, 'unavailable');
  assert.equal((await passive())[0].capacityUpdatedAt, cached.capacityUpdatedAt);

  await writeFile(policyFile, '{"changed":true}');
  const [changed] = await passive();
  assert.equal(changed.totalSpace, null);
  assert.equal(changed.storageStatus, 'unverified');
  await rm(policyFile);
  await writeFile(path.join(state, 'storage-enrollment.json'), '{"version":1,"phase":"ready"}');
  assert.equal((await passive())[0].storageStatus, 'unverified');
  assert.deepEqual(await requests(), []);

  async function findRequest() {
    for (let attempt = 0; attempt < 200; attempt++) {
      const [name] = await requests();
      if (name) return name;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('Missing manual bridge request');
  }
  async function publish(reply: Record<string, unknown>) {
    const [name] = await requests();
    const file = path.join(bridge, name.replace(/\.request$/, '.response'));
    await writeFile(`${file}.tmp`, JSON.stringify(reply));
    await rename(`${file}.tmp`, file);
  }
});
