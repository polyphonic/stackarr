import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { composeServicesAffectedByEnvironment } from '../../core/src/composeRuntime';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const composeFile = path.join(repo, 'stackarr/docker-compose.yml');

test('FileFlows PostgreSQL is provisioned only when opted in with a dedicated password', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'stackarr-fileflows-pg-'));
  try {
    const calls = path.join(root, 'calls');
    writeFileSync(path.join(root, 'psql'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$CALLS"\ncat >/dev/null\n', {
      mode: 0o700
    });
    const init = (mode: string, enabled: string, optIn: string, password = '', deployment = 'managed') => {
      writeFileSync(calls, '');
      return spawnSync('sh', ['stackarr/scripts/database-init.sh'], {
        cwd: repo,
        encoding: 'utf8',
        env: {
          PATH: `${root}:/usr/bin:/bin`,
          CALLS: calls,
          DATABASE_SUPERUSER_PASSWORD: 'fixture-admin',
          STACKARR_DATABASE_MODE: mode,
          POSTGRES_DEPLOYMENT_MODE: deployment,
          ENABLE_FILEFLOWS: enabled,
          FILEFLOWS_POSTGRES_ENABLED: optIn,
          FILEFLOWS_POSTGRES_PASSWORD: password
        }
      });
    };
    assert.equal(init('app-default', 'true', 'false').status, 0);
    assert.doesNotMatch(readFileSync(calls, 'utf8'), /fileflows/);
    assert.equal(init('postgres', 'false', 'true').status, 0);
    assert.doesNotMatch(readFileSync(calls, 'utf8'), /fileflows/);
    assert.notEqual(init('app-default', 'true', 'true', 'fixture-dedicated').status, 0);
    assert.equal(readFileSync(calls, 'utf8'), '');
    assert.notEqual(init('postgres', 'true', 'true').status, 0);
    assert.equal(readFileSync(calls, 'utf8'), '');
    for (const deployment of ['external', 'independent']) {
      assert.notEqual(init('postgres', 'true', 'true', 'fixture-dedicated', deployment).status, 0);
      assert.equal(readFileSync(calls, 'utf8'), '');
    }
    assert.equal(init('postgres', 'true', 'true', 'fixture-dedicated').status, 0);
    assert.match(
      readFileSync(calls, 'utf8'),
      /app_db=fileflows -v app_user=fileflows -v app_password=fixture-dedicated/
    );
    assert.match(readFileSync(calls, 'utf8'), /-d fileflows -v app_user=fileflows -v app_schema=public/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('FileFlows enables and reapplies independently of Tdarr', () => {
  const source = readFileSync(composeFile, 'utf8');
  assert.deepEqual(composeServicesAffectedByEnvironment(source, ['ENABLE_FILEFLOWS']), ['fileflows']);
  assert.deepEqual(composeServicesAffectedByEnvironment(source, ['FILEFLOWS_IMAGE', 'FILEFLOWS_WEB_PORT']), [
    'fileflows'
  ]);
  assert.deepEqual(composeServicesAffectedByEnvironment(source, ['FILEFLOWS_API_TOKEN']), []);
  assert.deepEqual(composeServicesAffectedByEnvironment(source, ['FILEFLOWS_POSTGRES_ENABLED']), ['fileflows']);
});

test('FileFlows Compose is opt-in and binds only canonical libraries and app folders', (t) => {
  if (spawnSync('docker', ['compose', 'version'], { stdio: 'ignore' }).status !== 0) {
    t.skip('Docker Compose CLI is unavailable');
    return;
  }
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    DOCKER_CONFIG: process.env.DOCKER_CONFIG,
    DOCKER_HOST: process.env.DOCKER_HOST,
    APP_ROOT: '/srv/stackarr',
    CONFIG_ROOT: '/srv/stackarr-config',
    MEDIA_ROOT: '/srv/media'
  };
  const render = (...args: string[]) =>
    JSON.parse(
      execFileSync('docker', ['compose', '-f', composeFile, ...args, 'config', '--format', 'json'], {
        env,
        encoding: 'utf8'
      })
    );
  assert.equal(render().services.fileflows, undefined);
  const service = render('--profile', 'fileflows').services.fileflows;
  assert.equal(service.image, 'revenz/fileflows:stable');
  assert.equal(service.depends_on, undefined);
  assert.deepEqual(
    service.ports.map(({ host_ip, published, target }: Record<string, unknown>) => [host_ip, published, target]),
    [['127.0.0.1', '19200', 5000]]
  );
  assert.deepEqual(
    Object.fromEntries(
      service.volumes.map(
        ({
          type,
          source,
          target,
          bind
        }: {
          type: string;
          source: string;
          target: string;
          bind: { create_host_path: boolean };
        }) => {
          assert.equal(type, 'bind');
          assert.equal(bind.create_host_path, false);
          return [target, source];
        }
      )
    ),
    {
      '/app/Data': '/srv/stackarr-config/fileflows/data',
      '/app/Logs': '/srv/stackarr-config/fileflows/logs',
      '/app/common': '/srv/stackarr-config/fileflows/common',
      '/temp': '/srv/stackarr/cache/fileflows',
      '/data/TV Shows': '/srv/media/TV Shows',
      '/data/Movies': '/srv/media/Movies'
    }
  );
});

test('FileFlows prepares only its own directories after host storage verification', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'stackarr-fileflows-mounts-'));
  const media = path.join(root, 'media');
  const env = {
    ...process.env,
    APP_ROOT: root,
    CONFIG_ROOT: path.join(root, 'config'),
    MEDIA_ROOT: media,
    ENABLE_TDARR: 'false',
    FILEFLOWS_POSTGRES_ENABLED: 'false'
  };
  const prepare = (guard: string) =>
    spawnSync(
      'bash',
      [
        '-euc',
        `source "$1"; stackarr_storage_guard() { ${guard}; }; prepare_fileflows_mounts`,
        'bash',
        'stackarr/lib/common.sh'
      ],
      { cwd: repo, env, encoding: 'utf8' }
    );
  try {
    assert.notEqual(prepare('true').status, 0);
    assert.equal(existsSync(media), false);
    mkdirSync(path.join(media, 'Movies'), { recursive: true });
    mkdirSync(path.join(media, 'TV Shows'));
    writeFileSync(path.join(media, 'Movies/existing.txt'), 'fixture');
    assert.equal(prepare('exit 23').status, 23);
    assert.equal(existsSync(env.CONFIG_ROOT), false);
    const prepared = prepare('true');
    assert.equal(prepared.status, 0, prepared.stderr);
    for (const folder of [
      'config/fileflows/data',
      'config/fileflows/logs',
      'config/fileflows/common',
      'cache/fileflows'
    ])
      assert.equal(existsSync(path.join(root, folder)), true);
    assert.equal(readFileSync(path.join(media, 'Movies/existing.txt'), 'utf8'), 'fixture');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('FileFlows signs licensed API status requests and otherwise reports UI availability', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'stackarr-fileflows-api-'));
  try {
    execFileSync(
      process.execPath,
      [
        '--import',
        path.join(repo, 'packages/integration-tests/node_modules/tsx/dist/loader.mjs'),
        '--input-type=module',
        '-e',
        `
      import assert from 'node:assert/strict';
      import { createHmac } from 'node:crypto';
      const { writeEnvConfig, readEnv, redactEnv } = await import('./packages/core/src/env.ts');
      const { getServices } = await import('./packages/core/src/services.ts');
      const { getFileFlowsStatusAction } = await import('./packages/core/src/actions/fileflows.ts');
      const { getServiceStatusAction } = await import('./packages/core/src/actions/services.ts');
      const { getToolServiceRequirement } = await import('./packages/core/src/mcp/controlPlane.ts');
      const { getToolCatalogEntry } = await import('./packages/core/src/mcp/toolCatalog.ts');
      assert.deepEqual(getToolServiceRequirement(getToolCatalogEntry('stackarr_get_fileflows_status')), {allOf:['fileflows']});
      const seen = new Set();
      let apiStatus = 200;
      globalThis.fetch = async (url, options) => {
        if (url.endsWith(':19241/')) return new Response(null, { status: 302 });
        assert.equal(url, 'http://127.0.0.1:19241/api/status');
        assert.equal(options.redirect, 'error');
        const headers = new Headers(options.headers);
        const timestamp = headers.get('X-Timestamp');
        const nonce = headers.get('X-Nonce');
        assert.match(nonce, /^[a-f0-9]{32}$/);
        assert.ok(Math.abs(Date.now() / 1000 - Number(timestamp)) < 10);
        assert.ok(!seen.has(nonce));
        seen.add(nonce);
        assert.equal(headers.get('X-Signature'), createHmac('sha256', 'fixture-signing-token').update('GET:/api/status:' + timestamp + ':' + nonce + ':').digest('hex'));
        assert.equal(headers.get('Authorization'), null);
        return Response.json({ secret: 'never-return-this' }, { status: apiStatus });
      };
      assert.equal(getServices().find(s => s.name === 'fileflows').mode, 'disabled');
      await assert.rejects(getFileFlowsStatusAction(), /disabled/);
      writeEnvConfig({ ENABLE_FILEFLOWS: 'true', FILEFLOWS_WEB_PORT: '19241' });
      assert.equal(getServices().find(s => s.name === 'fileflows').browserUrl, 'https://fileflows.stack');
      await assert.rejects(getFileFlowsStatusAction(), /not configured/);
      const available = await getServiceStatusAction({ service: 'fileflows' });
      assert.equal(available.reachable, true);
      assert.equal(available.authentication, 'notConfigured');
      assert.equal(seen.size, 0);
      writeEnvConfig({ FILEFLOWS_API_TOKEN: 'fixture-signing-token' });
      assert.notEqual(redactEnv(readEnv()).FILEFLOWS_API_TOKEN, 'fixture-signing-token');
      assert.deepEqual(await getFileFlowsStatusAction(), { service: 'fileflows', reachable: true, authentication: 'verified' });
      apiStatus = 404;
      await assert.rejects(getFileFlowsStatusAction(), { message: /API is unavailable/ });
      assert.equal(seen.size, 2);
    `
      ],
      {
        cwd: repo,
        env: {
          PATH: process.env.PATH,
          HOME: root,
          TMPDIR: root,
          STACKARR_RUNTIME: 'test',
          STACKARR_DATABASE_FILE: path.join(root, 'stackarr.db')
        },
        stdio: ['ignore', 'pipe', 'pipe']
      }
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
