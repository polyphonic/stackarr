import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { ServiceConfigModel } from '@stackarr/core';
import { readDockerRunningCount } from '@stackarr/core/metrics';
import { valuesFromConfig } from '../../../apps/frontend/src/lib/serviceConfigDraft';

const root = fileURLToPath(new URL('../../../', import.meta.url));

test('runtime count filters by selected project and running state, dedupes services and ignores oneoffs', () => {
  let invocation: string[] = [];
  const result = readDockerRunningCount('another-project', ((command: string, args: string[]) => {
    assert.equal(command, 'docker');
    invocation = args;
    return 'web|False\nweb|False\nworker|false\nscript|True\n';
  }) as typeof import('node:child_process').execFileSync);
  assert.deepEqual(result, { count: 2 });
  assert.deepEqual(invocation.slice(0, 5), [
    'ps',
    '--filter',
    'label=com.docker.compose.project=another-project',
    '--filter',
    'status=running'
  ]);
  assert.ok(!invocation.includes('compose'));
});

test('runtime count differentiates timeout, denied socket, unavailable daemon and empty result', () => {
  for (const [code, expected] of [
    ['ETIMEDOUT', 'timeout'],
    ['EACCES', 'unauthorized'],
    ['ENOENT', 'unavailable']
  ] as const) {
    const result = readDockerRunningCount('stack', (() => {
      throw Object.assign(new Error(code), { code });
    }) as typeof import('node:child_process').execFileSync);
    assert.deepEqual(result, { count: null, error: expected });
  }
  assert.deepEqual(
    readDockerRunningCount('stack', (() => {
      throw Object.assign(new Error('Docker CLI failed'), {
        stderr: 'permission denied while trying to connect to the Docker daemon socket'
      });
    }) as typeof import('node:child_process').execFileSync),
    { count: null, error: 'unauthorized' }
  );
  assert.deepEqual(
    readDockerRunningCount('stack', (() => '') as unknown as typeof import('node:child_process').execFileSync),
    { count: 0 }
  );
  assert.deepEqual(
    readDockerRunningCount('stack', (() => 'malformed') as unknown as typeof import('node:child_process').execFileSync),
    {
      count: null,
      error: 'unavailable'
    }
  );
});

test('dashboard maps timeout and denied access to distinct copy without claiming outage', async () => {
  const source = await readFile(path.join(root, 'apps/frontend/src/components/DashboardClient.tsx'), 'utf8');
  assert.match(source, /Container Count Timed Out/);
  assert.match(source, /This does not mean Docker is offline/);
  assert.match(source, /Container Runtime Access Denied/);
  assert.match(source, /Container Runtime Unavailable/);
});

test('saved secret remains blank in draft and editor explicitly preserves it without rendering masked preview', async () => {
  const config = {
    service: { name: 'tracearr' },
    groups: [
      {
        fields: [
          {
            id: 'tracearrApiKey',
            type: 'password',
            secret: true,
            value: 'masked-preview',
            source: { source: 'env', key: 'TRACEARR_API_KEY' }
          }
        ]
      }
    ]
  } as ServiceConfigModel;
  assert.equal(valuesFromConfig(config).tracearrApiKey, '');
  const source = await readFile(path.join(root, 'apps/frontend/src/components/ServiceDirectory.tsx'), 'utf8');
  assert.match(source, /hasSavedSecret=\{Boolean\(field\.secret && field\.value\)\}/);
  assert.match(source, /Saved value exists\. Leave blank to keep it unchanged\./);
  assert.match(source, /if \(field\.secret && !String\(value \?\? ''\)\.trim\(\)\) \{\s*continue;/);
  assert.doesNotMatch(source, /placeholder=\{savedPreview\}/);
});
