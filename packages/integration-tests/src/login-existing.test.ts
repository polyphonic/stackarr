import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const script = path.resolve(import.meta.dirname, '../../../stackarr/scripts/startup-existing.sh');
const up = path.resolve(import.meta.dirname, '../../../stackarr/scripts/up.sh');

test('guarded boot recovery replays mixed and fully interrupted projects offline', () => {
  const result = spawnSync(
    'python3',
    ['-B', '-m', 'unittest', 'discover', '-s', path.dirname(script), '-p', 'test_boot_recovery.py'],
    { encoding: 'utf8', timeout: 120_000 }
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Ran [1-9]\d* tests/);
});

test('login preserves existing containers and refuses stopped, absent, or invalid projects', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'stackarr-login-'));
  const bin = path.join(root, 'bin');
  mkdirSync(bin);
  const calls = path.join(root, 'calls');
  writeFileSync(
    path.join(bin, 'docker'),
    `#!/bin/bash\nprintf '%s\\n' "$*" >> "$STACKARR_FIXTURE_CALLS"\n[[ "$1" == ps ]] || exit 72\nif [[ "$2" == -q ]]; then\n  [[ "$STACKARR_FIXTURE_STATE" != running ]] || printf 'old-id\\n'\nelse\n  [[ "$STACKARR_FIXTURE_STATE" == absent ]] || printf 'old-id\\n'\nfi\n`
  );
  chmodSync(path.join(bin, 'docker'), 0o755);
  try {
    for (const [state, project, expected] of [
      ['running', 'stack', 0],
      ['stopped', 'stack', 1],
      ['absent', 'stack', 1],
      ['running', 'invalid/project', 1]
    ] as const) {
      writeFileSync(calls, '');
      const result = spawnSync('bash', [script], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          STACKARR_FIXTURE_CALLS: calls,
          STACKARR_FIXTURE_STATE: state,
          COMPOSE_PROJECT_NAME: project
        }
      });
      assert.equal(result.status, expected, result.stderr);
      const commands = readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean);
      assert.ok(
        commands.every(
          (command) => command.startsWith('ps -') && command.includes('label=com.docker.compose.project=stack')
        )
      );
      assert.equal(commands.length, project.includes('/') ? 0 : state === 'absent' ? 1 : 2);
    }
    const source = readFileSync(up, 'utf8');
    assert.ok(
      source.indexOf('"$ROOT_DIR/scripts/startup-existing.sh"') <
        source.indexOf('start_existing_database_for_runtime_config')
    );
    assert.ok(source.indexOf('exit 0\nelse') < source.indexOf('stackarr_compose "${profile_args[@]}" up'));
    assert.doesNotMatch(
      source.slice(0, source.indexOf('exit 0\nelse')),
      /pull_initial_compose_images|--remove-orphans/
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
