import {
  omitHostManagedWarpConfig,
  readConfiguredStorageCache,
  readEnv,
  readJsonPreset,
  readSettings,
  redactEnv,
  warpConfigurationStatus
} from '@stackarr/core';
import { notFound, redirect } from 'next/navigation';
import { PageBody, Toolbar } from '../../../components/AppFrame';
import { CloudflareSyncPanel } from '../../../components/CloudflareSyncPanel';
import { PostgresBackupSettings } from '../../../components/PostgresBackupSettings';
import { SettingsEditor } from '../../../components/SettingsEditor';
import { StorageCapacity } from '../../../components/StorageCapacity';
import { StorageMove } from '../../../components/StorageMove';
import { SubNav } from '../../../components/SubNav';
import { Panel, Table } from '../../../components/ui';
import { WarpVpnStatus } from '../../../components/WarpVpnStatus';
import { requireDashboardAuth } from '../../../lib/serverAuth';

export const dynamic = 'force-dynamic';

const titles: Record<string, string> = {
  mediamanagement: 'Media Management',
  profiles: 'Profiles',
  connect: 'Connect',
  account: 'Account',
  general: 'General',
  ui: 'UI'
};

const navItems = Object.entries(titles).map(([slug, label]) => ({
  href: `/settings/${slug}`,
  label
}));

export default async function SettingsSectionPage({ params }: { params: Promise<{ section: string }> }) {
  const { section } = await params;
  await requireDashboardAuth(`/settings/${section}`);

  const env = readEnv();
  if (section === 'security') redirect('/stack/services');
  const appRedirect = appSettingsRedirect(section, env.PREFERRED_TORRENT_CLIENT);
  if (appRedirect) redirect(appRedirect);
  if (!Object.prototype.hasOwnProperty.call(titles, section)) notFound();
  const safeEnv = omitHostManagedWarpConfig(redactEnv(env));
  const settings = readSettings();
  const title = titles[section] ?? 'Settings';
  const storage = section === 'mediamanagement' ? await readConfiguredStorageCache(env) : null;

  return (
    <>
      <Toolbar title={title} />
      <PageBody>
        <SubNav items={navItems} />
        {section === 'mediamanagement' && (
          <Panel title="Root Folders and Media Servers">
            <SettingsEditor section={section} env={safeEnv} settings={settings} />
            <Table>
              <tbody>
                <tr>
                  <th>Media Root</th>
                  <td>{env.MEDIA_ROOT}</td>
                </tr>
                <tr>
                  <th>Music Root</th>
                  <td>{env.MUSIC_ROOT}</td>
                </tr>
                <tr>
                  <th>Downloads Root</th>
                  <td>{env.DOWNLOADS_ROOT}</td>
                </tr>
                <tr>
                  <th>Backup Root</th>
                  <td>{env.BACKUP_ROOT}</td>
                </tr>
                <tr>
                  <th>Backup Time</th>
                  <td>{env.BACKUP_TIME ?? '02:00'}</td>
                </tr>
                <tr>
                  <th>Backup Schedule</th>
                  <td>{env.BACKUP_SCHEDULE === 'weekly' ? `Weekly on ${env.BACKUP_WEEKDAY ?? 'Sun'}` : 'Daily'}</td>
                </tr>
                <tr>
                  <th>Backup Retention</th>
                  <td>{env.BACKUP_RETENTION_COUNT ?? '52'} latest archive(s)</td>
                </tr>
              </tbody>
            </Table>
          </Panel>
        )}
        {section === 'mediamanagement' && (
          <Panel
            title="Remote PostgreSQL archives"
            description="Optional database-only backup to a dedicated PostgreSQL target"
          >
            <PostgresBackupSettings />
          </Panel>
        )}
        {storage && (
          <Panel title="Storage">
            <div id="storage">
              <StorageCapacity initialDisks={storage} browserAuth={settings.host.authenticationMethod === 'forms'} />
            </div>
          </Panel>
        )}
        {section === 'mediamanagement' && (
          <Panel title="Configuration storage">
            <StorageMove />
          </Panel>
        )}
        {section === 'profiles' && (
          <Panel title="Profiles">
            <SettingsEditor section={section} env={safeEnv} settings={settings} />
          </Panel>
        )}
        {section === 'profiles' && (
          <Panel title="Underlying Presets">
            <pre>
              {JSON.stringify({ naming: readJsonPreset('naming'), requests: readJsonPreset('requests') }, null, 2)}
            </pre>
          </Panel>
        )}
        {section === 'connect' && (
          <Panel title="Cloudflare and Public Access">
            {(env.ENABLE_WARP === 'true' || env.WARP_MDM_FILE) && (
              <WarpVpnStatus status={warpConfigurationStatus(env)} />
            )}
            <CloudflareSyncPanel />
            <SettingsEditor
              key={[
                Boolean(env.CLOUDFLARE_API_TOKEN),
                env.CLOUDFLARE_ACCOUNT_ID,
                env.CLOUDFLARE_ZONE_ID,
                env.CLOUDFLARED_TUNNEL_NAME,
                env.CLOUDFLARED_TUNNEL_ID,
                env.CLOUDFLARE_TUNNEL_ROUTES,
                env.CLOUDFLARE_ACCESS_ENABLED,
                env.CLOUDFLARE_ACCESS_ALLOWED_EMAILS,
                env.CLOUDFLARE_ACCESS_SESSION_DURATION
              ].join(':')}
              section={section}
              env={safeEnv}
              settings={settings}
            />
            <p>
              Only explicit Stackarr integrations are shown here: API sync, config writes, webhook events, and public
              URL publishing.
            </p>
            <p>
              <strong>Events:</strong> Test, Health, StackStart, StackStop, Configure, Backup, Update,
              ServiceStateChange, SetupComplete.
            </p>
          </Panel>
        )}
        {['account', 'general', 'ui'].includes(section) && (
          <Panel title={title}>
            <SettingsEditor section={section} env={safeEnv} settings={settings} />
          </Panel>
        )}
      </PageBody>
    </>
  );
}

function appSettingsRedirect(section: string, preferredTorrentClient?: string) {
  if (section === 'services') return '/stack/services#add-app';
  if (section === 'downloadclients') {
    return `/stack/services?app=${preferredTorrentClient === 'qbittorrent' ? 'qbittorrent' : 'transmission'}`;
  }
  if (section === 'indexers') return '/stack/services?app=prowlarr';
  if (section === 'metadata') return '/stack/services?app=tinymediamanager';
  return null;
}
