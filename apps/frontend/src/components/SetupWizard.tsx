'use client';

import {
  accountUsernameDescription,
  accountUsernameMaximumLength,
  accountUsernamePattern,
  accountUsernameValidationError,
  portablePasswordMaximumLength,
  portablePasswordMinimumLength,
  portablePasswordValidationError,
  youtarrPasswordMaximumLength,
  youtarrUsernameMaximumLength
} from '@stackarr/core/passwordPolicy';
import { Description, Label, Switch } from '@stackarr/ui';
import { toast } from '@stackarr/ui/toast';
import { useMemo, useState } from 'react';
import { stackarrFetch, storeStackarrApiKeyFromBody } from './clientApi';
import { MediaLocationSummary } from './MediaLocationSummary';
import { MediaSubfolderInput, rebaseMediaSubfolder } from './MediaSubfolderInput';
import { PathInput } from './PathPicker';
import { PrivacyControls, type PrivacyProvider, privacyConfig } from './PrivacyControls';
import styles from './SetupWizard.module.css';
import { TaskProgressView, useLiveTasks } from './TaskProgress';

type SetupMode = 'fresh' | 'restore' | 'migrate';

const steps = [
  'Welcome',
  'Storage',
  'Choose Apps',
  'Playback',
  'Requests',
  'Privacy',
  'Account',
  'Review',
  'Run Setup'
];

const maintainerrCleanupPresetChoices = [
  {
    id: 'watched-movies',
    label: 'Watched Movies',
    description: 'Movies that have been played and can be reviewed for removal later.'
  },
  {
    id: 'abandoned-shows',
    label: 'Abandoned Shows',
    description: 'Series with stale viewing activity or no recent plays.'
  },
  {
    id: 'stale-requests',
    label: 'Stale Requests',
    description: 'Requested items that have sat unused after being added.'
  }
];

const rommMetadataProviderLinks = {
  igdb: 'https://docs.romm.app/4.9.2/getting-started/metadata-providers/#igdb',
  screenscraper: 'https://docs.romm.app/4.9.2/getting-started/metadata-providers/#screenscraper',
  steamGridDb: 'https://docs.romm.app/4.9.2/getting-started/metadata-providers/#steamgriddb',
  retroAchievements: 'https://docs.romm.app/4.9.2/getting-started/metadata-providers/#retroachievements',
  hasheous: 'https://docs.romm.app/4.9.2/getting-started/metadata-providers/#hasheous',
  playmatch: 'https://docs.romm.app/4.9.2/getting-started/metadata-providers/#playmatch'
};

type SetupState = {
  mediaRoot: string;
  mediaPathLayout?: string;
  appDataRoot?: string;
  tdarrCacheRoot?: string;
  musicRoot: string;
  downloadsRoot: string;
  torrentArchiveRoot: string;
  backupRoot: string;
  plexInstallMode: string;
  plexToken: string;
  jellyfinInstallMode: string;
  enableMovies: boolean;
  enableTvShows: boolean;
  enable4kServarr: boolean;
  enableBazarr: boolean;
  enableLidarr: boolean;
  enableBookOrbit: boolean;
  enableImmich: boolean;
  enableRomm: boolean;
  enableQuestarr: boolean;
  enableYoutarr: boolean;
  enableTinyMediaManager: boolean;
  enableRecyclarr: boolean;
  enableFlaresolverr: boolean;
  enableTidarr: boolean;
  enableFileFlows: boolean;
  enableTdarr: boolean;
  enableMaintainerr: boolean;
  enableCleanuparr: boolean;
  enableHomeAssistant: boolean;
  enableFrigate: boolean;
  enableAgregarr: boolean;
  enableTracearr: boolean;
  maintainerrCleanupPresets: string[];
  rommLibraryRoot: string;
  rommMetadataPreset: string;
  rommIgdbClientId: string;
  rommIgdbClientSecret: string;
  rommSteamGridDbApiKey: string;
  rommRetroAchievementsApiKey: string;
  rommScreenscraperUser: string;
  rommScreenscraperPassword: string;
  rommHasheousApiEnabled: boolean;
  rommPlaymatchApiEnabled: boolean;
  movieProfilePreset: string;
  movie4kProfilePreset: string;
  tvProfilePreset: string;
  tv4kProfilePreset: string;
  musicProfilePreset: string;
  enableRequestManagement: boolean;
  enableSeerr: boolean;
  configureSeerr: boolean;
  enablePulsarr: boolean;
  globalUsername: string;
  globalPassword: string;
  globalEmail: string;
  databaseMode: string;
  preferredTorrentClient: string;
  privacyProvider: PrivacyProvider;
  wireguardConfig: string;
  cloudflareAccountId: string;
  cloudflareApiToken: string;
  seerrBindIp: string;
  transmissionBindIp: string;
  qbittorrentBindIp: string;
  webPort: string;
  installBackup: boolean;
  installUpdates: boolean;
};

const defaults: SetupState = {
  mediaRoot: '/stackarr/media',
  musicRoot: '/stackarr/media/Music',
  downloadsRoot: '/stackarr/downloads',
  torrentArchiveRoot: '/stackarr/state/torrent-archive',
  backupRoot: '/stackarr/backups',
  plexInstallMode: 'docker',
  plexToken: '',
  jellyfinInstallMode: 'disabled',
  enableMovies: true,
  enableTvShows: true,
  enable4kServarr: false,
  enableBazarr: true,
  enableLidarr: true,
  enableBookOrbit: false,
  enableImmich: false,
  enableRomm: false,
  enableQuestarr: false,
  enableYoutarr: false,
  enableTinyMediaManager: true,
  enableRecyclarr: true,
  enableFlaresolverr: true,
  enableTidarr: true,
  enableFileFlows: false,
  enableTdarr: false,
  enableMaintainerr: false,
  enableCleanuparr: false,
  enableHomeAssistant: false,
  enableFrigate: false,
  enableAgregarr: false,
  enableTracearr: false,
  maintainerrCleanupPresets: [],
  rommLibraryRoot: '/stackarr/media/Games',
  rommMetadataPreset: 'chef',
  rommIgdbClientId: '',
  rommIgdbClientSecret: '',
  rommSteamGridDbApiKey: '',
  rommRetroAchievementsApiKey: '',
  rommScreenscraperUser: '',
  rommScreenscraperPassword: '',
  rommHasheousApiEnabled: true,
  rommPlaymatchApiEnabled: false,
  movieProfilePreset: 'lite',
  movie4kProfilePreset: 'lite',
  tvProfilePreset: 'lite',
  tv4kProfilePreset: 'lite',
  musicProfilePreset: 'lossless',
  enableRequestManagement: true,
  enableSeerr: false,
  configureSeerr: false,
  enablePulsarr: true,
  globalUsername: 'admin',
  globalPassword: '',
  globalEmail: '',
  databaseMode: 'app-default',
  preferredTorrentClient: 'transmission',
  privacyProvider: 'off',
  wireguardConfig: '',
  cloudflareAccountId: '',
  cloudflareApiToken: '',
  seerrBindIp: '127.0.0.1',
  transmissionBindIp: '127.0.0.1',
  qbittorrentBindIp: '127.0.0.1',
  webPort: '7777',
  installBackup: true,
  installUpdates: false
};

