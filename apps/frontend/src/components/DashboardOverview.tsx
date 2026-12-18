import type { StackMetrics } from '@stackarr/core';
import { formatBinaryBytes } from '../lib/formatBinaryBytes';
import styles from './DashboardOverview.module.css';
import { StorageVolumes } from './StorageVolumes';
import { Grid, Panel, Stat } from './ui';

export function DashboardOverview({ metrics }: { metrics: StackMetrics }) {
  const runningText =
    metrics.serviceCounts.dockerRunning === null
      ? 'Docker unavailable'
      : `${metrics.serviceCounts.dockerRunning} running`;

  return (
    <>
      <Grid>
        <Stat
          label="Services"
          value={`${metrics.serviceCounts.configured}/${metrics.serviceCounts.total} configured`}
          tone="purple"
        />
        <Stat
          label="Docker Runtime"
          value={runningText}
          tone={metrics.serviceCounts.dockerRunning === null ? 'warn' : 'good'}
        />
        <Stat
          label="CPU Load"
          value={`${metrics.performance.cpuLoadPercent}%`}
          tone={metrics.performance.cpuLoadPercent > 80 ? 'bad' : 'neutral'}
        />
        <Stat
          label="Memory Used"
          value={`${metrics.performance.memoryUsedPercent}%`}
          tone={metrics.performance.memoryUsedPercent > 85 ? 'bad' : 'neutral'}
        />
      </Grid>

      <div className={styles.dashboardGrid}>
        <Panel title="Performance">
          <div className={styles.gauges}>
            <Gauge label="CPU" value={metrics.performance.cpuLoadPercent} />
            <Gauge label="Memory" value={metrics.performance.memoryUsedPercent} />
            <Sparkline
              label="Load Average"
              values={metrics.performance.loadAverage.map((value) => Math.round(value * 100))}
            />
          </div>
        </Panel>
      </div>
    </>
  );
}

export function StorageOverview({ metrics }: { metrics: Pick<StackMetrics, 'disks'> }) {
  const cached = metrics.disks.some((disk) => disk.storageStatus !== undefined);
  const mounted = metrics.disks.filter((disk) =>
    !cached ? disk.mountPoint !== null : disk.storageStatus === 'connected'
  );
  const offline = metrics.disks.filter((disk) => disk.storageStatus === 'disconnected').length;
  const unverified = metrics.disks.filter((disk) => disk.storageStatus === 'unverified').length;
  const measurable = mounted.filter((disk) => disk.totalSpace !== null && disk.freeSpace !== null);
  const total = measurable.reduce((sum, disk) => sum + (disk.totalSpace ?? 0), 0);
  const free = measurable.reduce((sum, disk) => sum + (disk.freeSpace ?? 0), 0);
  const used = Math.max(0, total - free);

  return (
    <details className={styles.storageAccordion}>
      <summary className={styles.storageAccordionSummary}>
        <strong>Storage</strong>
        <span>
          {measurable.length > 0
            ? `${formatBinaryBytes(free)} available of ${formatBinaryBytes(total)}${cached ? ' (cached)' : ''}`
            : 'Capacity unavailable'}{' '}
          · {mounted.length} {cached ? 'connected' : 'mounted drives'}
          {offline > 0 && ` · ${offline} disconnected`}
          {unverified > 0 && ` · ${unverified} unverified`}
        </span>
      </summary>
      <p className={styles.storageNote}>
        {cached ? (
          <>
            Totals use cached measurements for connected volumes.{' '}
            <a href="/settings/mediamanagement#storage">Refresh capacity in Settings</a>.
          </>
        ) : (
          'Filesystem free space on mounted drives; Finder may include reclaimable space in Available.'
        )}
      </p>
      <div className={styles.storageSummary}>
        <div>
          <span>Total capacity</span>
          <strong>{measurable.length > 0 ? formatBinaryBytes(total) : 'Unavailable'}</strong>
        </div>
        <div>
          <span>Used</span>
          <strong>{measurable.length > 0 ? formatBinaryBytes(used) : 'Unavailable'}</strong>
        </div>
        <div>
          <span>Available</span>
          <strong>{measurable.length > 0 ? formatBinaryBytes(free) : 'Unavailable'}</strong>
        </div>
        <div>
          <span>{cached ? 'Connected volumes' : 'Mounted drives'}</span>
          <strong>{mounted.length}</strong>
        </div>
      </div>
      <StorageVolumes disks={metrics.disks} />
    </details>
  );
}

function Gauge({ label, value }: { label: string; value: number }) {
  return (
    <div className={styles.gauge}>
      <svg viewBox="0 0 120 70" aria-label={`${label} ${value}%`}>
        <path d="M15 60a45 45 0 0 1 90 0" pathLength="100" className={styles.track} />
        <path
          d="M15 60a45 45 0 0 1 90 0"
          pathLength="100"
          className={styles.fill}
          style={{ strokeDasharray: `${value} 100` }}
        />
      </svg>
      <strong>{value}%</strong>
      <span>{label}</span>
    </div>
  );
}

function Sparkline({ label, values }: { label: string; values: number[] }) {
  const max = Math.max(...values, 100);
  const points = values.map((value, index) => `${index * 50},${48 - (value / max) * 42}`).join(' ');

  return (
    <div className={styles.sparkline}>
      <span>{label}</span>
      <svg viewBox="0 0 100 52" preserveAspectRatio="none">
        <polyline className={styles.sparklineLine} points={points} fill="none" strokeWidth="3" />
      </svg>
    </div>
  );
}
