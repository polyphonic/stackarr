'use client';

import type { HomeMetrics, ServiceSummary, StackarrTask } from '@stackarr/core';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { compareServicesByDisplayName } from '../lib/serviceOrdering';
import { AppHealthSummary, HealthCheckCoverage, useAppHealthSummary } from './AppHealthSummary';
import { CommandButton } from './CommandButton';
import styles from './DashboardClient.module.css';
import { StorageOverview } from './DashboardOverview';
import { icons } from './icons';
import { ServiceLogo } from './ServiceLogo';
import { TaskProgressView, useLiveTasks } from './TaskProgress';
import { Badge, Panel, SearchInput } from './ui';
import { useHomeMetrics } from './useHomeMetrics';

type HomeApp = Pick<ServiceSummary, 'name' | 'displayName' | 'category' | 'status' | 'localUrl' | 'browserUrl'>;

export function DashboardClient({
  configured,
  services,
  missingCount,
  tasks,
  favoriteNames,
  diskWarningThresholdPercent
}: {
  configured: boolean;
  services: HomeApp[];
  missingCount: number;
  tasks: StackarrTask[];
  favoriteNames: string[];
  diskWarningThresholdPercent: number;
}) {
  const [searchTerm, setSearchTerm] = useState('');
  const health = useAppHealthSummary();
  const metrics = useHomeMetrics();
  const liveTasks = useLiveTasks(tasks, { home: true });
  const normalizedSearch = searchTerm.trim().toLowerCase();
  const visibleServices = useMemo(() => [...services].sort(compareServicesByDisplayName), [services]);
  const favoriteRank = new Map(favoriteNames.map((name, index) => [name, index]));
  const needsAttention = useMemo(
    () => buildAttentionItems(configured, missingCount, metrics, liveTasks, diskWarningThresholdPercent),
    [diskWarningThresholdPercent, liveTasks, metrics, missingCount, configured]
  );
  const activeTasks = liveTasks.filter((task) => task.status === 'queued' || task.status === 'running');
  const recentTasks = liveTasks.filter((task) => task.status !== 'queued' && task.status !== 'running').slice(0, 4);
  const featuredServices = visibleServices
    .filter((service) => service.browserUrl || service.localUrl)
    .sort(
      (a, b) =>
        (favoriteRank.get(a.name) ?? 999) - (favoriteRank.get(b.name) ?? 999) || compareServicesByDisplayName(a, b)
    )
    .slice(0, 10);
  const hasDownloads = visibleServices.some((service) => service.category === 'download');
  const emptyHomelab = configured && visibleServices.length === 0;
  const filteredServices = visibleServices.filter(
    (service) =>
      !normalizedSearch ||
      service.displayName.toLowerCase().includes(normalizedSearch) ||
      service.category.toLowerCase().includes(normalizedSearch) ||
      service.status.toLowerCase().includes(normalizedSearch)
  );

  return (
    <div className={styles.dashboard}>
      <section className={styles.hero} aria-labelledby="stack-summary-title">
        <div className={styles.heroCopy}>
          <span className={styles.eyebrow}>{emptyHomelab ? 'Start with what you need' : 'Today in your homelab'}</span>
          <h2 id="stack-summary-title">{heroTitle(configured, visibleServices.length, liveTasks)}</h2>
          <p>{heroSummary(configured, activeTasks.length, visibleServices.length)}</p>
          <div className={styles.heroActions}>
            <Link className={styles.primaryLink} href="/stack/services#add-app">
              {emptyHomelab ? 'Add your first app' : 'Manage apps'}
            </Link>
            <Link className={styles.secondaryLink} href="/activity/queue">
              Follow activity
            </Link>
            <Link className={styles.secondaryLink} href="/performance" prefetch={false}>
              Performance
            </Link>
            {configured && metrics?.serviceCounts.dockerRunning === 0 && (
              <CommandButton name="StackStart" label="Start stack" disruptive />
            )}
          </div>
        </div>
        <div className={styles.heroPulse} aria-label="Container runtime status">
          <span
            className={
              metrics === undefined
                ? undefined
                : metrics?.serviceCounts.dockerRunning == null
                  ? styles.pulseWarn
                  : styles.pulseGood
            }
          />
          <div>
            <small>Container runtime</small>
            <strong>
              {metrics === undefined
                ? 'Checking…'
                : !metrics
                  ? 'Status unavailable'
                  : metrics.serviceCounts.dockerRunning === null
                    ? metrics.serviceCounts.dockerRunningError === 'timeout'
                      ? 'Count timed out'
                      : 'Status unavailable'
                    : String(metrics.serviceCounts.dockerRunning) + ' running'}
            </strong>
          </div>
          <Link href="/containers">View containers</Link>
        </div>
      </section>

      <section className={styles.quickLinks} aria-label="Quick destinations">
        <QuickLink href="/activity/queue" icon="activity" label="Active work" value={String(activeTasks.length)} />
        <QuickLink href="/containers" icon="containers" label="Containers" value="Explore" />
        {hasDownloads && <QuickLink href="/downloaders" icon="download" label="Downloads" value="Manage" />}
        <QuickLink href="/agent" icon="manage" label="Agents" value="Explore" />
      </section>

      <div className={styles.storageSection}>
        {metrics ? (
          <StorageOverview metrics={metrics} />
        ) : metrics === undefined ? (
          'Checking storage…'
        ) : (
          <Link href="/system/diskspace">Storage unavailable. Review storage</Link>
        )}
      </div>

      <div className={styles.contentGrid}>
        <Panel
          title="Needs Attention"
          description="Only items that may need a decision or follow-up"
          action={<Link href="/system/status">System details</Link>}
        >
          <AppHealthSummary
            summary={health.summary}
            loadFailed={health.loadFailed}
            hasOtherIssues={needsAttention.length > 0 || !metrics}
            emptyState={
              <div className={styles.allClear}>
                <span aria-hidden="true">✓</span>
                <div>
                  <strong>Nothing needs you right now</strong>
                  <small>No issues reported by available checks, setup review, or recent work.</small>
                </div>
              </div>
            }
          >
            <div className={styles.attentionList}>
              {!metrics && (
                <span>
                  {metrics === null ? 'Storage and runtime checks unavailable.' : 'Checking storage and runtime…'}
                </span>
              )}
              {needsAttention.map((item) => (
                <Link href={item.href} key={item.label} className={styles.attentionItem}>
                  <span
                    className={item.tone === 'bad' ? styles.attentionBad : styles.attentionWarn}
                    aria-hidden="true"
                  />
                  <div>
                    <strong>{item.label}</strong>
                    <small>{item.detail}</small>
                  </div>
                  <span className={styles.attentionAction}>{item.action} ›</span>
                </Link>
              ))}
            </div>
          </AppHealthSummary>
        </Panel>

        <Panel
          title="Active Work"
          description="Commands and automations currently moving through the stack"
          action={<Link href="/activity/queue">View activity</Link>}
        >
          {activeTasks.length === 0 ? (
            <div className={styles.quietState}>
              <strong>The queue is quiet</strong>
              <small>New chat and dashboard actions will appear here.</small>
            </div>
          ) : (
            <div className={styles.taskList}>
              {activeTasks.map((task) => (
                <TaskRow key={task.id} task={task} />
              ))}
            </div>
          )}
          {recentTasks.length > 0 && (
            <div className={styles.recentTrail}>
              <span>Recent trail</span>
              {recentTasks.map((task) => (
                <TaskRow compact key={task.id} task={task} />
              ))}
              <Link href="/activity/history">See the complete action history</Link>
            </div>
          )}
        </Panel>
      </div>

      <HealthCheckCoverage summary={health.summary} />

      <section className={styles.appsSection} aria-labelledby="your-apps-title">
        <div className={styles.sectionHeading}>
          <div>
            <span className={styles.eyebrow}>Your homelab</span>
            <h2 id="your-apps-title">
              {visibleServices.length === 0 ? 'No apps yet' : visibleServices.length === 1 ? 'Your app' : 'Your apps'}
            </h2>
          </div>
          {visibleServices.length > 0 && <Link href="/stack/services">Manage apps</Link>}
        </div>
        {visibleServices.length === 0 ? (
          <div className={styles.emptyApps}>
            <ServiceLogo name="stackarr" size={48} />
            <div>
              <strong>Add only the apps you want</strong>
              <p>Start with Immich, RomM, Plex, Jellyfin, or a single utility. Stackarr adapts around your choices.</p>
            </div>
            <Link className={styles.primaryLink} href="/stack/services#add-app">
              Add app
            </Link>
          </div>
        ) : (
          <div className={`${styles.appShelf} ${visibleServices.length === 1 ? styles.singleAppShelf : ''}`}>
            {featuredServices.map((service) => (
              <AppTile key={service.name} service={service} />
            ))}
          </div>
        )}
      </section>

      <details className={styles.details}>
        <summary>Show all configured apps</summary>
        <div className={styles.detailsBody}>
          <Panel
            title="All Configured Apps"
            description="Search the full catalog without crowding your everyday view"
            action={<SearchInput value={searchTerm} onChange={setSearchTerm} placeholder="Find an app" />}
          >
            <div className={styles.appDirectory}>
              {filteredServices.length === 0 && <p>No apps match your search.</p>}
              {filteredServices.map((service) => (
                <AppTile key={service.name} service={service} compact />
              ))}
            </div>
          </Panel>
        </div>
      </details>
    </div>
  );
}