export function SetupWizard({ initialDefaults = {} }: { initialDefaults?: Partial<SetupState> }) {
  const resolvedDefaults = useMemo(() => ({ ...defaults, ...initialDefaults }), [initialDefaults]);
  const [setupMode, setSetupMode] = useState<SetupMode>('fresh');
  const [step, setStep] = useState(0);
  const [state, setState] = useState(resolvedDefaults);
  const [message, setMessage] = useState('');
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [restoreKeyFile, setRestoreKeyFile] = useState<File | null>(null);
  const [restorePostgres, setRestorePostgres] = useState(true);
  const [restoreYoutarr, setRestoreYoutarr] = useState(true);
  const [restoreNativePlex, setRestoreNativePlex] = useState(false);
  const [restorePlexPreferences, setRestorePlexPreferences] = useState(false);
  const [restoreNativeJellyfin, setRestoreNativeJellyfin] = useState(false);
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [restoreMessage, setRestoreMessage] = useState('');
  const [migrateSourceRoot, setMigrateSourceRoot] = useState('');
  const [migrateStopSourceContainers, setMigrateStopSourceContainers] = useState(true);
  const [migratePlan, setMigratePlan] = useState('');
  const [migrateMessage, setMigrateMessage] = useState('');
  const [setupTaskId, setSetupTaskId] = useState('');
  const [setupBusy, setSetupBusy] = useState(false);
  const current = steps[step];
  const plexEnabled = state.plexInstallMode !== 'disabled';
  const jellyfinEnabled = state.jellyfinInstallMode !== 'disabled';
  const mediaServerEnabled = plexEnabled || jellyfinEnabled;
  const videoAutomationEnabled = state.enableMovies || state.enableTvShows;
  const arrEnabled = videoAutomationEnabled || state.enableLidarr;
  const effectiveEnableSeerr =
    state.enableRequestManagement && mediaServerEnabled && videoAutomationEnabled && state.enableSeerr;
  const effectiveEnablePulsarr =
    state.enableRequestManagement && plexEnabled && videoAutomationEnabled && state.enablePulsarr;
  const effectiveEnableMaintainerr = mediaServerEnabled && state.enableMaintainerr;
  const effectiveEnableCleanuparr = arrEnabled && state.enableCleanuparr;
  const effectiveEnableAgregarr = plexEnabled && state.enableAgregarr;
  const effectiveEnableTracearr = mediaServerEnabled && state.enableTracearr;

  const passwordValidationMessage =
    validateRequiredPortablePassword(state.globalPassword) ||
    (state.enableYoutarr && state.globalPassword.length > youtarrPasswordMaximumLength
      ? `Global password must be at most ${youtarrPasswordMaximumLength} characters when Youtarr is enabled.`
      : '');
  const usernameValidationMessage =
    accountUsernameValidationError(state.globalUsername, 'Global username') ??
    (state.enableYoutarr && state.globalUsername.length > youtarrUsernameMaximumLength
      ? `Global username must be at most ${youtarrUsernameMaximumLength} characters when Youtarr is enabled.`
      : '');
  const liveTasks = useLiveTasks([], { limit: 10 });
  const setupTask = setupTaskId ? liveTasks.find((task) => task.id === setupTaskId) : undefined;

  const setupConfig = useMemo(() => {
    const rommLibraryRoot = state.rommLibraryRoot || `${state.mediaRoot}/Games`;
    const rommPreset = state.rommMetadataPreset;
    const rommUsesIgdb = rommPreset === 'chef' || rommPreset === 'twitch' || rommPreset === 'custom';
    const rommUsesSteamGridDb = rommPreset === 'chef' || rommPreset === 'custom';
    const rommUsesRetroAchievements = rommPreset === 'chef' || rommPreset === 'french' || rommPreset === 'custom';
    const rommUsesScreenscraper = rommPreset === 'french' || rommPreset === 'custom';
    const rommHasheousEnabled =
      rommPreset === 'quick' || rommPreset === 'chef' || (rommPreset === 'custom' && state.rommHasheousApiEnabled);
    const rommPlaymatchEnabled = rommPreset === 'twitch' || (rommPreset === 'custom' && state.rommPlaymatchApiEnabled);
    const config: Record<string, string> = {
      MEDIA_ROOT: state.mediaRoot,
      ...(state.mediaPathLayout ? { MEDIA_PATH_LAYOUT: state.mediaPathLayout } : {}),
      MUSIC_ROOT: state.musicRoot,
      DOWNLOADS_ROOT: state.downloadsRoot,
      TORRENT_ARCHIVE_ROOT: state.torrentArchiveRoot,
      BACKUP_ROOT: state.backupRoot,
      ENABLE_BACKUP: String(state.installBackup),
      BACKUP_TIME: '02:00',
      BACKUP_SCHEDULE: 'weekly',
      BACKUP_WEEKDAY: 'Sun',
      BACKUP_RETENTION_COUNT: '52',
      BACKUP_ENCRYPTION: 'keyfile',
      ENABLE_SCHEDULED_UPDATES: String(state.installUpdates),
      UPDATE_TIME: '04:30',
      UPDATE_WEEKDAY: 'Sun',
      PLEX_INSTALL_MODE: state.plexInstallMode,
      PLEX_TOKEN: state.plexToken,
      JELLYFIN_INSTALL_MODE: state.jellyfinInstallMode,
      ENABLE_MOVIES: String(state.enableMovies),
      ENABLE_TV_SHOWS: String(state.enableTvShows),
      ENABLE_4K_SERVARR: String(videoAutomationEnabled && state.enable4kServarr),
      ENABLE_BAZARR: String(videoAutomationEnabled && state.enableBazarr),
      ENABLE_LIDARR: String(state.enableLidarr),
      ENABLE_BOOKORBIT: String(state.enableBookOrbit),
      ENABLE_IMMICH: String(state.enableImmich),
      ENABLE_ROMM: String(state.enableRomm),
      ENABLE_QUESTARR: String(state.enableQuestarr),
      ENABLE_YOUTARR: String(state.enableYoutarr),
      ENABLE_TINYMEDIAMANAGER: String(videoAutomationEnabled && state.enableTinyMediaManager),
      ENABLE_RECYCLARR: String(videoAutomationEnabled && state.enableRecyclarr),
      ENABLE_FLARESOLVERR: String(arrEnabled && state.enableFlaresolverr),
      ENABLE_TIDARR: String(state.enableTidarr),
      ENABLE_FILEFLOWS: String(state.enableFileFlows),
      ENABLE_TDARR: String(state.enableTdarr),
      ENABLE_MAINTAINERR: String(effectiveEnableMaintainerr),
      ENABLE_CLEANUPARR: String(effectiveEnableCleanuparr),
      ENABLE_HOMEASSISTANT: String(state.enableHomeAssistant),
      ENABLE_FRIGATE: String(state.enableFrigate),
      ENABLE_MOSQUITTO: String(state.enableHomeAssistant || state.enableFrigate),
      ENABLE_AGREGARR: String(effectiveEnableAgregarr),
      ENABLE_TRACEARR: String(effectiveEnableTracearr),
      MAINTAINERR_BIND_IP: '127.0.0.1',
      MAINTAINERR_PORT: '6246',
      MAINTAINERR_URL: 'http://127.0.0.1:6246',
      MAINTAINERR_BASE_PATH: '',
      MAINTAINERR_GITHUB_TOKEN: '',
      MAINTAINERR_CLEANUP_PRESETS: state.maintainerrCleanupPresets.join(','),
      CLEANUPARR_BIND_IP: '127.0.0.1',
      CLEANUPARR_PORT: '11011',
      CLEANUPARR_URL: 'http://127.0.0.1:11011',
      CLEANUPARR_AUTO_CONFIGURE: 'true',
      CLEANUPARR_MALWARE_CRON: '0/5 * * * * ?',
      AGREGARR_BIND_IP: '127.0.0.1',
      AGREGARR_PORT: '7171',
      AGREGARR_URL: 'http://127.0.0.1:7171',
      AGREGARR_PLACEHOLDER_FOLDER: '_Trailers',
      AGREGARR_IMAGE: 'agregarr/agregarr:latest',
      TRACEARR_BIND_IP: '127.0.0.1',
      TRACEARR_PORT: '3000',
      TRACEARR_URL: 'http://127.0.0.1:3000',
      TRACEARR_AUTO_CONFIGURE: 'true',
      TRACEARR_ADMIN_USERNAME: state.globalUsername,
      TRACEARR_ADMIN_EMAIL: state.globalEmail,
      TRACEARR_ADMIN_PASSWORD: effectiveEnableTracearr ? state.globalPassword : '',
      TRACEARR_CLAIM_CODE: '',
      TRACEARR_PLEX_SERVER_URL: '',
      TRACEARR_JELLYFIN_SERVER_URL: '',
      TRACEARR_EMBY_SERVER_URL: '',
      TRACEARR_DB_PASSWORD: '',
      TRACEARR_JWT_SECRET: '',
      TRACEARR_COOKIE_SECRET: '',
      TRACEARR_LOG_LEVEL: 'info',
      TRACEARR_CORS_ORIGIN: '*',
      STACKARR_MOVIE_PROFILE_PRESET: state.movieProfilePreset,
      STACKARR_TV_PROFILE_PRESET: state.tvProfilePreset,
      STACKARR_MUSIC_PROFILE_PRESET: state.musicProfilePreset,
      STACKARR_MOVIE_DEFAULT_PROFILE: mediaProfileName(state.movieProfilePreset, 'hd'),
      STACKARR_TV_DEFAULT_PROFILE: mediaProfileName(state.tvProfilePreset, 'hd'),
      STACKARR_MUSIC_DEFAULT_PROFILE: musicProfileName(state.musicProfilePreset),
      ENABLE_SEERR: String(effectiveEnableSeerr),
      STACKARR_CONFIGURE_SEERR: String(effectiveEnableSeerr && state.configureSeerr),
      ENABLE_PULSARR: String(effectiveEnablePulsarr),
      USERNAME: state.globalUsername,
      PASSWORD: state.globalPassword,
      USER_EMAIL: state.globalEmail,
      STACKARR_DATABASE_MODE: state.databaseMode,
      PREFERRED_TORRENT_CLIENT: state.preferredTorrentClient,
      ...privacyConfig(
        state.privacyProvider,
        state.wireguardConfig,
        state.cloudflareAccountId,
        state.cloudflareApiToken
      ),
      SEERR_BIND_IP: state.seerrBindIp,
      TRANSMISSION_BIND_IP: state.transmissionBindIp,
      QBITTORRENT_BIND_IP: state.qbittorrentBindIp,
      STACKARR_WEB_ENABLED: 'true',
      STACKARR_BIND_IP: '127.0.0.1',
      STACKARR_WEB_PORT: state.webPort,
      BOOKORBIT_BIND_IP: '127.0.0.1',
      BOOKORBIT_WEB_PORT: '42873',
      BOOKORBIT_CONTAINER_PORT: '7582',
      BOOKORBIT_URL: 'http://127.0.0.1:42873',
      BOOKORBIT_APP_URL: 'http://127.0.0.1:42873',
      BOOKORBIT_CLIENT_URL: 'http://127.0.0.1:42873',
      BOOKS_ROOT: `${state.mediaRoot}/Books`,
      IMMICH_BIND_IP: '127.0.0.1',
      IMMICH_WEB_PORT: '2283',
      IMMICH_CONTAINER_PORT: '2283',
      IMMICH_URL: 'http://127.0.0.1:2283',
      IMMICH_UPLOAD_LOCATION: `${state.mediaRoot}/Pictures`,
      IMMICH_EXTERNAL_LIBRARY_LOCATION: '',
      IMMICH_VERSION: 'release',
      IMMICH_DB_USERNAME: 'immich',
      IMMICH_DB_DATABASE_NAME: 'immich',
      IMMICH_DB_VECTOR_EXTENSION: 'pgvector',
      IMMICH_DB_PASSWORD: '',
      GAMES_ROOT: rommLibraryRoot,
      ROMM_URL: 'http://127.0.0.1:7583',
      ROMM_BIND_IP: '127.0.0.1',
      ROMM_WEB_PORT: '7583',
      ROMM_CONTAINER_PORT: '8080',
      ROMM_LIBRARY_ROOT: rommLibraryRoot,
      ROMM_ASSETS_ROOT: '',
      ROMM_CONFIG_ROOT: '',
      ROMM_RESOURCES_ROOT: '',
      ROMM_REDIS_DATA_ROOT: '',
      ROMM_REDIS_HOST: 'redis',
      ROMM_REDIS_PORT: '6379',
      ROMM_ENABLE_RESCAN_ON_FILESYSTEM_CHANGE: 'false',
      ROMM_RESCAN_ON_FILESYSTEM_CHANGE_DELAY: '5',
      ROMM_DB_DATA_LOCATION: '',
      ROMM_DB_DRIVER: 'postgresql',
      ROMM_DB_HOST: 'database',
      ROMM_DB_PORT: '5432',
      ROMM_DB_NAME: 'romm',
      ROMM_DB_USER: 'romm',
      ROMM_DB_PASSWORD: '',
      ROMM_DB_ROOT_PASSWORD: '',
      ROMM_DB_QUERY_JSON: '',
      ROMM_AUTH_SECRET_KEY: '',
      ROMM_AUTO_CONFIGURE: 'false',
      ROMM_ADMIN_USERNAME: '',
      ROMM_ADMIN_EMAIL: '',
      ROMM_ADMIN_PASSWORD: '',
      ROMM_IGDB_CLIENT_ID: rommUsesIgdb ? state.rommIgdbClientId : '',
      ROMM_IGDB_CLIENT_SECRET: rommUsesIgdb ? state.rommIgdbClientSecret : '',
      ROMM_MOBYGAMES_API_KEY: '',
      ROMM_SCREENSCRAPER_USER: rommUsesScreenscraper ? state.rommScreenscraperUser : '',
      ROMM_SCREENSCRAPER_PASSWORD: rommUsesScreenscraper ? state.rommScreenscraperPassword : '',
      ROMM_RETROACHIEVEMENTS_API_KEY: rommUsesRetroAchievements ? state.rommRetroAchievementsApiKey : '',
      ROMM_REFRESH_RETROACHIEVEMENTS_CACHE_DAYS: '30',
      ROMM_STEAMGRIDDB_API_KEY: rommUsesSteamGridDb ? state.rommSteamGridDbApiKey : '',
      ROMM_HASHEOUS_API_ENABLED: String(rommHasheousEnabled),
      ROMM_PLAYMATCH_API_ENABLED: String(rommPlaymatchEnabled),
      ROMM_LAUNCHBOX_API_ENABLED: 'false',
      ROMM_FLASHPOINT_API_ENABLED: 'false',
      ROMM_HLTB_API_ENABLED: 'false',
      ROMM_TGDB_API_ENABLED: 'false',
      ROMM_ENABLE_SCHEDULED_UPDATE_LAUNCHBOX_METADATA: 'false',
      ROMM_SCHEDULED_UPDATE_LAUNCHBOX_METADATA_CRON: '0 4 * * *',
      QUESTARR_URL: 'http://127.0.0.1:7584',
      QUESTARR_APP_URL: 'http://127.0.0.1:7584',
      QUESTARR_ALLOWED_ORIGINS: 'http://127.0.0.1:7584,http://localhost:7584',
      QUESTARR_BIND_IP: '127.0.0.1',
      QUESTARR_WEB_PORT: '7584',
      QUESTARR_CONTAINER_PORT: '5000',
      QUESTARR_DATA_ROOT: '',
      QUESTARR_LIBRARY_ROOT: rommLibraryRoot,
      QUESTARR_SQLITE_DB_PATH: '/app/data/sqlite.db',
      QUESTARR_JWT_SECRET: '',
      QUESTARR_IGDB_CLIENT_ID: state.enableQuestarr ? state.rommIgdbClientId : '',
      QUESTARR_IGDB_CLIENT_SECRET: state.enableQuestarr ? state.rommIgdbClientSecret : '',
      QUESTARR_IMAGE: 'ghcr.io/doezer/questarr:latest',
      YOUTARR_URL: 'http://127.0.0.1:3087',
      YOUTARR_BIND_IP: '127.0.0.1',
      YOUTARR_WEB_PORT: '3087',
      YOUTARR_CONTAINER_PORT: '3011',
      YOUTARR_OUTPUT_ROOT: `${state.mediaRoot}/Videos/YouTube`,
      YOUTARR_CONFIG_ROOT: '',
      YOUTARR_JOBS_ROOT: '',
      YOUTARR_IMAGES_ROOT: '',
      YOUTARR_DB_HOST: 'youtarr-db',
      YOUTARR_DB_PORT: '3306',
      YOUTARR_DB_NAME: 'youtarr',
      YOUTARR_DB_USER: 'youtarr',
      YOUTARR_DB_PASSWORD: '',
      YOUTARR_DB_ROOT_PASSWORD: '',
      YOUTARR_LOGIN_ENABLED: 'true',
      YOUTARR_ADMIN_USERNAME: state.enableYoutarr ? state.globalUsername : '',
      YOUTARR_ADMIN_PASSWORD: state.enableYoutarr ? state.globalPassword : '',
      YOUTARR_TRUST_PROXY: 'false',
      YOUTARR_LOG_LEVEL: 'info',
      YOUTARR_PLEX_URL:
        state.plexInstallMode === 'docker'
          ? 'http://plex:32400'
          : state.plexInstallMode === 'disabled'
            ? ''
            : 'http://host.docker.internal:32400',
      YOUTARR_API_KEY: '',
      YOUTARR_IMAGE: 'dialmaster/youtarr:latest',
      YOUTARR_DB_IMAGE: 'mariadb:10.11',
      STACKARR_MOVIE_4K_PROFILE_PRESET: '',
      STACKARR_TV_4K_PROFILE_PRESET: '',
      STACKARR_MOVIE_4K_DEFAULT_PROFILE: '',
      STACKARR_TV_4K_DEFAULT_PROFILE: ''
    };

    if (state.enable4kServarr) {
      config.STACKARR_MOVIE_4K_PROFILE_PRESET = state.movie4kProfilePreset;
      config.STACKARR_TV_4K_PROFILE_PRESET = state.tv4kProfilePreset;
      config.STACKARR_MOVIE_4K_DEFAULT_PROFILE = mediaProfileName(state.movie4kProfilePreset, '4k');
      config.STACKARR_TV_4K_DEFAULT_PROFILE = mediaProfileName(state.tv4kProfilePreset, '4k');
    } else {
      config.RADARR4K_API_KEY = '';
      config.SONARR4K_API_KEY = '';
    }

    return config;
  }, [
    state,
    arrEnabled,
    effectiveEnableCleanuparr,
    effectiveEnableMaintainerr,
    effectiveEnablePulsarr,
    effectiveEnableSeerr,
    effectiveEnableTracearr,
    videoAutomationEnabled
  ]);

  const reviewItems = useMemo(
    () => [
      ['Media folder on host', state.mediaRoot],
      ...(state.mediaPathLayout === 'shared'
        ? ([
            ['Movie folder', 'Movies'],
            ['TV folder', 'TV Shows']
          ] as [string, string][])
        : []),
      ['Music library', state.musicRoot],
      ['Downloads', state.downloadsRoot],
      ['Backups', state.backupRoot],
      ['Plex', mediaServerModeLabel(state.plexInstallMode)],
      ['Jellyfin', mediaServerModeLabel(state.jellyfinInstallMode)],
      [
        'Libraries',
        [
          state.enableMovies && 'Movies',
          state.enableTvShows && 'TV Shows',
          state.enableLidarr && 'Music',
          state.enableBookOrbit && 'Books',
          state.enableImmich && 'Photos',
          state.enableRomm && 'Games'
        ]
          .filter(Boolean)
          .join(', ') || 'None'
      ],
      [
        'Requests',
        state.enableRequestManagement
          ? [effectiveEnableSeerr && 'Seerr', effectiveEnablePulsarr && 'Pulsarr'].filter(Boolean).join(', ') || 'None'
          : 'Disabled'
      ],
      ['Maintainerr', effectiveEnableMaintainerr ? 'Enabled without cleanup rules' : 'Disabled'],
      ['Cleanuparr', effectiveEnableCleanuparr ? 'Enabled with Stackarr media-malware blocklist' : 'Disabled'],
      ['Home Assistant', state.enableHomeAssistant ? 'Enabled' : 'Disabled'],
      ['Frigate', state.enableFrigate ? 'Enabled, detection off' : 'Disabled'],
      [
        'Agregarr',
        effectiveEnableAgregarr ? 'Enabled; Plex, Arr apps, and Coming Soon configured automatically' : 'Disabled'
      ],
      ['Tracearr', effectiveEnableTracearr ? 'Enabled' : 'Disabled'],
      ['Immich', state.enableImmich ? 'Enabled' : 'Disabled'],
      ['RomM', state.enableRomm ? 'Enabled privately' : 'Disabled'],
      ['RomM library', state.enableRomm ? state.rommLibraryRoot || `${state.mediaRoot}/Games` : 'Disabled'],
      ['RomM setup', state.enableRomm ? 'Manual in RomM' : 'Disabled'],
      ['RomM metadata', state.enableRomm ? rommMetadataLabel(state.rommMetadataPreset) : 'Disabled'],
      [
        'Questarr',
        state.enableQuestarr
          ? 'Enabled privately; shares IGDB and game paths; run the Questarr configure command after startup'
          : 'Disabled'
      ],
      [
        'Youtarr',
        state.enableYoutarr
          ? 'Enabled privately with Stackarr authentication and a dedicated MariaDB service'
          : 'Disabled'
      ],
      ['Cleanup presets', state.maintainerrCleanupPresets.length ? state.maintainerrCleanupPresets.join(', ') : 'None'],
      [
        'Movie profile',
        videoAutomationEnabled && state.enable4kServarr
          ? `${mediaProfileName(state.movieProfilePreset, 'hd')} / ${mediaProfileName(state.movie4kProfilePreset, '4k')}`
          : mediaProfileName(state.movieProfilePreset, 'hd')
      ],
      [
        'TV profile',
        videoAutomationEnabled && state.enable4kServarr
          ? `${mediaProfileName(state.tvProfilePreset, 'hd')} / ${mediaProfileName(state.tv4kProfilePreset, '4k')}`
          : mediaProfileName(state.tvProfilePreset, 'hd')
      ],
      ['Music profile', musicProfileName(state.musicProfilePreset)],
      ['Database mode', state.databaseMode === 'postgres' ? 'Shared Postgres' : 'App defaults'],
      ['Torrent client', state.preferredTorrentClient],
      [
        'Download and indexer privacy',
        state.privacyProvider === 'off'
          ? 'Off (home IP may be visible)'
          : `${state.privacyProvider === 'warp' ? 'Cloudflare WARP' : 'Gluetun WireGuard'} (verify after setup)`
      ],
      ['Startup', state.privacyProvider === 'off' ? 'Docker restart policy' : 'Run stackarr up after a restart'],
      ['Backup automation', state.installBackup ? 'Install weekly Sunday backups' : 'Disabled'],
      ['Updates', state.installUpdates ? 'Enable weekly update automation' : 'Manual updates'],
      ['Agent connection', 'Connect from your chat client after setup']
    ],
    [
      state,
      effectiveEnableMaintainerr,
      effectiveEnableAgregarr,
      effectiveEnablePulsarr,
      effectiveEnableSeerr,
      effectiveEnableTracearr,
      videoAutomationEnabled
    ]
  );

  function update<K extends keyof SetupState>(key: K, value: SetupState[K]) {
    setState((currentState) => {
      const next = { ...currentState, [key]: value };
      if (key === 'mediaRoot' && typeof value === 'string' && currentState.mediaPathLayout === 'shared') {
        next.downloadsRoot = rebaseMediaSubfolder(currentState.mediaRoot, value, currentState.downloadsRoot);
        next.musicRoot = rebaseMediaSubfolder(currentState.mediaRoot, value, currentState.musicRoot);
      }
      return next;
    });
  }

  function toggleMaintainerrCleanupPreset(preset: string, checked: boolean) {
    setState((currentState) => {
      const selected = new Set(currentState.maintainerrCleanupPresets);
      if (checked) {
        selected.add(preset);
      } else {
        selected.delete(preset);
      }
      return { ...currentState, maintainerrCleanupPresets: Array.from(selected) };
    });
  }

  async function saveSetup({
    loadingMessage = 'Saving setup choices...',
    successMessage = 'Setup choices saved.',
    onboardingComplete = true,
    installMode = 'fresh'
  }: {
    loadingMessage?: string;
    successMessage?: string;
    onboardingComplete?: boolean;
    installMode?: 'fresh' | 'restore' | 'migrate';
  } = {}) {
    if (usernameValidationMessage) {
      setMessage(usernameValidationMessage);
      toast.error(usernameValidationMessage);
      return false;
    }

    if (passwordValidationMessage) {
      setMessage(passwordValidationMessage);
      toast.error(passwordValidationMessage);
      return false;
    }

    setMessage(loadingMessage);
    const toastId = toast.loading(loadingMessage);
    const response = await stackarrFetch('/api/v1/config/stackarr', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        config: setupConfig,
        settings: { setup: { onboardingComplete, installMode } }
      })
    });
    const body = await response.json().catch(() => ({}));

    if (!response.ok) {
      const errorMessage =
        typeof body.error === 'string'
          ? body.error
          : typeof body.message === 'string'
            ? body.message
            : 'Setup save failed.';
      setMessage(errorMessage);
      toast.error(errorMessage, { id: toastId });
      return false;
    }

    storeStackarrApiKeyFromBody(body);
    setState((previous) => ({ ...previous, cloudflareApiToken: '', wireguardConfig: '' }));
    setMessage(successMessage);
    toast.success(successMessage, { id: toastId });
    return true;
  }

  async function startSetup() {
    setSetupBusy(true);
    setSetupTaskId('');

    const saved = await saveSetup({
      loadingMessage: 'Saving setup choices...',
      successMessage: 'Setup choices saved. Starting Stackarr setup...'
    });

    if (!saved) {
      setSetupBusy(false);
      return;
    }

    setMessage('Queueing initial setup...');
    const toastId = toast.loading('Queueing initial setup...');
    const response = await stackarrFetch('/api/v1/onboarding/fresh', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        confirmed: true,
        configureSeerr: effectiveEnableSeerr && state.configureSeerr,
        installBackup: state.installBackup,
        installUpdates: state.installUpdates
      })
    });
    const body = await response.json().catch(() => ({}));

    if (!response.ok) {
      const errorMessage = typeof body.message === 'string' ? body.message : 'Initial setup could not be queued.';
      setMessage(errorMessage);
      toast.error(errorMessage, { id: toastId });
      setSetupBusy(false);
      return;
    }

    const nextTaskId = typeof body.id === 'string' ? body.id : '';
    const nextMessage =
      'Initial setup queued. Stackarr will download images, start containers, and configure services.';
    setSetupTaskId(nextTaskId);
    setMessage(nextMessage);
    toast.success(nextMessage, { id: toastId });
    setSetupBusy(false);
  }

  async function restoreBackup() {
    if (!restoreFile) {
      setRestoreMessage('Choose a Stackarr backup archive first.');
      toast.error('Choose a Stackarr backup archive first.');
      return;
    }

    if (!confirmRestore) {
      setRestoreMessage('Confirm that the restore may replace Stackarr config and state.');
      toast.error('Confirm that the restore may replace Stackarr config and state.');
      return;
    }

    if (/\.(tar\.gz|tgz)\.enc$/i.test(restoreFile.name) && !restoreKeyFile) {
      setRestoreMessage('Choose the separately stored backup key file for this encrypted archive.');
      toast.error('Choose the backup key file for this encrypted archive.');
      return;
    }

    setRestoreMessage('Queueing restore...');
    const saved = await saveSetup({
      loadingMessage: 'Saving restore setup choices...',
      successMessage: 'Restore setup choices saved. Queueing restore...',
      onboardingComplete: false,
      installMode: 'restore'
    });

    if (!saved) {
      setRestoreMessage('Restore setup choices could not be saved.');
      return;
    }

    const toastId = toast.loading('Queueing restore...');
    const form = new FormData();
    form.set('archive', restoreFile);
    if (restoreKeyFile) form.set('backupKey', restoreKeyFile);
    form.set('restorePostgres', String(restorePostgres));
    form.set('restoreYoutarr', String(restoreYoutarr));
    form.set('restoreNativePlex', String(restoreNativePlex));
    form.set('restorePlexPreferences', String(restorePlexPreferences));
    form.set('restoreNativeJellyfin', String(restoreNativeJellyfin));
    form.set('confirmRestore', String(confirmRestore));
    form.set('forceConfig', 'true');

    const response = await stackarrFetch('/api/v1/onboarding/restore', {
      method: 'POST',
      body: form
    });
    const body = await response.json().catch(() => ({}));

    if (!response.ok) {
      const errorMessage = typeof body.message === 'string' ? body.message : 'Restore could not be queued.';
      setRestoreMessage(errorMessage);
      toast.error(errorMessage, { id: toastId });
      return;
    }

    const nextMessage = `Restore queued as task ${body.id}.`;
    setRestoreMessage(nextMessage);
    toast.success(nextMessage, { id: toastId });
  }

  async function previewMigration() {
    setMigrateMessage('Scanning for supported services...');
    const saved = await saveSetup({
      loadingMessage: 'Saving migration setup choices...',
      successMessage: 'Migration setup choices saved. Scanning for supported services...',
      onboardingComplete: false,
      installMode: 'migrate'
    });

    if (!saved) {
      setMigrateMessage('Migration setup choices could not be saved.');
      return;
    }

    const toastId = toast.loading('Scanning for supported services...');
    const response = await stackarrFetch('/api/v1/onboarding/migrate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        dryRun: true,
        sourceRoot: migrateSourceRoot || undefined,
        stopSourceContainers: migrateStopSourceContainers
      })
    });
    const body = await response.json().catch(() => ({}));

    if (!response.ok) {
      const errorMessage = typeof body.message === 'string' ? body.message : 'Migration scan failed.';
      setMigrateMessage(errorMessage);
      toast.error(errorMessage, { id: toastId });
      return;
    }

    setMigratePlan(String(body.stdout ?? ''));
    setMigrateMessage('Migration plan ready.');
    toast.success('Migration plan ready.', { id: toastId });
  }

  async function runMigration() {
    setMigrateMessage('Queueing migration...');
    const saved = await saveSetup({
      loadingMessage: 'Saving migration setup choices...',
      successMessage: 'Migration setup choices saved. Queueing migration...',
      onboardingComplete: false,
      installMode: 'migrate'
    });

    if (!saved) {
      setMigrateMessage('Migration setup choices could not be saved.');
      return;
    }

    const toastId = toast.loading('Queueing migration...');
    const response = await stackarrFetch('/api/v1/onboarding/migrate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        dryRun: false,
        confirmed: true,
        sourceRoot: migrateSourceRoot || undefined,
        stopSourceContainers: migrateStopSourceContainers
      })
    });
    const body = await response.json().catch(() => ({}));

    if (!response.ok) {
      const errorMessage = typeof body.message === 'string' ? body.message : 'Migration could not be queued.';
      setMigrateMessage(errorMessage);
      toast.error(errorMessage, { id: toastId });
      return;
    }

    const nextMessage = `Migration queued as task ${body.id}.`;
    setMigrateMessage(nextMessage);
    toast.success(nextMessage, { id: toastId });
  }

  return (
    <div className={styles.wizard}>
      <ol className={styles.steps}>
        {steps.map((item, index) => (
          <li key={item} className={index === step ? styles.active : index < step ? styles.done : ''}>
            {item}
          </li>
        ))}
      </ol>

      <section className={styles.panel}>
        <h2>{current}</h2>
        {current === 'Welcome' && (
          <div className={styles.modeStack}>
            <div className={styles.modeChoices}>
              <ModeChoice
                checked={setupMode === 'fresh'}
                label="Set Up From Scratch"
                description="Choose paths, services, accounts, automation, and presets for a new Stackarr stack."
                onChange={() => setSetupMode('fresh')}
              />
              <ModeChoice
                checked={setupMode === 'restore'}
                label="Restore From Backup"
                description="Upload a Stackarr backup archive and rebuild the previous config, state, and databases."
                onChange={() => setSetupMode('restore')}
              />
              <ModeChoice
                checked={setupMode === 'migrate'}
                label="Migrate Current Stack"
                description="Find supported existing services and copy their config/database state into Stackarr."
                onChange={() => setSetupMode('migrate')}
              />
            </div>

            {setupMode === 'restore' && (
              <div className={styles.restorePanel}>
                <label>
                  Backup Archive
                  <input
                    accept=".tar.gz.enc,.tgz.enc,.tar.gz,.tgz,.zip,application/gzip,application/zip"
                    type="file"
                    onChange={(event) => {
                      setRestoreFile(event.target.files?.[0] ?? null);
                      setRestoreKeyFile(null);
                    }}
                  />
                </label>
                {restoreFile && /\.(tar\.gz|tgz)\.enc$/i.test(restoreFile.name) && (
                  <label>
                    Backup Recovery Key
                    <input type="file" onChange={(event) => setRestoreKeyFile(event.target.files?.[0] ?? null)} />
                  </label>
                )}
                <div className={styles.checks}>
                  <ToggleChoice
                    checked={restorePostgres}
                    label="Restore shared database data"
                    onChange={setRestorePostgres}
                  />
                  <ToggleChoice
                    checked={restoreYoutarr}
                    label="Restore the Youtarr database when present"
                    onChange={setRestoreYoutarr}
                  />
                  <ToggleChoice
                    checked={restoreNativePlex}
                    label="Restore the existing Plex configuration"
                    onChange={setRestoreNativePlex}
                  />
                  <ToggleChoice
                    checked={restorePlexPreferences}
                    label="Restore Plex host preferences when compatible"
                    onChange={setRestorePlexPreferences}
                  />
                  <ToggleChoice
                    checked={restoreNativeJellyfin}
                    label="Restore the existing native Jellyfin configuration"
                    onChange={setRestoreNativeJellyfin}
                  />
                  <label>
                    <input
                      type="checkbox"
                      checked={confirmRestore}
                      onChange={(event) => setConfirmRestore(event.target.checked)}
                    />{' '}
                    I understand this restore may replace Stackarr config and state
                  </label>
                </div>
                <button className={styles.primary} onClick={restoreBackup} type="button">
                  Restore Backup
                </button>
                {restoreMessage && <p className={styles.message}>{restoreMessage}</p>}
              </div>
            )}

            {setupMode === 'migrate' && (
              <div className={styles.restorePanel}>
                <label>
                  Optional Source Root
                  <PathInput value={migrateSourceRoot} onChange={setMigrateSourceRoot} />
                </label>
                <div className={styles.checks}>
                  <ToggleChoice
                    checked={migrateStopSourceContainers}
                    description="Prevents apps from changing data while Stackarr copies it."
                    label="Pause source apps while copying"
                    onChange={setMigrateStopSourceContainers}
                  />
                </div>
                <div className={styles.actionRow}>
                  <button onClick={previewMigration} type="button">
                    Preview Migration
                  </button>
                  <button className={styles.primary} onClick={runMigration} type="button">
                    Start Migration
                  </button>
                </div>
                {migratePlan && <pre className={styles.planOutput}>{migratePlan}</pre>}
                {migrateMessage && <p className={styles.message}>{migrateMessage}</p>}
              </div>
            )}
          </div>
        )}
        {current === 'Storage' && (
          <div className={styles.form}>
            <p>
              Choose the Media folder on your host.{' '}
              {state.mediaPathLayout === 'shared'
                ? 'Movies and TV Shows live inside it.'
                : 'Existing installations keep their current library layout.'}
            </p>
            <label>
              Media folder on host
              <PathInput value={state.mediaRoot} onChange={(value) => update('mediaRoot', value)} />
            </label>
            {state.mediaPathLayout === 'shared' ? (
              <>
                <MediaSubfolderInput
                  label="Music"
                  root={state.mediaRoot}
                  value={state.musicRoot}
                  defaultFolder="Music"
                  onChange={(value) => update('musicRoot', value)}
                />
                <MediaSubfolderInput
                  label="Downloads"
                  root={state.mediaRoot}
                  value={state.downloadsRoot}
                  defaultFolder="Downloads"
                  onChange={(value) => update('downloadsRoot', value)}
                />
              </>
            ) : (
              <>
                <label>
                  Music folder on host
                  <PathInput value={state.musicRoot} onChange={(value) => update('musicRoot', value)} />
                </label>
                <label>
                  Downloads folder on host
                  <PathInput value={state.downloadsRoot} onChange={(value) => update('downloadsRoot', value)} />
                </label>
              </>
            )}
            <MediaLocationSummary
              media={state.mediaRoot}
              downloads={state.downloadsRoot}
              scratch={state.tdarrCacheRoot || `${state.downloadsRoot}/transcodes`}
              appData={state.appDataRoot}
              shared={state.mediaPathLayout === 'shared'}
            />
            <label>
              Torrent Archive Root
              <PathInput value={state.torrentArchiveRoot} onChange={(value) => update('torrentArchiveRoot', value)} />
            </label>
            <label>
              Backup Root
              <PathInput value={state.backupRoot} onChange={(value) => update('backupRoot', value)} />
            </label>
          </div>
        )}
        {current === 'Playback' && (
          <div className={styles.form}>
            <p>Skip this if your homelab only needs apps such as Immich or RomM.</p>
            <label>
              Plex
              <select value={state.plexInstallMode} onChange={(event) => update('plexInstallMode', event.target.value)}>
                <option value="docker">Managed container</option>
                <option value="native">Existing server</option>
                <option value="disabled">Disabled</option>
              </select>
            </label>
            <label>
              Plex Token
              <input
                autoComplete="off"
                type="password"
                value={state.plexToken}
                onChange={(event) => update('plexToken', event.target.value)}
                placeholder="Add through trusted settings when needed"
              />
            </label>
            <label>
              Jellyfin
              <select
                value={state.jellyfinInstallMode}
                onChange={(event) => update('jellyfinInstallMode', event.target.value)}
              >
                <option value="disabled">Disabled</option>
                <option value="docker">Managed container</option>
                <option value="native">Existing server</option>
              </select>
            </label>
          </div>
        )}
        {current === 'Requests' && (
          <div className={styles.requestManagement}>
            {!videoAutomationEnabled ? (
              <p className={styles.dependencyNotice}>
                Request apps become available after you choose Radarr or Sonarr. You can skip this now and add them
                later from Apps.
              </p>
            ) : !mediaServerEnabled ? (
              <p className={styles.dependencyNotice}>
                Request apps need a Plex or Jellyfin server. You can continue without one and add it later from Apps.
              </p>
            ) : (
              <ToggleChoice
                checked={state.enableRequestManagement}
                description="Let people request movies and shows without opening Radarr or Sonarr."
                label="Add a request app"
                onChange={(value) => update('enableRequestManagement', value)}
              />
            )}
            {state.enableRequestManagement && videoAutomationEnabled && mediaServerEnabled && (
              <div className={styles.serviceChoices}>
                <ServiceChoice
                  checked={state.enableSeerr}
                  label="Seerr"
                  description="A request portal for Plex or Jellyfin that sends approved movies and shows to your library apps."
                  onChange={(value) => update('enableSeerr', value)}
                />
                {state.enableSeerr && (
                  <ServiceChoice
                    checked={state.configureSeerr}
                    label="Connect Seerr automatically"
                    description="Add the Radarr and Sonarr connections for you during setup."
                    onChange={(value) => update('configureSeerr', value)}
                  />
                )}
                {plexEnabled && (
                  <ServiceChoice
                    checked={state.enablePulsarr}
                    label="Pulsarr"
                    description="Turn items saved to a Plex watchlist into Radarr or Sonarr additions."
                    onChange={(value) => update('enablePulsarr', value)}
                  />
                )}
              </div>
            )}
          </div>
        )}
        {current === 'Choose Apps' && (
          <div className={styles.serviceChoices}>
            <ServiceChoice
              checked={state.enableMovies}
              label="Movies (Radarr)"
              description="Movie automation. Stackarr will configure Radarr and sync matching indexers through Prowlarr."
              onChange={(value) => update('enableMovies', value)}
            />
            <ServiceChoice
              checked={state.enableTvShows}
              label="TV Shows (Sonarr)"
              description="TV automation. Stackarr will configure Sonarr and sync matching indexers through Prowlarr."
              onChange={(value) => update('enableTvShows', value)}
            />
            <ServiceChoice
              checked={state.enableLidarr}
              label="Music (Lidarr)"
              description="Music automation with lossless-preferred and lossy 256+ profiles."
              onChange={(value) => update('enableLidarr', value)}
            />
            <ServiceChoice
              checked={state.enableBookOrbit}
              label="Books (BookOrbit)"
              description="Book automation and library management (Kobo sync, etc). Optional service."
              onChange={(value) => update('enableBookOrbit', value)}
            />
            <ServiceChoice
              checked={state.enableImmich}
              label="Photos (Immich)"
              description="Optional photo-library backup, browsing, and iOS sync powered by Immich."
              onChange={(value) => update('enableImmich', value)}
            />
            <ServiceChoice
              checked={state.enableRomm}
              label="Games (RomM)"
              description="Optional private ROM manager and browser-play game library. Stackarr keeps it local unless you explicitly expose it later."
              onChange={(value) => update('enableRomm', value)}
            />
            <ServiceChoice
              checked={state.enableQuestarr}
              label="Game downloads (Questarr)"
              description="Optional game discovery and downloads. Shares RomM’s IGDB credentials and paths but does not take over its library inventory. Questarr currently stores its own state in SQLite."
              onChange={(value) => update('enableQuestarr', value)}
            />
            <ServiceChoice
              checked={state.enableYoutarr}
              label="YouTube library (Youtarr)"
              description="Optional private YouTube channel tracking and downloads. Uses the shared Stackarr login, a dedicated MariaDB service, and optional Plex refreshes."
              onChange={(value) => update('enableYoutarr', value)}
            />
            {state.enableRomm && (
              <div className={styles.form}>
                <label>
                  RomM Library Root
                  <PathInput value={state.rommLibraryRoot} onChange={(value) => update('rommLibraryRoot', value)} />
                </label>
                <label>
                  Metadata Providers
                  <select
                    value={state.rommMetadataPreset}
                    onChange={(event) => update('rommMetadataPreset', event.target.value)}
                  >
                    <option value="chef">Chef's Choice</option>
                    <option value="french">French Connection</option>
                    <option value="twitch">Twitch Fanboy</option>
                    <option value="quick">Quick Starter</option>
                    <option value="custom">Custom</option>
                  </select>
                </label>
                <p>
                  <a href={rommMetadataProviderLinks.hasheous} rel="noreferrer" target="_blank">
                    Hasheous
                  </a>
                  {' · '}
                  <a href={rommMetadataProviderLinks.igdb} rel="noreferrer" target="_blank">
                    IGDB
                  </a>
                  {' · '}
                  <a href={rommMetadataProviderLinks.steamGridDb} rel="noreferrer" target="_blank">
                    SteamGridDB
                  </a>
                  {' · '}
                  <a href={rommMetadataProviderLinks.retroAchievements} rel="noreferrer" target="_blank">
                    RetroAchievements
                  </a>
                  {' · '}
                  <a href={rommMetadataProviderLinks.screenscraper} rel="noreferrer" target="_blank">
                    ScreenScraper
                  </a>
                  {' · '}
                  <a href={rommMetadataProviderLinks.playmatch} rel="noreferrer" target="_blank">
                    Playmatch
                  </a>
                </p>
                {(state.enableQuestarr ||
                  state.rommMetadataPreset === 'chef' ||
                  state.rommMetadataPreset === 'twitch' ||
                  state.rommMetadataPreset === 'custom') && (
                  <>
                    <label>
                      IGDB Client ID
                      <input
                        autoComplete="off"
                        value={state.rommIgdbClientId}
                        onChange={(event) => update('rommIgdbClientId', event.target.value)}
                      />
                    </label>
                    <label>
                      IGDB Client Secret
                      <input
                        autoComplete="off"
                        type="password"
                        value={state.rommIgdbClientSecret}
                        onChange={(event) => update('rommIgdbClientSecret', event.target.value)}
                      />
                    </label>
                  </>
                )}
                {(state.rommMetadataPreset === 'chef' || state.rommMetadataPreset === 'custom') && (
                  <label>
                    SteamGridDB API Key
                    <input
                      autoComplete="off"
                      type="password"
                      value={state.rommSteamGridDbApiKey}
                      onChange={(event) => update('rommSteamGridDbApiKey', event.target.value)}
                    />
                  </label>
                )}
                {(state.rommMetadataPreset === 'chef' ||
                  state.rommMetadataPreset === 'french' ||
                  state.rommMetadataPreset === 'custom') && (
                  <label>
                    RetroAchievements API Key
                    <input
                      autoComplete="off"
                      type="password"
                      value={state.rommRetroAchievementsApiKey}
                      onChange={(event) => update('rommRetroAchievementsApiKey', event.target.value)}
                    />
                  </label>
                )}
                {(state.rommMetadataPreset === 'french' || state.rommMetadataPreset === 'custom') && (
                  <>
                    <label>
                      ScreenScraper Username
                      <input
                        autoComplete="off"
                        value={state.rommScreenscraperUser}
                        onChange={(event) => update('rommScreenscraperUser', event.target.value)}
                      />
                    </label>
                    <label>
                      ScreenScraper Password
                      <input
                        autoComplete="off"
                        type="password"
                        value={state.rommScreenscraperPassword}
                        onChange={(event) => update('rommScreenscraperPassword', event.target.value)}
                      />
                    </label>
                  </>
                )}
                {state.rommMetadataPreset === 'custom' && (
                  <div className={styles.checks}>
                    <ToggleChoice
                      checked={state.rommHasheousApiEnabled}
                      label="Use Hasheous"
                      onChange={(value) => update('rommHasheousApiEnabled', value)}
                    />
                    <ToggleChoice
                      checked={state.rommPlaymatchApiEnabled}
                      label="Use Playmatch"
                      onChange={(value) => update('rommPlaymatchApiEnabled', value)}
                    />
                  </div>
                )}
              </div>
            )}
            {state.enableQuestarr && !state.enableRomm && (
              <div className={styles.form}>
                <label>
                  Optional Game Destination
                  <PathInput value={state.rommLibraryRoot} onChange={(value) => update('rommLibraryRoot', value)} />
                </label>
                <label>
                  IGDB Client ID
                  <input
                    autoComplete="off"
                    value={state.rommIgdbClientId}
                    onChange={(event) => update('rommIgdbClientId', event.target.value)}
                  />
                </label>
                <label>
                  IGDB Client Secret
                  <input
                    autoComplete="off"
                    type="password"
                    value={state.rommIgdbClientSecret}
                    onChange={(event) => update('rommIgdbClientSecret', event.target.value)}
                  />
                </label>
              </div>
            )}
            <ServiceChoice
              checked={videoAutomationEnabled && state.enable4kServarr}
              disabled={!videoAutomationEnabled}
              label="Separate Radarr/Sonarr 4K"
              description="Dedicated 4K movie and TV apps keep UHD requests, profiles, and upgrades isolated from HD libraries."
              onChange={(value) => update('enable4kServarr', value)}
            />
            <ServiceChoice
              checked={videoAutomationEnabled && state.enableBazarr}
              disabled={!videoAutomationEnabled}
              label="Bazarr Subtitles"
              description="Subtitle management for imported movie and TV libraries."
              onChange={(value) => update('enableBazarr', value)}
            />
            <ServiceChoice
              checked={videoAutomationEnabled && state.enableTinyMediaManager}
              disabled={!videoAutomationEnabled}
              label="TinyMediaManager"
              description="Metadata and renaming companion for local movie and TV folders."
              onChange={(value) => update('enableTinyMediaManager', value)}
            />
            <ServiceChoice
              checked={videoAutomationEnabled && state.enableRecyclarr}
              disabled={!videoAutomationEnabled}
              label="Recyclarr Profiles"
              description="Keeps Arr quality profiles aligned with Stackarr's opinionated defaults."
              onChange={(value) => update('enableRecyclarr', value)}
            />
            <ServiceChoice
              checked={arrEnabled && state.enableFlaresolverr}
              disabled={!arrEnabled}
              label="FlareSolverr"
              description="Indexer helper for sites that require browser-style challenge handling."
              onChange={(value) => update('enableFlaresolverr', value)}
            />
            <ServiceChoice
              checked={state.enableTidarr}
              label="Tidarr"
              description="Tidal helper for music workflows that need it."
              onChange={(value) => update('enableTidarr', value)}
            />
            <ServiceChoice
              checked={state.enableFileFlows}
              label="FileFlows Media Processing"
              description="Create your own flows for movies and TV. Do not process the same library with both FileFlows and Tdarr."
              onChange={(value) => update('enableFileFlows', value)}
            />
            <ServiceChoice
              checked={state.enableTdarr}
              label="Tdarr Transcoding"
              description="Media health checks and transcoding. Includes an internal worker that starts paused."
              onChange={(value) => update('enableTdarr', value)}
            />
            <ServiceChoice
              checked={effectiveEnableMaintainerr}
              disabled={!mediaServerEnabled}
              label="Maintainerr Cleanup"
              description="Plex/Jellyfin cleanup planner. Stackarr connects media server, Arr services, and supported download cleanup."
              onChange={(value) => update('enableMaintainerr', value)}
            />
            <ServiceChoice
              checked={effectiveEnableCleanuparr}
              disabled={!arrEnabled}
              label="Cleanuparr Download Security"
              description="Runs loopback-only, connects the active torrent client and Arr apps, then removes downloads containing media-unsafe executables, scripts, shortcuts, or disk images."
              onChange={(value) => update('enableCleanuparr', value)}
            />
            <ServiceChoice
              checked={effectiveEnableAgregarr}
              disabled={!plexEnabled}
              label="Agregarr Collections"
              description="Private Plex collection curation. Stackarr connects Plex and the Arr apps, then creates Coming Soon as the default release-date-sorted source while preserving handmade collections."
              onChange={(value) => update('enableAgregarr', value)}
            />
            <ServiceChoice
              checked={effectiveEnableTracearr}
              disabled={!mediaServerEnabled}
              label="Tracearr Monitoring"
              description="Real-time Plex, Jellyfin, and Emby monitoring. Stackarr starts it and wires the selected server when credentials are available."
              onChange={(value) => update('enableTracearr', value)}
            />
            <ServiceChoice
              checked={state.enableHomeAssistant}
              label="Home Assistant"
              description="Private home automation dashboard with an internal MQTT broker."
              onChange={(value) => update('enableHomeAssistant', value)}
            />
            <ServiceChoice
              checked={state.enableFrigate}
              label="Frigate"
              description="Private camera recording. Starts without cameras and with object detection disabled."
              onChange={(value) => update('enableFrigate', value)}
            />
            {state.enableMaintainerr && (
              <div className={styles.cleanupPresetChoices}>
                {maintainerrCleanupPresetChoices.map((preset) => (
                  <ServiceChoice
                    key={preset.id}
                    checked={state.maintainerrCleanupPresets.includes(preset.id)}
                    label={preset.label}
                    description={preset.description}
                    onChange={(value) => toggleMaintainerrCleanupPreset(preset.id, value)}
                  />
                ))}
              </div>
            )}
          </div>
        )}
        {current === 'Privacy' && (
          <PrivacyControls
            provider={state.privacyProvider}
            onProviderChange={(value) => update('privacyProvider', value)}
            wireguard={state.wireguardConfig}
            onWireguardChange={(value) => update('wireguardConfig', value)}
            accountId={state.cloudflareAccountId}
            onAccountIdChange={(value) => update('cloudflareAccountId', value)}
            token={state.cloudflareApiToken}
            onTokenChange={(value) => update('cloudflareApiToken', value)}
            showStatus
          />
        )}
        {current === 'Account' && (
          <div className={styles.form}>
            <p>
              Stackarr uses these shared credentials for first-run setup of services that support local admin accounts.
              Pulsarr uses the email for its admin account; leave it blank to let setup try the signed-in Plex account
              email first.
            </p>
            <label>
              Global Username
              <input
                autoComplete="username"
                aria-invalid={Boolean(usernameValidationMessage)}
                maxLength={state.enableYoutarr ? youtarrUsernameMaximumLength : accountUsernameMaximumLength}
                pattern={accountUsernamePattern.source}
                value={state.globalUsername}
                onChange={(event) => update('globalUsername', event.target.value)}
                title={`Use up to ${state.enableYoutarr ? youtarrUsernameMaximumLength : accountUsernameMaximumLength} characters: ${accountUsernameDescription}.`}
              />
              {usernameValidationMessage && <small>{usernameValidationMessage}</small>}
            </label>
            <label>
              Global Password
              <input
                autoComplete="new-password"
                aria-invalid={Boolean(passwordValidationMessage)}
                maxLength={state.enableYoutarr ? youtarrPasswordMaximumLength : portablePasswordMaximumLength}
                type="password"
                value={state.globalPassword}
                onChange={(event) => update('globalPassword', event.target.value)}
                title={`Use ${portablePasswordMinimumLength}–${state.enableYoutarr ? youtarrPasswordMaximumLength : portablePasswordMaximumLength} characters. Spaces, punctuation, and Unicode are supported.`}
              />
              {passwordValidationMessage && <small>{passwordValidationMessage}</small>}
            </label>
            <label>
              Admin Email
              <input
                autoComplete="email"
                type="email"
                value={state.globalEmail}
                onChange={(event) => update('globalEmail', event.target.value)}
                placeholder="Use Plex account email when blank"
              />
            </label>
          </div>
        )}
        {current === 'Database' && (
          <div className={styles.form}>
            <label>
              Database Mode
              <select value={state.databaseMode} onChange={(event) => update('databaseMode', event.target.value)}>
                <option value="app-default">App defaults</option>
                <option value="postgres">Shared Postgres</option>
              </select>
            </label>
            <p>
              BookOrbit, Immich, RomM, and Tracearr use Stackarr's shared Postgres when enabled. Immich, RomM, and
              Tracearr also use the shared Redis service. The shared Postgres option moves supported Arr apps onto the
              database container as a blanket advanced setup choice.
            </p>
          </div>
        )}
        {current === 'Torrent Client' && (
          <div className={styles.segmented}>
            <button
              className={state.preferredTorrentClient === 'transmission' ? styles.selected : ''}
              onClick={() => update('preferredTorrentClient', 'transmission')}
              type="button"
            >
              Transmission
            </button>
            <button
              className={state.preferredTorrentClient === 'qbittorrent' ? styles.selected : ''}
              onClick={() => update('preferredTorrentClient', 'qbittorrent')}
              type="button"
            >
              qBittorrent
            </button>
          </div>
        )}
        {current === 'Automation' && (
          <div className={styles.checks}>
            <p>Docker's restart policy keeps Stackarr available after the host or Docker restarts.</p>
            <ToggleChoice
              checked={state.installBackup}
              description="Keep a weekly recovery point without manual work."
              label="Weekly backups"
              onChange={(value) => update('installBackup', value)}
            />
            <ToggleChoice
              checked={state.installUpdates}
              description="Install managed app updates during the weekly maintenance window."
              label="Weekly app updates"
              onChange={(value) => update('installUpdates', value)}
            />
          </div>
        )}
        {current === 'Agent Connection' && (
          <div className={styles.form}>
            <p>
              Connect Codex, Claude, Hermes, OpenClaw, LM Studio, or another MCP client from the Docker host after
              setup. Every client receives the same actions and safety policy.
            </p>
            <pre>{`docker exec stackarr /app/bin/stackarr mcp config codex --profile admin`}</pre>
            <p>Use the admin profile while setting up infrastructure, then switch to manage for everyday use.</p>
          </div>
        )}
        {current === 'Presets' && (
          <div className={styles.form}>
            <p>
              Profile presets are saved as runtime settings and translated into Recyclarr configs for Radarr/Sonarr
              during configure. Lidarr is configured directly through its API.
            </p>
            <label>
              Movie Profile
              <select
                value={state.movieProfilePreset}
                onChange={(event) => update('movieProfilePreset', event.target.value)}
              >
                <option value="lite">HD Lite</option>
                <option value="balanced">HD</option>
              </select>
            </label>
            {state.enable4kServarr && (
              <label>
                4K Movie Profile
                <select
                  value={state.movie4kProfilePreset}
                  onChange={(event) => update('movie4kProfilePreset', event.target.value)}
                >
                  <option value="lite">4K Lite</option>
                  <option value="balanced">4K</option>
                </select>
              </label>
            )}
            <label>
              TV Profile
              <select value={state.tvProfilePreset} onChange={(event) => update('tvProfilePreset', event.target.value)}>
                <option value="lite">HD Lite</option>
                <option value="balanced">HD</option>
              </select>
            </label>
            {state.enable4kServarr && (
              <label>
                4K TV Profile
                <select
                  value={state.tv4kProfilePreset}
                  onChange={(event) => update('tv4kProfilePreset', event.target.value)}
                >
                  <option value="lite">4K Lite</option>
                  <option value="balanced">4K</option>
                </select>
              </label>
            )}
            <label>
              Music Profile
              <select
                value={state.musicProfilePreset}
                onChange={(event) => update('musicProfilePreset', event.target.value)}
              >
                <option value="lossless">Lossless</option>
                <option value="lossy">Lossy 256+</option>
              </select>
            </label>
          </div>
        )}
        {current === 'Review' && (
          <dl className={styles.review}>
            {reviewItems.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        )}
        {current === 'Run Setup' && (
          <div className={styles.runSetup}>
            <p>
              Start setup to save these choices, download any missing Docker images, start the managed containers,
              configure service credentials, and apply Stackarr presets.
            </p>
            <div className={styles.actionRow}>
              <button className={styles.primary} disabled={setupBusy} onClick={startSetup} type="button">
                {setupBusy ? 'Starting...' : 'Start Setup'}
              </button>
              <button disabled={setupBusy} onClick={() => void saveSetup()} type="button">
                Save Only
              </button>
            </div>
            {message && <p className={styles.message}>{message}</p>}
            {setupTask && (
              <div className={styles.setupProgress}>
                <TaskProgressView task={setupTask} />
                {setupTask.output && <pre className={styles.planOutput}>{setupTask.output}</pre>}
              </div>
            )}
          </div>
        )}
      </section>

      <div className={styles.footer}>
        <button disabled={step === 0} onClick={() => setStep((value) => Math.max(0, value - 1))} type="button">
          Back
        </button>
        <button
          disabled={step === steps.length - 1 || (step === 0 && setupMode !== 'fresh')}
          onClick={() => setStep((value) => Math.min(steps.length - 1, value + 1))}
          type="button"
        >
          Next
        </button>
      </div>
    </div>
  );
}

