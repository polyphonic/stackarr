import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { type StackarrTask, summarizeHomeTasks } from '@stackarr/core/tasks';

const frontend = (file: string) => readFile(new URL(`../../../apps/frontend/src/${file}`, import.meta.url), 'utf8');

test('Home renders without diagnostics and keeps graphs on a protected, on-demand page', async () => {
  const home = await frontend('app/page.tsx');
  const client = await frontend('components/DashboardClient.tsx');
  assert.doesNotMatch(
    home + client,
    /getConfiguredStackMetrics|getHomelabPerformanceAction|PerformanceOverview|<DashboardOverview/
  );
  assert.match(home, /requireDashboardAuth\('\/'\)/);
  assert.match(client, /href="\/performance"/);
  const graphs = await frontend('app/performance/page.tsx');
  assert.match(graphs, /requireDashboardAuth\('\/performance'\)/);
  assert.match(graphs, /<PerformanceOverview/);
});

test('Home keeps older active work, limits recent rows and does not stream historical logs', () => {
  const history: StackarrTask[] = Array.from({ length: 100 }, (_, index) => ({
    id: String(index),
    commandName: 'StackStart',
    commandLabel: 'Start',
    queuedAt: new Date().toISOString(),
    status: index === 99 ? 'running' : index === 0 ? 'failed' : 'completed',
    output: 'x'.repeat(5000) + '\nPROGRESS 50 Updating',
    error: 'full diagnostic'
  }));
  const rows = summarizeHomeTasks(history);
  assert.equal(rows.length, 9);
  assert.equal(rows[0]?.status, 'failed');
  assert.equal(rows[0]?.output, undefined);
  assert.equal(rows[0]?.error, undefined);
  assert.equal(rows.at(-1)?.id, '99');
  assert.ok(rows.at(-1)?.output?.endsWith('PROGRESS 50 Updating'));
  assert.ok(JSON.stringify(rows).length < 5000);
  assert.ok((history[0]?.output?.length ?? 0) > 5000);
});