function QuickLink({
  href,
  icon,
  label,
  value
}: {
  href: string;
  icon: 'activity' | 'containers' | 'download' | 'manage';
  label: string;
  value: string;
}) {
  const Icon = {
    activity: icons.activity,
    containers: icons.containers,
    download: icons.download,
    manage: icons.manage
  }[icon];
  return (
    <Link className={styles.quickLink} href={href}>
      <span>
        <Icon aria-hidden="true" size={18} />
      </span>
      <div>
        <small>{label}</small>
        <strong>{value}</strong>
      </div>
      <b aria-hidden="true">›</b>
    </Link>
  );
}

function AppTile({ service, compact = false }: { service: HomeApp; compact?: boolean }) {
  const href = service.browserUrl ?? service.localUrl;
  const content = (
    <>
      <ServiceLogo name={service.name} size={compact ? 30 : 38} />
      <div>
        <strong>{service.displayName}</strong>
        <small>{service.category}</small>
      </div>
      <Badge tone={service.status === 'configured' ? 'good' : 'warn'}>{service.status}</Badge>
    </>
  );
  return href ? (
    <a
      className={compact ? styles.appTileCompact : styles.appTile}
      href={href}
      rel="noreferrer"
      target="_blank"
      aria-label={`Open ${service.displayName}`}
    >
      {content}
    </a>
  ) : (
    <div className={compact ? styles.appTileCompact : styles.appTile}>{content}</div>
  );
}