function ModeChoice({
  checked,
  label,
  description,
  onChange
}: {
  checked: boolean;
  label: string;
  description: string;
  onChange: () => void;
}) {
  return (
    <label className={styles.serviceChoice}>
      <input type="radio" checked={checked} onChange={onChange} name="setupMode" />
      <span>
        <strong>{label}</strong>
        <small>{description}</small>
      </span>
    </label>
  );
}

function mediaProfileName(preset: string, resolution: 'hd' | '4k') {
  if (preset === 'balanced') {
    return resolution === '4k' ? '4K' : 'HD';
  }

  return resolution === '4k' ? '4K Lite' : 'HD Lite';
}

function musicProfileName(preset: string) {
  return preset === 'lossy' ? 'Lossy 256+' : 'Lossless';
}

function mediaServerModeLabel(mode: string) {
  if (mode === 'docker') return 'Managed container';
  if (mode === 'native') return 'Existing server';
  return 'Disabled';
}

function rommMetadataLabel(preset: string) {
  switch (preset) {
    case 'french':
      return 'ScreenScraper + RetroAchievements';
    case 'twitch':
      return 'IGDB + Playmatch';
    case 'quick':
      return 'Hasheous';
    case 'custom':
      return 'Custom';
    default:
      return 'Hasheous + IGDB + SteamGridDB + RetroAchievements';
  }
}

