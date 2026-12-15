import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const ids = ['hevc', 'english-original-dubs'] as const;
const cli = (...args: string[]) =>
  spawnSync(path.join(repo, 'bin/stackarr'), ['fileflows', ...args], { encoding: 'utf8' });

test('the CLI discovers and streams exactly the two manual FileFlows imports without a service', () => {
  const listed = cli('presets', 'list');
  assert.equal(listed.status, 0, listed.stderr);
  assert.deepEqual(
    listed.stdout
      .trim()
      .split('\n')
      .map((line) => line.split('\t')[0]),
    ids
  );
  for (const id of ids) {
    const shown = cli('presets', 'show', id);
    assert.equal(shown.status, 0, shown.stderr);
    const flow = JSON.parse(shown.stdout);
    assert.equal(flow.Type, 0);
    assert.match(flow.Name, /^Stackarr /);
    assert.equal(flow.Parts.length, 2);
    assert.equal(flow.Parts[0].FlowElementUid, 'FileFlows.BasicNodes.File.InputFile');
    assert.equal(flow.Parts[1].FlowElementUid, 'FileFlows.BasicNodes.Functions.Function');
    assert.deepEqual(flow.Parts[0].OutputConnections, [{ Input: 1, Output: 1, InputNode: flow.Parts[1].Uid }]);
    assert.deepEqual(flow.Parts[1].OutputConnections, []);
    assert.ok(!flow.Parts.some((part: { ErrorConnection?: unknown }) => part.ErrorConnection));
    assert.equal(typeof flow.Parts[1].Model.Code, 'string');
  }
  const generated = spawnSync(process.execPath, ['stackarr/presets/fileflows/generate.cjs', '--check'], {
    cwd: repo,
    encoding: 'utf8'
  });
  assert.equal(generated.status, 0, generated.stderr);
});

test('the managed host installer carries both import artifacts into its standalone CLI bundle', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'stackarr-fileflows-installed-'));
  try {
    const source = path.join(root, 'source');
    const runtime = path.join(root, 'installed');
    const env = { PATH: process.env.PATH, HOME: root, APP_ROOT_DEFAULT_OVERRIDE: runtime };
    // Stage portable code only, never copy an active checkout's ignored state.
    for (const entry of [
      'bin/stackarr',
      'lib/common.sh',
      'lib/storage-guard.sh',
      'scripts/fileflows.sh',
      ...ids.map((id) => `presets/fileflows/${id}.json`)
    ]) {
      const target = path.join(source, entry);
      mkdirSync(path.dirname(target), { recursive: true });
      copyFileSync(path.join(repo, 'stackarr', entry), target);
    }
    const installed = spawnSync(
      'bash',
      ['-c', 'source "$1"; install_managed_host_runtime', 'bash', path.join(source, 'lib/common.sh')],
      { env, encoding: 'utf8' }
    );
    assert.equal(installed.status, 0, installed.stderr);
    const executable = installed.stdout.trim();
    assert.equal(executable, path.join(runtime, 'state', 'host-runtime', 'bin', 'stackarr'));
    rmSync(source, { recursive: true, force: true });
    for (const id of ids) {
      const exported = spawnSync(executable, ['fileflows', 'presets', 'show', id], { env, encoding: 'utf8' });
      assert.equal(exported.status, 0, exported.stderr);
      assert.equal(exported.stdout, cli('presets', 'show', id).stdout);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('unknown, malformed and extra preset arguments fail without printing an import or touching runtime paths', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'stackarr-fileflows-cli-'));
  try {
    for (const args of [[], ['show'], ['show', '../hevc'], ['show', 'hevc', 'extra'], ['list', 'extra']]) {
      const result = spawnSync(path.join(repo, 'bin/stackarr'), ['fileflows', 'presets', ...args], {
        cwd: root,
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: root, APP_ROOT: root, CONFIG_ROOT: root }
      });
      assert.equal(result.status, 2);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /Usage:/);
      assert.deepEqual(readdirSync(root), []);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('exported presets process only synthetic copies with real Linux FFmpeg in disposable Docker', (t) => {
  const image = process.env.STACKARR_FILEFLOWS_TEST_IMAGE;
  if (!image) return t.skip('set STACKARR_FILEFLOWS_TEST_IMAGE to a local Linux image with node and FFmpeg');
  const root = mkdtempSync(path.join(tmpdir(), 'stackarr-fileflows-docker-'));
  const name = `stackarr-fileflows-fixture-${randomUUID()}`;
  const label = 'org.stackarr.fileflows-fixture';
  const common = path.join(root, 'common');
  try {
    const fixtures = path.join(root, 'fixtures');
    mkdirSync(common);
    mkdirSync(fixtures);
    copyFileSync(
      path.join(repo, 'packages/integration-tests/scripts/fileflows-presets-docker.cjs'),
      path.join(fixtures, 'test.cjs')
    );
    for (const id of ids) {
      const exported = cli('presets', 'show', id);
      assert.equal(exported.status, 0, exported.stderr);
      writeFileSync(path.join(fixtures, `${id}.json`), exported.stdout);
    }
    const result = spawnSync(
      'docker',
      [
        'run',
        '--rm',
        '--name',
        name,
        '--label',
        `${label}=${name}`,
        '--pull',
        'never',
        '--network',
        'none',
        '--cpus',
        '1',
        '--memory',
        '512m',
        ...(process.getuid && process.getgid ? ['--user', `${process.getuid()}:${process.getgid()}`] : []),
        '--mount',
        `type=bind,src=${fixtures},dst=/fixtures,readonly`,
        '--mount',
        `type=bind,src=${common},dst=/app/common`,
        '--entrypoint',
        'node',
        '--',
        image,
        '/fixtures/test.cjs',
        '/fixtures'
      ],
      { encoding: 'utf8', timeout: 90_000 }
    );
    assert.equal(result.status, 0, result.stderr || String(result.error));
    assert.match(result.stdout, /Docker synthetic presets passed/);
  } finally {
    // If the client times out, --rm only takes effect when the container exits.
    const remaining = () =>
      spawnSync('docker', ['ps', '-aq', '--no-trunc', '--filter', `label=${label}=${name}`], {
        encoding: 'utf8',
        timeout: 15_000
      });
    const found = remaining();
    if (found.status === 0 && found.stdout.trim()) {
      const id = found.stdout.trim();
      assert.match(id, /^[a-f0-9]{64}$/);
      const inspected = spawnSync('docker', ['inspect', id], { encoding: 'utf8', timeout: 15_000 });
      assert.equal(inspected.status, 0, inspected.stderr);
      const [container] = JSON.parse(inspected.stdout);
      assert.equal(container.Id, id);
      assert.equal(container.Name, `/${name}`);
      assert.equal(container.Config.Labels[label], name);
      assert.ok(
        container.Mounts.some(
          (mount: { Destination: string; Source: string }) =>
            mount.Destination === '/app/common' && mount.Source === common
        )
      );
      const stopped = spawnSync('docker', ['stop', '--time', '2', id], { encoding: 'utf8', timeout: 15_000 });
      const verified = remaining();
      assert.equal(verified.status, 0, verified.stderr);
      assert.equal(verified.stdout.trim(), '', stopped.stderr || `Fixture container remains: ${id}`);
    }
    rmSync(root, { recursive: true, force: true });
  }
});
