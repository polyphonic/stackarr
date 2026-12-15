import assert from 'node:assert/strict';
import { execFile as execFileCallback } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { mergeEditableEnv } from '../../core/src/env.ts';

const execFile = promisify(execFileCallback);
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const common = path.join(repoRoot, 'stackarr/lib/common.sh');
const downloads = path.join(repoRoot, 'stackarr/scripts/downloads.sh');

async function isolatedDownloads() {
  const root = await mkdtemp(path.join(tmpdir(), 'stackarr-password-fixture-'));
  const source = await readFile(downloads, 'utf8');
  const script = path.join(root, 'downloads-functions.sh');
  await writeFile(
    script,
    source
      .replace(/^ROOT_DIR=.*$/m, `ROOT_DIR=${JSON.stringify(path.join(repoRoot, 'stackarr'))}`)
      .replace(/main "\$@"\s*$/, '')
  );
  await writeFile(path.join(root, 'downloads.json'), '{}');
  return { root, script };
}

test('global credential overrides stale and redacted managed aliases in runtime config', () => {
  const result = mergeEditableEnv(
    { PASSWORD: 'old', TRANSMISSION_PASSWORD: 'legacy', SONARR_PASSWORD: '********' },
    { PASSWORD: 'new-secret', TRANSMISSION_PASSWORD: 'masked-preview' }
  );
  for (const key of ['TRANSMISSION_PASSWORD', 'SONARR_PASSWORD', 'RADARR_PASSWORD', 'QBITTORRENT_PASSWORD']) {
    assert.equal(result[key], 'new-secret', key);
  }
});