function validateRequiredPortablePassword(password: string) {
  if (!password) {
    return 'Global password is required before Stackarr can configure managed services.';
  }

  return portablePasswordValidationError(password, 'Global password') ?? '';
}

function ServiceChoice({
  checked,
  disabled = false,
  label,
  description,
  onChange
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  description: string;
  onChange: (value: boolean) => void;
}) {
  return (
    <Switch className={styles.serviceChoice} isDisabled={disabled} isSelected={checked} onChange={onChange}>
      <Switch.Content>
        <span className={styles.choiceCopy}>
          <Label>{label}</Label>
          <Description>{description}</Description>
        </span>
        <Switch.Control>
          <Switch.Thumb />
        </Switch.Control>
      </Switch.Content>
    </Switch>
  );
}

function ToggleChoice({
  checked,
  description,
  label,
  onChange
}: {
  checked: boolean;
  description?: string;
  label: string;
  onChange: (value: boolean) => void;
}) {
  return (
    <Switch className={styles.toggleChoice} isSelected={checked} onChange={onChange}>
      <Switch.Content>
        <span className={styles.choiceCopy}>
          <Label>{label}</Label>
          {description && <Description>{description}</Description>}
        </span>
        <Switch.Control>
          <Switch.Thumb />
        </Switch.Control>
      </Switch.Content>
    </Switch>
  );
}