function TaskRow({ task, compact = false }: { task: StackarrTask; compact?: boolean }) {
  return (
    <div className={compact ? styles.taskRowCompact : styles.taskRow}>
      <div>
        <strong>{task.commandLabel}</strong>
        <small>{formatTime(task.queuedAt)}</small>
      </div>
      <Badge
        tone={
          task.status === 'failed'
            ? 'bad'
            : task.status === 'blocked'
              ? 'warn'
              : task.status === 'completed'
                ? 'good'
                : 'purple'
        }
      >
        {task.status}
      </Badge>
      {!compact && <TaskProgressView task={task} />}
    </div>
  );
}

function buildAttentionItems(
  configured: boolean,
  missing: number,
  metrics: HomeMetrics | null | undefined,
  tasks: StackarrTask[],
  diskWarningThresholdPercent: number
) {
  const items: Array<{ label: string; detail: string; href: string; action: string; tone: 'warn' | 'bad' }> = [];

  const failed = tasks.filter(
    (task) => (task.status === 'failed' || task.status === 'blocked') && !task.reviewedAt
  ).length;
  const fullDisk = metrics?.disks.find((disk) => (disk.usedPercent ?? 0) >= diskWarningThresholdPercent);
  if (!configured)
    items.push({
      label: 'Finish Initial Setup',
      detail: 'Choose storage, apps, and sensible defaults.',
      href: '/setup',
      action: 'Finish setup',
      tone: 'warn'
    });
  if (missing > 0)
    items.push({
      label: `${missing} ${missing === 1 ? 'App Needs' : 'Apps Need'} Configuration`,
      detail: 'Review enabled apps and connection details.',
      href: '/stack/services',
      action: 'Configure',
      tone: 'warn'
    });
  if (failed > 0)
    items.push({
      label: `${failed} Recent ${failed === 1 ? 'Action Needs' : 'Actions Need'} Review`,
      detail: 'Open the failure details before deciding whether to retry.',
      href: '/activity/history?status=needs-review',
      action: 'Review failures',
      tone: 'bad'
    });
  if (fullDisk)
    items.push({
      label: `${fullDisk.label} Is ${fullDisk.usedPercent}% Full`,
      detail: 'Review storage before imports are interrupted.',
      href: '/system/diskspace',
      action: 'Review storage',
      tone: 'bad'
    });
  if (metrics?.serviceCounts.dockerRunning === null)
    items.push({
      label:
        metrics.serviceCounts.dockerRunningError === 'timeout'
          ? 'Container Count Timed Out'
          : metrics.serviceCounts.dockerRunningError === 'unauthorized'
            ? 'Container Runtime Access Denied'
            : 'Container Runtime Unavailable',
      detail:
        metrics.serviceCounts.dockerRunningError === 'timeout'
          ? 'The container count timed out. This does not mean Docker is offline.'
          : metrics.serviceCounts.dockerRunningError === 'unauthorized'
            ? 'Stackarr does not have permission to read the container runtime.'
            : 'Stackarr could not read the container runtime.',
      href: '/system/status',
      action: 'Diagnose',
      tone: 'warn'
    });
  return items.slice(0, 4);
}

function heroTitle(configured: boolean, appCount: number, tasks: StackarrTask[]) {
  if (!configured) return 'Let’s finish shaping your stack.';
  if (appCount === 0) return 'Your homelab is ready for its first app.';
  if (tasks.some((task) => (task.status === 'failed' || task.status === 'blocked') && !task.reviewedAt)) {
    return 'Your stack is running. A few things need a look.';
  }
  if (tasks.some((task) => task.status === 'running' || task.status === 'queued'))
    return 'Your stack is working in the background.';
  return 'Your homelab is ready when you are.';
}

function heroSummary(configured: boolean, active: number, appCount: number) {
  if (!configured) return 'Choose the apps, storage, and shared defaults for this homelab.';
  if (appCount === 0) return 'Your homelab is ready for its first app.';

  return `${appCount} enabled apps${active ? ` · ${active} active ${active === 1 ? 'task' : 'tasks'}` : ' · no active work'}.`;
}

function formatTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}
