import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import ts from 'typescript';

const frontendRequire = createRequire(new URL('../package.json', import.meta.url));
const { NextRequest, NextResponse } = frontendRequire('next/server');

function compile(file: string, resolve: (id: string) => unknown) {
  const output = ts.transpileModule(readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX }
  }).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', output)(resolve, module, module.exports);
  return module.exports;
}

test('storage cache reads are passive; refresh requires a real API header or dashboard session', async () => {
  let refreshes = 0;
  const core = {
    readEnv: () => ({ STACKARR_API_KEY: 'fixture-api-key', STACKARR_SESSION_SECRET: 'fixture-session-secret' }),
    readSettings: () => ({ host: { authenticationMethod: 'none' } }),
    readConfiguredStorageCache: async () => [{ storageStatus: 'disconnected', impactedServices: ['plex'] }],
    refreshConfiguredDiskUsages: async () => {
      refreshes++;
      return { status: 'refreshed', disks: [] };
    }
  };
  const api = compile('lib/api.ts', (id) => (id === '@stackarr/core' ? core : frontendRequire(id))) as {
    setStackarrSessionCookie: (response: typeof NextResponse, request: typeof NextRequest) => typeof NextResponse;
  };
  const route = compile('app/api/v1/storage/capacity/route.ts', (id) => {
    if (id.endsWith('/lib/api')) return api;
    if (id === '@stackarr/core') return core;
    if (id === '@stackarr/core/database') return { withDashboardSettings: (read: () => Promise<unknown>) => read() };
    return frontendRequire(id);
  }) as {
    GET: (request: typeof NextRequest) => Promise<Response>;
    POST: (request: typeof NextRequest) => Promise<Response>;
  };
  const url = 'http://localhost/api/v1/storage/capacity';
  const post = (headers: Record<string, string> = {}, query = '') =>
    route.POST(
      new NextRequest(url + query, { method: 'POST', headers: { 'content-type': 'application/json', ...headers } })
    );
  const passive = await route.GET(new NextRequest(url));
  assert.equal(passive.status, 200);
  assert.equal(passive.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await passive.json(), { disks: [{ storageStatus: 'disconnected', impactedServices: ['plex'] }] });
  assert.equal((await post()).status, 401);
  assert.equal((await post({}, '?apikey=fixture-api-key')).status, 401);
  assert.equal((await post({ 'x-api-key': 'fixture-api-key', 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await post({ 'x-api-key': 'fixture-api-key', 'content-type': 'text/plain' })).status, 415);
  assert.equal(refreshes, 0);

  const response = api.setStackarrSessionCookie(new NextResponse(), new NextRequest(url));
  const session = response.cookies.get('stackarr_session');
  assert.ok(session);
  assert.equal((await post({ cookie: `stackarr_session=${session.value}` })).status, 200);
  assert.equal((await post({ 'x-api-key': 'fixture-api-key' })).status, 200);
  assert.equal(refreshes, 2);
});

test('Storage shows connection states, affected apps and paths alongside historical capacity', () => {
  const { createElement } = frontendRequire('react');
  const { renderToStaticMarkup } = frontendRequire('react-dom/server');
  const { StorageVolumes } = compile('components/StorageVolumes.tsx', (id) => {
    if (id.endsWith('.css')) return {};
    if (id === '../lib/formatBinaryBytes') return compile('lib/formatBinaryBytes.ts', frontendRequire);
    return frontendRequire(id);
  }) as { StorageVolumes: unknown };
  const disks = ['connected', 'unverified', 'disconnected'].map((storageStatus) => ({
    label: storageStatus,
    path: `/${storageStatus}`,
    paths: [`/${storageStatus}/Media`],
    totalSpace: storageStatus === 'disconnected' ? 2048 : null,
    freeSpace: storageStatus === 'disconnected' ? 1024 : null,
    capacityUpdatedAt: storageStatus === 'disconnected' ? 1_000 : undefined,
    storageStatus,
    impactedServices: storageStatus === 'connected' ? [] : ['plex']
  }));
  const html = renderToStaticMarkup(createElement(StorageVolumes, { disks }));
  assert.match(html, /data-connection="connected">Connected/);
  assert.match(html, /data-connection="unverified">Unverified/);
  assert.match(html, /data-connection="disconnected">Disconnected/);
  assert.match(html, /Affected services: plex/);
  assert.match(html, /Cached: .* used of .* free/);
  assert.match(html, /<time datetime="1970-01-01T00:00:01\.000Z">/i);
  assert.match(html, /<code>\/disconnected\/Media<\/code>/);
});