test('shell runtime always exports global managed credential even with stale overrides', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'stackarr-shell-password-'));
  try {
    const { stdout } = await execFile(
      'bash',
      [
        '-c',
        'source "$1"; load_sqlite_runtime_config() { :; }; load_env; printf "%s\\n%s\\n%s\\n" "$TRANSMISSION_PASSWORD" "$SONARR_PASSWORD" "$RADARR_PASSWORD"',
        'bash',
        common
      ],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          APP_ROOT: root,
          CONFIG_ROOT: path.join(root, 'config'),
          STATE_ROOT: path.join(root, 'state'),
          STACKARR_DATABASE_FILE: path.join(root, 'absent.db'),
          STACKARR_COMPOSE_ENV_FILE: path.join(root, 'absent.env'),
          STACKARR_DATABASE_MODE: 'app-default',
          STACKARR_DATABASE_URL: '',
          PASSWORD: 'new-secret',
          TRANSMISSION_PASSWORD: 'stale',
          SONARR_PASSWORD: '********',
          RADARR_PASSWORD: ''
        }
      }
    );
    assert.deepEqual(stdout.trim().split('\n'), ['new-secret', 'new-secret', 'new-secret']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Transmission Arr payload repairs stale and omitted credentials while preserving other fields', async () => {
  const { root, script } = await isolatedDownloads();
  try {
    const current = {
      id: 7,
      name: 'Transmission',
      fields: [
        { name: 'host', value: 'manually-overridden' },
        { name: 'password', value: '********' },
        { name: 'tvCategory', value: 'old' },
        { name: 'custom', value: 'retain-me' }
      ]
    };
    const shell =
      'source "$1"; DOWNLOADS_CONFIG_FILE="$2"; USERNAME=admin; TRANSMISSION_PASSWORD=new-secret; build_servarr_transmission_client_payload "$3" tvCategory TV 1';
    const { stdout } = await execFile('bash', [
      '-c',
      shell,
      'bash',
      script,
      path.join(root, 'downloads.json'),
      JSON.stringify(current)
    ]);
    const payload = JSON.parse(stdout);
    const fields = Object.fromEntries(
      payload.fields.map((field: { name: string; value: unknown }) => [field.name, field.value])
    );
    assert.equal(fields.password, 'new-secret');
    assert.equal(fields.username, 'admin');
    assert.equal(fields.host, 'transmission');
    assert.equal(fields.custom, 'retain-me');
    assert.equal(payload.id, 7);
    current.fields = current.fields.filter((field) => field.name !== 'password');
    const omitted = await execFile('bash', [
      '-c',
      shell,
      'bash',
      script,
      path.join(root, 'downloads.json'),
      JSON.stringify(current)
    ]);
    assert.equal(
      JSON.parse(omitted.stdout).fields.find((field: { name: string }) => field.name === 'password').value,
      'new-secret'
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Arr native read-back and connection test repair saved login without changing external clients', async () => {
  const { root, script } = await isolatedDownloads();
  const external = { id: 9, name: 'External client', fields: [{ name: 'host', value: 'external.example' }] };
  let managed: Record<string, unknown> = {
    id: 7,
    name: 'Transmission',
    fields: [
      { name: 'host', value: 'old-host' },
      { name: 'port', value: 9091 },
      { name: 'urlBase', value: '/transmission/' },
      { name: 'username', value: 'old-user' },
      { name: 'password', value: '********' }
    ]
  };
  let writes = 0;
  let tests = 0;
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/api/v3/downloadclient' && request.method === 'GET') {
      response.end(JSON.stringify([managed, external]));
    } else if (request.url === '/api/v3/downloadclient/7' && request.method === 'PUT') {
      writes++;
      managed = body;
      response.end(JSON.stringify(managed));
    } else if (request.url === '/api/v3/downloadclient/7' && request.method === 'GET') {
      response.end(JSON.stringify(managed));
    } else if (request.url === '/api/v3/downloadclient/test' && request.method === 'POST') {
      tests++;
      const fields = Object.fromEntries(
        body.fields.map((field: { name: string; value: unknown }) => [field.name, field.value])
      );
      response.end(JSON.stringify(fields.password === 'new-secret' ? [] : [{ errorMessage: 'authentication failed' }]));
    } else {
      response.statusCode = 404;
      response.end('{}');
    }
  });
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}/api/v3/downloadclient`;
    const shell =
      'source "$1"; DOWNLOADS_CONFIG_FILE="$2"; USERNAME=admin; TRANSMISSION_PASSWORD=new-secret; patch_servarr_transmission_client "fixture" "$3" "$3" fixture-key tvCategory TV false';
    await execFile('bash', ['-c', shell, 'bash', script, path.join(root, 'downloads.json'), base]);
    assert.equal(writes, 1);
    assert.equal(tests, 1);
    assert.deepEqual(external, {
      id: 9,
      name: 'External client',
      fields: [{ name: 'host', value: 'external.example' }]
    });
    const fields = Object.fromEntries(
      (managed.fields as { name: string; value: unknown }[]).map((field) => [field.name, field.value])
    );
    assert.equal(fields.username, 'admin');
    assert.equal(fields.password, 'new-secret');
    assert.equal(fields.host, 'transmission');
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('Transmission RPC check requires authenticated session handshake', async () => {
  const { root, script } = await isolatedDownloads();
  try {
    const fakeCurl = path.join(root, 'curl');
    await writeFile(
      fakeCurl,
      '#!/bin/sh\ncase " $* " in\n  *" -D - "*) printf "HTTP/1.1 409 Conflict\\r\\nX-Transmission-Session-Id: fixture-id\\r\\n" ;;\n  *"X-Transmission-Session-Id: fixture-id"*) printf "200" ;;\n  *) exit 1 ;;\nesac\n'
    );
    await execFile('chmod', ['+x', fakeCurl]);
    const shell =
      'source "$1"; USERNAME=admin; TRANSMISSION_PASSWORD=new-secret; TRANSMISSION_URL=http://127.0.0.1:9091/transmission/web/; verify_transmission_rpc_login';
    await execFile('bash', ['-c', shell, 'bash', script], {
      env: { ...process.env, PATH: `${root}:${process.env.PATH}` }
    });
    await writeFile(fakeCurl, '#!/bin/sh\nprintf "401"\n');
    await assert.rejects(
      execFile('bash', ['-c', shell, 'bash', script], { env: { ...process.env, PATH: `${root}:${process.env.PATH}` } })
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
