import assert from 'node:assert/strict';
import { execFile as execFileCallback } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFile = promisify(execFileCallback);
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const tsxLoader = path.join(repoRoot, 'packages/integration-tests/node_modules/tsx/dist/loader.mjs');

function sqliteTestEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env = { ...process.env, ...overrides };
  delete env.STACKARR_DATABASE_MODE;
  delete env.STACKARR_DATABASE_URL;
  delete env.STACKARR_LOG_DATABASE_URL;
  return env;
}

test('Postgres action history retains full output and review state beyond one MiB', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'stackarr-task-output-'));
  try {
    // Use a real child process so the stdout limit applies to the aggregate, not each task.
    await writeFile(
      path.join(root, 'psql'),
      `#!/usr/bin/env node
const sql = require('node:fs').readFileSync(0, 'utf8');
if (sql.includes('json_agg')) {
  if (process.env.FAIL_HISTORY_READ) process.exit(1);
  process.stdout.write(JSON.stringify(['failed', 'blocked', 'completed'].map((status, i) => ({
    id: String(i), command_name: 'Backup', command_label: 'Backup', status,
    queued_at: '2026-01-01T00:00:00.000Z', output: 'x'.repeat(500000) + i,
    reviewed_at: i === 1 ? '2026-01-02T00:00:00.000Z' : null
  }))));
}
`,
      { mode: 0o700 }
    );
    const { stdout } = await execFile(
      process.execPath,
      [
        '--import',
        tsxLoader,
        '--input-type=module',
        '-e',
        `const { readTasks } = await import('./packages/core/src/tasks.ts');
         console.log(JSON.stringify(readTasks().map(t => [t.status, t.output.length, t.output.at(-1), !!t.reviewedAt])));
         process.env.FAIL_HISTORY_READ = '1';
         const { default: assert } = await import('node:assert/strict');
         assert.throws(readTasks, /Postgres task history could not be read/);`
      ],
      {
        cwd: repoRoot,
        env: {
          ...sqliteTestEnv(),
          PATH: `${root}${path.delimiter}${process.env.PATH}`,
          STACKARR_REPO_ROOT: root,
          STACKARR_DATABASE_MODE: 'postgres',
          STACKARR_DATABASE_URL: 'postgres://localhost:1/fixture'
        }
      }
    );
    assert.deepEqual(JSON.parse(stdout), [
      ['failed', 500001, '0', false],
      ['blocked', 500001, '1', true],
      ['completed', 500001, '2', false]
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('task logger uses the published database endpoint only on the host', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'stackarr-task-logger-'));
  try {
    await writeFile(
      path.join(root, 'psql'),
      `#!/usr/bin/env node
require('node:fs').readFileSync(0);
const args = process.argv.slice(2);
require('node:fs').appendFileSync(process.env.PROBE, args[1] + ':' + args[3] + '\\n');
`,
      { mode: 0o700 }
    );
    for (const [runtime, host, expected] of [
      ['host', 'database', '127.0.0.1:5544'],
      ['host', 'db.internal', 'localhost:5545'],
      ['docker', 'database', 'database:5432'],
      ['docker-updater', 'db.internal', 'db.internal:5432'],
      ['host', 'remote.example', 'remote.example:5432']
    ] as const) {
      const probe = path.join(root, `${runtime}-${host}`);
      const env = {
        ...sqliteTestEnv(),
        PATH: `${root}${path.delimiter}${process.env.PATH}`,
        PROBE: probe,
        STACKARR_RUNTIME: runtime,
        STACKARR_DATABASE_URL: `postgresql://${host}:5432/fixture`,
        DATABASE_HOST_PORT: '5544',
        POSTGRES_DEPLOYMENT_MODE: host === 'database' ? 'bundled' : 'independent',
        POSTGRES_HOST: 'db.internal',
        POSTGRES_PORT: '5432',
        POSTGRES_HOST_ADDRESS: 'localhost',
        POSTGRES_HOST_PORT: '5545'
      };
      await execFile(process.execPath, ['stackarr/scripts/task-log.cjs', 'create'], { cwd: repoRoot, env });
      const endpoints = (await readFile(probe, 'utf8')).trim().split('\n');
      assert.deepEqual([...new Set(endpoints)], [expected]);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('controller restart fails only orphaned queued and running tasks', async () => {
  const { interruptedTasksAfterControllerRestart } = await import('../../core/src/tasks.ts');
  const tasks = [
    {
      id: 'old-running',
      commandName: 'SecurityApply' as const,
      commandLabel: 'Apply security credentials',
      status: 'running' as const,
      queuedAt: '2026-08-13T09:00:00.000Z',
      startedAt: '2026-08-13T09:01:00.000Z'
    },
    {
      id: 'old-queued',
      commandName: 'ApplyDownloadsPreset' as const,
      commandLabel: 'Apply downloads preset',
      status: 'queued' as const,
      queuedAt: '2026-08-13T09:02:00.000Z'
    },
    {
      id: 'new-running',
      commandName: 'ApplyNamingPreset' as const,
      commandLabel: 'Apply naming preset',
      status: 'running' as const,
      queuedAt: '2026-08-13T09:06:00.000Z',
      startedAt: '2026-08-13T09:07:00.000Z'
    },
    {
      id: 'recent-handoff',
      commandName: 'SecurityApply' as const,
      commandLabel: 'Apply security credentials',
      status: 'running' as const,
      queuedAt: '2026-08-13T09:00:00.000Z',
      startedAt: '2026-08-13T09:01:00.000Z',
      output: 'STACKARR_TASK_HANDOFF_STARTED Security apply handed to the maintenance worker'
    },
    {
      id: 'completed',
      commandName: 'ApplyNamingPreset' as const,
      commandLabel: 'Apply naming preset',
      status: 'completed' as const,

      queuedAt: '2026-08-13T09:00:00.000Z'
    }
  ];

  const result = interruptedTasksAfterControllerRestart(tasks, '2026-08-13T09:05:00.000Z', '2026-08-13T09:10:00.000Z');

  assert.equal(result[0]?.status, 'failed');
  assert.equal(result[0]?.error, 'Task was interrupted by a Stackarr controller restart.');
  assert.equal(result[1]?.status, 'failed');
  assert.equal(result[2]?.status, 'running');
  assert.equal(result[3]?.status, 'running');
  assert.equal(result[4]?.status, 'completed');
});

test('a fresh MCP reader preserves another process’s live task until the controller actually restarts', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'stackarr-controller-task-test-'));
  const database = path.join(root, 'stackarr.db');
  const taskStarted = new Date(Date.now() - 120_000).toISOString();
  const controllerBoot = new Date(Date.now() - 180_000).toISOString();
  const restartedBoot = new Date(Date.now() - 60_000).toISOString();
  const runReader = async (script: string, marker: string) => {
    const { stdout } = await execFile(process.execPath, ['--import', tsxLoader, '--input-type=module', '-e', script], {
      cwd: repoRoot,
      env: sqliteTestEnv({
        STACKARR_RUNTIME: 'docker',
        STACKARR_CONTROLLER_STARTED_AT: marker,
        STACKARR_DATABASE_FILE: database
      })
    });
    return JSON.parse(stdout);
  };

  try {
    const owner = (await runReader(
      `
      const { createQueuedTask, updateTask } = await import('./packages/core/src/tasks.ts');
      const task = createQueuedTask('Backup', 'Back up Stackarr');
      updateTask(task.id, { status: 'running', queuedAt: '${taskStarted}', startedAt: '${taskStarted}' });
      console.log(JSON.stringify(task.id));
    `,
      controllerBoot
    )) as string;
    const live = (await runReader(
      `
      const { readTasks } = await import('./packages/core/src/tasks.ts');
      console.log(JSON.stringify(readTasks().find(task => task.id === '${owner}')));
    `,
      controllerBoot
    )) as { status: string };
    assert.equal(live.status, 'running', 'a new MCP process must not mistake its own start for a controller restart');

    const orphan = (await runReader(
      `
      const { readTasks } = await import('./packages/core/src/tasks.ts');
      console.log(JSON.stringify(readTasks().find(task => task.id === '${owner}')));
    `,
      restartedBoot
    )) as { status: string; error?: string };
    assert.equal(orphan.status, 'failed');
    assert.equal(orphan.error, 'Task was interrupted by a Stackarr controller restart.');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('stale maintenance handoffs fail instead of remaining active forever', async () => {
  const { expireStaleTaskHandoffs } = await import('../../core/src/tasks.ts');
  const tasks = [
    {
      id: 'orphaned-security-worker',
      commandName: 'SecurityApply' as const,
      commandLabel: 'Apply security credentials',
      status: 'running' as const,
      queuedAt: '2026-08-13T09:00:00.000Z',
      startedAt: '2026-08-13T09:01:00.000Z',
      output: 'STACKARR_TASK_HANDOFF_STARTED Security apply handed to the maintenance worker'
    },
    {
      id: 'recent-security-worker',
      commandName: 'SecurityApply' as const,
      commandLabel: 'Apply security credentials',
      status: 'running' as const,
      queuedAt: '2026-08-13T09:08:00.000Z',
      startedAt: '2026-08-13T09:09:00.000Z',
      output: 'STACKARR_TASK_HANDOFF_STARTED Security apply handed to the maintenance worker'
    }
  ];

  const result = expireStaleTaskHandoffs(tasks, '2026-08-13T09:10:00.000Z', 5 * 60 * 1000);

  assert.equal(result[0]?.status, 'failed');
  assert.equal(result[0]?.endedAt, '2026-08-13T09:10:00.000Z');
  assert.equal(result[0]?.exitCode, 1);
  assert.equal(result[0]?.error, 'The maintenance worker did not report completion before the handoff deadline.');
  assert.equal(result[1]?.status, 'running');
});

test('task handoff detection is shared by every command runner', async () => {
  const { commandStartedTaskHandoff } = await import('../../core/src/tasks.ts');

  assert.equal(
    commandStartedTaskHandoff(
      'SecurityApply',
      0,
      'STACKARR_TASK_HANDOFF_STARTED Security apply handed to the maintenance worker'
    ),
    true
  );
  assert.equal(
    commandStartedTaskHandoff(
      'UpdateStackarr',
      0,
      'STACKARR_UPDATE_HANDOFF_STARTED Stackarr update handed to the maintenance worker'
    ),
    true
  );
  assert.equal(commandStartedTaskHandoff('UpdateStackarr', 1, 'STACKARR_UPDATE_HANDOFF_STARTED'), false);
  assert.equal(commandStartedTaskHandoff('Backup', 0, 'STACKARR_TASK_HANDOFF_STARTED'), false);
});

test('task updates patch one row without dropping newer queued tasks', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'stackarr-tasks-test-'));

  try {
    const { stdout } = await execFile(
      process.execPath,
      [
        '--import',
        tsxLoader,
        '--input-type=module',
        '-e',
        `
          const { createQueuedTask, readTasks, updateTask } = await import('./packages/core/src/tasks.ts');

          const first = createQueuedTask('ApplyNamingPreset', 'Apply naming preset');
          const second = createQueuedTask('ApplyDownloadsPreset', 'Apply downloads preset');
          updateTask(first.id, { status: 'running', output: 'still here' });

          console.log(JSON.stringify({
            first,
            second,
            tasks: readTasks().map((task) => ({
              id: task.id,
              status: task.status,
              output: task.output ?? ''
            }))
          }));
        `
      ],
      {
        cwd: repoRoot,
        env: sqliteTestEnv({ STACKARR_DATABASE_FILE: path.join(root, 'stackarr.db') })
      }
    );

    type TaskRow = { id: string; status: string; output: string };
    const result = JSON.parse(stdout) as { first: { id: string }; second: { id: string }; tasks: TaskRow[] };
    const byId = new Map<string, TaskRow>(result.tasks.map((task) => [task.id, task]));
    assert.equal(byId.get(result.first.id)?.status, 'running');
    assert.equal(byId.get(result.first.id)?.output, 'still here');
    assert.equal(byId.get(result.second.id)?.status, 'queued');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('failed task reviews persist without changing the failure result', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'stackarr-task-review-test-'));

  try {
    const { stdout } = await execFile(
      process.execPath,
      [
        '--import',
        tsxLoader,
        '--input-type=module',
        '-e',
        `
          const { createQueuedTask, readTasks, setTaskReviewState, updateTask } = await import('./packages/core/src/tasks.ts');

          const failed = createQueuedTask('ApplyNamingPreset', 'Apply naming preset');
          const queued = createQueuedTask('ApplyDownloadsPreset', 'Apply downloads preset');
          updateTask(failed.id, { status: 'failed', error: 'test failure' });
          const reviewed = setTaskReviewState([failed.id, queued.id], true);
          const afterReview = readTasks();
          setTaskReviewState([failed.id], false);
          const reopened = readTasks().find((task) => task.id === failed.id);

          console.log(JSON.stringify({ failed, queued, reviewed, afterReview, reopened }));
        `
      ],
      {
        cwd: repoRoot,
        env: sqliteTestEnv({ STACKARR_DATABASE_FILE: path.join(root, 'stackarr.db') })
      }
    );

    const result = JSON.parse(stdout) as {
      failed: { id: string };
      queued: { id: string };
      reviewed: Array<{ id: string; status: string; reviewedAt?: string }>;
      afterReview: Array<{ id: string; status: string; reviewedAt?: string }>;
      reopened?: { status: string; reviewedAt?: string | null };
    };
    assert.deepEqual(
      result.reviewed.map((task) => task.id),
      [result.failed.id]
    );
    assert.equal(result.reviewed[0]?.status, 'failed');
    assert.ok(result.reviewed[0]?.reviewedAt);
    assert.ok(result.afterReview.find((task) => task.id === result.failed.id)?.reviewedAt);
    assert.equal(result.afterReview.find((task) => task.id === result.queued.id)?.reviewedAt, undefined);
    assert.equal(result.reopened?.status, 'failed');
    assert.equal(result.reopened?.reviewedAt, undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('existing task databases gain review state without losing history', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'stackarr-task-migration-test-'));
  const databasePath = path.join(root, 'stackarr.db');

  try {
    const { stdout } = await execFile(
      process.execPath,
      [
        '--import',
        tsxLoader,
        '--input-type=module',
        '-e',
        `
          const { DatabaseSync } = await import('node:sqlite');
          const database = new DatabaseSync(process.env.STACKARR_DATABASE_FILE);
          database.exec(\`
            create table tasks (
              id text primary key,
              command_name text not null,
              command_label text not null,
              status text not null,
              queued_at text not null,
              started_at text,
              ended_at text,
              exit_code integer,
              output text,
              error text,
              created_at text not null default (datetime('now')),
              updated_at text not null default (datetime('now'))
            );
            insert into tasks (id, command_name, command_label, status, queued_at, error)
            values ('legacy-failure', 'ApplyNamingPreset', 'Apply naming preset', 'failed', '2026-07-26T00:00:00.000Z', 'legacy failure');
          \`);
          database.close();

          const { readTasks, setTaskReviewState } = await import('./packages/core/src/tasks.ts');
          const before = readTasks();
          setTaskReviewState(['legacy-failure'], true);
          const after = readTasks();
          console.log(JSON.stringify({ before, after }));
        `
      ],
      {
        cwd: repoRoot,
        env: sqliteTestEnv({ STACKARR_DATABASE_FILE: databasePath })
      }
    );

    const result = JSON.parse(stdout) as {
      before: Array<{ id: string; status: string; reviewedAt?: string }>;
      after: Array<{ id: string; status: string; reviewedAt?: string }>;
    };
    assert.equal(result.before[0]?.id, 'legacy-failure');
    assert.equal(result.before[0]?.reviewedAt, undefined);
    assert.equal(result.after[0]?.status, 'failed');
    assert.ok(result.after[0]?.reviewedAt);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
