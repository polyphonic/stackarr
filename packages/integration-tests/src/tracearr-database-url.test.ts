import assert from 'node:assert/strict';
import { execFile as execFileCallback } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFile = promisify(execFileCallback);
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const tsxLoader = path.join(repoRoot, 'packages/integration-tests/node_modules/tsx/dist/loader.mjs');
const customUrl = 'postgresql://external:p%40ss@pg.example.test:6543/analytics?sslmode=require';
const malformedUrl = 'mysql://external:password@pg.example.test:6543/analytics';
const invalidUrl = 'postgresql://%';
const managedUrl = 'postgres://tracearr:old-password@database:5432/tracearr';
const optionsUrl = `${managedUrl}?sslmode=require`;
const fragmentUrl = `${managedUrl}#connection`;
const alternatePasswordUrl = 'postgres://tracearr:custom-password@database:5432/tracearr';

async function inIsolatedConfig(source: string) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'stackarr-tracearr-url-')));
  try {
    const { stdout } = await execFile(process.execPath, ['--import', tsxLoader, '--input-type=module', '-e', source], {
      cwd: repoRoot,
      env: {
        ...process.env,
        STACKARR_DATABASE_FILE: path.join(root, 'stackarr.db'),
        APP_ROOT_DEFAULT_OVERRIDE: root,
        STACKARR_DATABASE_MODE: '',
        STACKARR_DATABASE_URL: '',
        STACKARR_LOG_DATABASE_URL: '',
        NODE_OPTIONS: '--max-old-space-size=512'
      }
    });
    return JSON.parse(stdout.trim());
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const seed = `
  const { readJsonSetting, writeJsonSetting } = await import('./packages/core/src/database.ts');
  const { readEnv, writeEnvConfig } = await import('./packages/core/src/env.ts');
  const base = { ENABLE_TRACEARR: 'true', TRACEARR_EMBY_SERVER_URL: 'http://emby.example.test',
    TRACEARR_POSTGRES_USER: 'tracearr', TRACEARR_POSTGRES_DATABASE: 'tracearr',
    TRACEARR_POSTGRES_PASSWORD: 'old-password', TRACEARR_DB_PASSWORD: 'old-password',
    TRACEARR_JWT_SECRET: 'jwt-secret', TRACEARR_COOKIE_SECRET: 'cookie-secret' };
`;

test('saved Tracearr URLs survive read normalization and unrelated config writes', async () => {
  const result = await inIsolatedConfig(`${seed}
    const results = [];
    for (const value of ${JSON.stringify([customUrl, malformedUrl, invalidUrl, optionsUrl, fragmentUrl, alternatePasswordUrl, managedUrl])}) {
      writeJsonSetting('stackarr.runtimeConfig', { ...base, TRACEARR_DATABASE_URL: value });
      const read = readEnv().TRACEARR_DATABASE_URL;
      const persisted = readJsonSetting('stackarr.runtimeConfig', {}).TRACEARR_DATABASE_URL;
      const saved = writeEnvConfig({ TIMEZONE: 'Etc/UTC' }).TRACEARR_DATABASE_URL;
      results.push({ read, persisted, saved });
    }
    console.log(JSON.stringify(results));
  `);
  assert.deepEqual(result, [
    { read: customUrl, persisted: customUrl, saved: customUrl },
    { read: malformedUrl, persisted: malformedUrl, saved: malformedUrl },
    { read: invalidUrl, persisted: invalidUrl, saved: invalidUrl },
    { read: optionsUrl, persisted: optionsUrl, saved: optionsUrl },
    { read: fragmentUrl, persisted: fragmentUrl, saved: fragmentUrl },
    { read: alternatePasswordUrl, persisted: alternatePasswordUrl, saved: alternatePasswordUrl },
    { read: managedUrl, persisted: managedUrl, saved: managedUrl }
  ]);
});

test('already-inconsistent stored Tracearr URL is ambiguous and remains untouched', async () => {
  const result = await inIsolatedConfig(`${seed}
    writeJsonSetting('stackarr.runtimeConfig', { ...base,
      TRACEARR_POSTGRES_PASSWORD: 'rotated-password', TRACEARR_DATABASE_URL: ${JSON.stringify(managedUrl)} });
    const read = readEnv().TRACEARR_DATABASE_URL;
    const saved = writeEnvConfig({ TRACEARR_POSTGRES_USER: 'new-user' }).TRACEARR_DATABASE_URL;
    console.log(JSON.stringify({ read, saved }));
  `);
  assert.deepEqual(result, { read: managedUrl, saved: managedUrl });
});

test('direct config writes rotate managed Tracearr user, database and password', async () => {
  const result = await inIsolatedConfig(`${seed}
    writeJsonSetting('stackarr.runtimeConfig', { ...base, TRACEARR_DATABASE_URL: ${JSON.stringify(managedUrl)} });
    const updated = writeEnvConfig({ TRACEARR_POSTGRES_USER: 'new-user',
      TRACEARR_POSTGRES_DATABASE: 'new-database', TRACEARR_POSTGRES_PASSWORD: 'new-password' });
    console.log(JSON.stringify({ url: updated.TRACEARR_DATABASE_URL, read: readEnv().TRACEARR_DATABASE_URL }));
  `);
  const expected = 'postgres://new-user:new-password@database:5432/new-database';
  assert.deepEqual(result, { url: expected, read: expected });
});

test('settings API preserves custom Tracearr URLs and rotates only managed URLs', async () => {
  const result = await inIsolatedConfig(`${seed}
    const { PUT } = await import('./apps/frontend/src/app/api/v1/config/stackarr/route.ts');
    const { NextRequest } = await import('./apps/frontend/node_modules/next/server.js');
    const results = [];
    for (const value of ${JSON.stringify([customUrl, malformedUrl, invalidUrl, optionsUrl, fragmentUrl, alternatePasswordUrl, managedUrl])}) {
      writeJsonSetting('stackarr.runtimeConfig', { ...base, TRACEARR_DATABASE_URL: value,
        STACKARR_API_KEY: 'fixture-api-key', PASSWORD: 'fixture-admin-password' });
      const response = await PUT(new NextRequest('http://127.0.0.1:7777/api/v1/config/stackarr', {
        method: 'PUT', headers: { 'content-type': 'application/json', 'x-api-key': 'fixture-api-key' },
        body: JSON.stringify({ config: { TIMEZONE: 'Etc/UTC', TRACEARR_POSTGRES_USER: 'new-user',
          TRACEARR_POSTGRES_DATABASE: 'new-database', TRACEARR_POSTGRES_PASSWORD: 'new-strong-password-123' },
          currentPassword: 'fixture-admin-password' })
      }));
      results.push({ status: response.status, url: readEnv().TRACEARR_DATABASE_URL, error: (await response.json()).error });
    }
    const explicit = await PUT(new NextRequest('http://127.0.0.1:7777/api/v1/config/stackarr', {
      method: 'PUT', headers: { 'content-type': 'application/json', 'x-api-key': 'fixture-api-key' },
      body: JSON.stringify({ config: { TRACEARR_DATABASE_URL: ${JSON.stringify(customUrl)} }, currentPassword: 'fixture-admin-password' })
    }));
    results.push({ status: explicit.status, url: readEnv().TRACEARR_DATABASE_URL });
    const sameHostOverride = await PUT(new NextRequest('http://127.0.0.1:7777/api/v1/config/stackarr', {
      method: 'PUT', headers: { 'content-type': 'application/json', 'x-api-key': 'fixture-api-key' },
      body: JSON.stringify({ config: { TRACEARR_DATABASE_URL: ${JSON.stringify(alternatePasswordUrl)} },
        currentPassword: 'fixture-admin-password' })
    }));
    results.push({ status: sameHostOverride.status, url: readEnv().TRACEARR_DATABASE_URL });
    console.log(JSON.stringify(results));
  `);
  assert.deepEqual(result, [
    { status: 200, url: customUrl },
    { status: 200, url: malformedUrl },
    { status: 200, url: invalidUrl },
    { status: 200, url: optionsUrl },
    { status: 200, url: fragmentUrl },
    { status: 200, url: alternatePasswordUrl },
    { status: 200, url: 'postgres://new-user:new-strong-password-123@database:5432/new-database' },
    { status: 200, url: customUrl },
    { status: 200, url: alternatePasswordUrl }
  ]);
});
