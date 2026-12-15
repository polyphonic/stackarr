import * as nodeCrypto from 'node:crypto';
import * as nodeFs from 'node:fs';
import { databaseExists, readJsonSetting, writeJsonSetting } from './database';
import { projectDatabaseEndpoints } from './databaseEndpoints';
import { validatePostgresBackupConfig } from './postgresBackup';
import { validatePrivacyConfig } from './privacyConfig';

export type InstallMode = 'disabled' | 'native' | 'docker';
export type TorrentClient = 'transmission' | 'qbittorrent';

export type StackarrEnv = Record<string, string> & {
  STACKARR_API_KEY?: string;
  STACKARR_SESSION_SECRET?: string;
  STACKARR_SESSION_VERSION?: string;
  PREFERRED_TORRENT_CLIENT?: TorrentClient | string;
  PLEX_INSTALL_MODE?: InstallMode | string;
  JELLYFIN_INSTALL_MODE?: InstallMode | string;
};

const home = process.env.HOME ?? '';
const defaultAppRoot = defaultStackarrAppRoot();
const defaultConfigRoot = `${defaultAppRoot}/config`;
const defaultStateRoot = `${defaultAppRoot}/state`;
const defaultLogRoot = `${defaultAppRoot}/logs`;
const defaultMediaRoot = `${defaultAppRoot}/media`;
const defaultMusicRoot = `${defaultMediaRoot}/Music`;
const defaultPicturesRoot = `${defaultMediaRoot}/Pictures`;
const defaultGamesRoot = `${defaultMediaRoot}/Games`;
const defaultDownloadsRoot = `${defaultAppRoot}/downloads`;
const defaultDatabasePgdata = '/var/lib/postgresql/data';
const legacyPgvectorDatabasePgdata = '/var/lib/postgresql/18/docker';

export const managedEnvDefaults: StackarrEnv = {
  TIMEZONE: 'Etc/UTC',
  PUID: defaultUid(),
  PGID: defaultGid(),

  MEDIA_ROOT: defaultMediaRoot,
  MEDIA_PATH_LAYOUT: 'legacy',
  MUSIC_ROOT: defaultMusicRoot,
  DOWNLOADS_ROOT: defaultDownloadsRoot,
  TORRENT_ARCHIVE_ROOT: `${defaultStateRoot}/torrent-archive`,
  BACKUP_ROOT: `${defaultAppRoot}/backups`,
  BACKUP_STAGING_ROOT: '',
  APP_ROOT: defaultAppRoot,
  CONFIG_ROOT: defaultConfigRoot,
  STATE_ROOT: defaultStateRoot,
  LOG_ROOT: defaultLogRoot,
  STACKARR_REPO_ROOT: '',

  PLEX_CONFIG_PATH: `${home}/Library/Application Support/Plex Media Server`,
  PLEX_PREFS_PATH: `${home}/Library/Preferences/com.plexapp.plexmediaserver.plist`,
  PLEX_INSTALL_MODE: 'docker',
  JELLYFIN_INSTALL_MODE: 'disabled',
  JELLYFIN_CONFIG_PATH: `${home}/.local/share/jellyfin`,

  ENABLE_MOVIES: 'true',
  ENABLE_TV_SHOWS: 'true',
  ENABLE_4K_SERVARR: 'false',
  ENABLE_BAZARR: 'true',
  ENABLE_LIDARR: 'true',
  ENABLE_BOOKORBIT: 'false',
  ENABLE_IMMICH: 'false',
  ENABLE_ROMM: 'false',

  ENABLE_QUESTARR: 'false',
  QUESTARR_ROMM_IMPORT_ENABLED: 'false',
  QUESTARR_ROMM_TRANSFER_MODE: 'hardlink',
  QUESTARR_ROMM_DOWNLOAD_ROOT: '/downloads',
  QUESTARR_ROMM_LIBRARY_ROOT: '/stackarr-romm-library',
  QUESTARR_ROMM_CLAMAV_ENABLED: 'true',
  QUESTARR_ROMM_CLAMAV_HOST: 'clamav',
  QUESTARR_ROMM_CLAMAV_PORT: '3310',
  QUESTARR_ROMM_IMPORT_LIMIT: '10',
  ENABLE_YOUTARR: 'false',
  ENABLE_TINYMEDIAMANAGER: 'true',
  ENABLE_RECYCLARR: 'true',
  ENABLE_FLARESOLVERR: 'true',
  ENABLE_TIDARR: 'true',
  ENABLE_SEERR: 'false',
  STACKARR_CONFIGURE_SEERR: 'false',
  ENABLE_PULSARR: 'true',
  ENABLE_FILEFLOWS: 'false',
  FILEFLOWS_IMAGE: 'revenz/fileflows:stable',
  FILEFLOWS_WEB_PORT: '19200',
  FILEFLOWS_API_TOKEN: '',
  FILEFLOWS_POSTGRES_ENABLED: 'false',
  FILEFLOWS_POSTGRES_PASSWORD: '',
  ENABLE_TDARR: 'false',
  TDARR_URL: 'http://127.0.0.1:8265',
  TDARR_API_URL: 'http://127.0.0.1:8266',
  TDARR_IMAGE: 'ghcr.io/haveagitgat/tdarr:latest',
  TDARR_BIND_IP: '127.0.0.1',
  TDARR_WEB_PORT: '8265',
  TDARR_SERVER_PORT: '8266',
  TDARR_API_KEY: '',
  TDARR_AUTH: 'true',
  TDARR_INTERNAL_NODE: 'true',
  TDARR_START_PAUSED: 'true',
  TDARR_NODE_NAME: 'stackarr-node',
  TDARR_CACHE_ROOT: '',
  TDARR_MEDIA_ROOT: '',
  ENABLE_MAINTAINERR: 'false',
  ENABLE_CLEANUPARR: 'false',
  ENABLE_MOSQUITTO: 'false',
  ENABLE_HOMEASSISTANT: 'false',
  ENABLE_FRIGATE: 'false',
  ENABLE_AGREGARR: 'false',
  ENABLE_TRACEARR: 'false',
  ENABLE_BACKUP: 'true',
  STACKARR_PG_BACKUP_ENABLED: 'false',
  STACKARR_PG_BACKUP_URL: '',
  STACKARR_PG_BACKUP_RETENTION_COUNT: '4',
  STACKARR_PG_BACKUP_SOURCE_HOST: '',
  STACKARR_PG_BACKUP_SOURCE_PORT: '',
  STACKARR_PG_BACKUP_SOURCE_INSTANCE_ID: '',
  STACKARR_PG_BACKUP_SOURCE_CLIENT_BIN: '',
  STACKARR_PG_BACKUP_SOURCE_CLIENT_MAJOR: '',
  STACKARR_PG_BACKUP_SOURCE_USER: '',
  STACKARR_PG_BACKUP_SOURCE_PASSWORD: '',
  STACKARR_PG_BACKUP_SOURCE_TLS_MODE: '',
  STACKARR_PG_BACKUP_SOURCE_TLS_ROOT_CERT: '',
  STACKARR_PG_BACKUP_SOURCE_EXCLUSIONS: '',
  STACKARR_PG_BACKUP_SCHEDULE: 'daily',
  STACKARR_PG_BACKUP_TIME: '03:00',
  STACKARR_PG_BACKUP_WEEKDAY: 'Sun',
  STACKARR_PG_BACKUP_TIMEZONE: 'Etc/UTC',
  STACKARR_MOVIE_PROFILE_PRESET: 'lite',
  STACKARR_MOVIE_4K_PROFILE_PRESET: 'lite',
  STACKARR_TV_PROFILE_PRESET: 'lite',
  STACKARR_TV_4K_PROFILE_PRESET: 'lite',
  STACKARR_MUSIC_PROFILE_PRESET: 'lossless',
  STACKARR_MOVIE_DEFAULT_PROFILE: 'HD Lite',
  STACKARR_MOVIE_4K_DEFAULT_PROFILE: '4K Lite',
  STACKARR_TV_DEFAULT_PROFILE: 'HD Lite',
  STACKARR_TV_4K_DEFAULT_PROFILE: '4K Lite',
  STACKARR_MUSIC_DEFAULT_PROFILE: 'Lossless',

  USERNAME: 'admin',
  PASSWORD: '',
  USER_EMAIL: '',
  TRANSMISSION_PASSWORD: '',
  QBITTORRENT_PASSWORD: '',
  RADARR_PASSWORD: '',
  RADARR4K_PASSWORD: '',
  SONARR_PASSWORD: '',
  SONARR4K_PASSWORD: '',
  PROWLARR_PASSWORD: '',
  LIDARR_PASSWORD: '',
  BAZARR_PASSWORD: '',
  PULSARR_PASSWORD: '',
  BOOKORBIT_PASSWORD: '',
  TINYMEDIAMANAGER_PASSWORD: '',
  PREFERRED_TORRENT_CLIENT: 'transmission',

  DOWNLOAD_INCOMPLETE_NAME: 'incomplete',
  DOWNLOAD_COMPLETE_NAME: 'complete',
  RADARR_CATEGORY: 'radarr',
  RADARR_4K_CATEGORY: 'radarr-uhd',
  SONARR_CATEGORY: 'tv-sonarr',
  SONARR_4K_CATEGORY: 'tv-sonarr-uhd',
  LIDARR_CATEGORY: 'lidarr',
  STREAMRIP_COMMAND: 'rip',

  SEERR_BIND_IP: '127.0.0.1',
  PROWLARR_BIND_IP: '127.0.0.1',
  RADARR_BIND_IP: '127.0.0.1',
  RADARR_4K_BIND_IP: '127.0.0.1',
  SONARR_BIND_IP: '127.0.0.1',
  SONARR_4K_BIND_IP: '127.0.0.1',
  BAZARR_BIND_IP: '127.0.0.1',
  LIDARR_BIND_IP: '127.0.0.1',
  TIDARR_BIND_IP: '127.0.0.1',
  PULSARR_BIND_IP: '127.0.0.1',
  PULSARR_PORT: '3003',
  PULSARR_AUTHENTICATION_METHOD: 'requiredExceptLocal',
  PULSARR_COOKIE_SECURED: 'false',
  MAINTAINERR_BIND_IP: '127.0.0.1',
  MAINTAINERR_PORT: '6246',
  MAINTAINERR_BASE_PATH: '',
  MAINTAINERR_GITHUB_TOKEN: '',
  MAINTAINERR_CLEANUP_PRESETS: '',
  MAINTAINERR_PLEX_SERVER_URL: '',
  MAINTAINERR_JELLYFIN_SERVER_URL: '',
  MAINTAINERR_QBITTORRENT_URL: '',
  CLEANUPARR_BIND_IP: '127.0.0.1',
  CLEANUPARR_PORT: '11011',
  CLEANUPARR_URL: 'http://127.0.0.1:11011',
  CLEANUPARR_AUTO_CONFIGURE: 'true',
  CLEANUPARR_MALWARE_CRON: '0/5 * * * * ?',
  CLEANUPARR_DATABASE_PROVIDER: 'sqlite',
  CLEANUPARR_POSTGRES_HOST: 'database',
  CLEANUPARR_POSTGRES_PORT: '5432',
  CLEANUPARR_POSTGRES_DATABASE: 'cleanuparr',
  CLEANUPARR_POSTGRES_USER: 'cleanuparr',
  CLEANUPARR_POSTGRES_PASSWORD: '',
  MOSQUITTO_IMAGE: 'eclipse-mosquitto:2',
  MOSQUITTO_CONFIG_ROOT: `${defaultConfigRoot}/mosquitto`,
  MOSQUITTO_FRIGATE_USERNAME: 'frigate',
  MOSQUITTO_FRIGATE_PASSWORD: '',
  MOSQUITTO_HOMEASSISTANT_USERNAME: 'homeassistant',
  MOSQUITTO_HOMEASSISTANT_PASSWORD: '',
  HOMEASSISTANT_IMAGE: 'ghcr.io/home-assistant/home-assistant:stable',
  HOMEASSISTANT_BIND_IP: '127.0.0.1',
  HOMEASSISTANT_PORT: '8123',
  HOMEASSISTANT_URL: 'http://127.0.0.1:8123',
  HOMEASSISTANT_TOKEN: '',
  HOMEASSISTANT_CONFIG_ROOT: `${defaultConfigRoot}/homeassistant`,
  FRIGATE_IMAGE: 'ghcr.io/blakeblackshear/frigate:0.18.0',
  FRIGATE_BIND_IP: '127.0.0.1',
  FRIGATE_PORT: '8971',
  FRIGATE_URL: 'http://127.0.0.1:8971',
  FRIGATE_CONFIG_ROOT: `${defaultConfigRoot}/frigate`,
  FRIGATE_MEDIA_ROOT: `${defaultAppRoot}/media/Frigate`,
  AGREGARR_BIND_IP: '127.0.0.1',
  AGREGARR_PORT: '7171',
  AGREGARR_URL: 'http://127.0.0.1:7171',
  AGREGARR_API_KEY: '',
  AGREGARR_PLACEHOLDER_FOLDER: '_Trailers',
  TRACEARR_BIND_IP: '127.0.0.1',
  TRACEARR_PORT: '3000',
  TRACEARR_URL: 'http://127.0.0.1:3000',
  TRACEARR_AUTO_CONFIGURE: 'true',
  TRACEARR_ADMIN_USERNAME: '',
  TRACEARR_ADMIN_EMAIL: '',
  TRACEARR_ADMIN_PASSWORD: '',
  TRACEARR_CLAIM_CODE: '',
  TRACEARR_PLEX_SERVER_URL: '',
  TRACEARR_JELLYFIN_SERVER_URL: '',
  TRACEARR_EMBY_SERVER_URL: '',
  TRACEARR_DB_PASSWORD: '',
  TRACEARR_POSTGRES_DATABASE: 'tracearr',
  TRACEARR_POSTGRES_USER: 'tracearr',
  TRACEARR_POSTGRES_PASSWORD: '',
  TRACEARR_DATABASE_URL: '',
  TRACEARR_JWT_SECRET: '',
  TRACEARR_COOKIE_SECRET: '',
  TRACEARR_LOG_LEVEL: 'info',
  TRACEARR_CORS_ORIGIN: '*',
  TRANSMISSION_BIND_IP: '127.0.0.1',
  TRANSMISSION_URL: 'http://127.0.0.1:9091',
  TRANSMISSION_TORRENT_PORT: '51413',
  QBITTORRENT_BIND_IP: '127.0.0.1',
  QBITTORRENT_URL: 'http://127.0.0.1:8081',
  QBITTORRENT_WEBUI_PORT: '8081',
  QBITTORRENT_TORRENT_PORT: '6881',
  PROWLARR_URL: 'http://127.0.0.1:9696',
  RADARR_URL: 'http://127.0.0.1:7878',
  RADARR_4K_URL: 'http://127.0.0.1:7879',
  RADARR4K_URL: 'http://127.0.0.1:7879',
  SONARR_URL: 'http://127.0.0.1:8989',
  SONARR_4K_URL: 'http://127.0.0.1:8990',
  SONARR4K_URL: 'http://127.0.0.1:8990',
  LIDARR_URL: 'http://127.0.0.1:8686',
  BOOKORBIT_URL: 'http://127.0.0.1:42873',
  BOOKORBIT_APP_URL: 'http://127.0.0.1:42873',
  BOOKORBIT_CLIENT_URL: 'http://127.0.0.1:42873',
  BOOKORBIT_BIND_IP: '127.0.0.1',
  BOOKORBIT_WEB_PORT: '42873',
  BOOKORBIT_CONTAINER_PORT: '7582',
  BOOKORBIT_DATABASE_URL: '',
  BOOKS_ROOT: `${defaultMediaRoot}/Books`,
  IMMICH_URL: 'http://127.0.0.1:2283',
  IMMICH_BIND_IP: '127.0.0.1',
  IMMICH_WEB_PORT: '2283',
  IMMICH_CONTAINER_PORT: '2283',
  IMMICH_UPLOAD_LOCATION: defaultPicturesRoot,
  IMMICH_EXTERNAL_LIBRARY_LOCATION: '',
  IMMICH_VERSION: 'release',
  IMMICH_DB_USERNAME: 'immich',
  IMMICH_DB_DATABASE_NAME: 'immich',
  IMMICH_DB_PASSWORD: '',
  IMMICH_DB_VECTOR_EXTENSION: 'pgvector',
  GAMES_ROOT: defaultGamesRoot,
  ROMM_URL: 'http://127.0.0.1:7583',
  ROMM_BIND_IP: '127.0.0.1',
  ROMM_WEB_PORT: '7583',
  ROMM_WEB_SERVER_CONCURRENCY: '',
  ROMM_CONTAINER_PORT: '8080',
  ROMM_LIBRARY_ROOT: defaultGamesRoot,
  ROMM_ADDITIONAL_GAMES_ROOT: '',
  ROMM_ASSETS_ROOT: `${defaultConfigRoot}/romm/assets`,
  ROMM_CONFIG_ROOT: `${defaultConfigRoot}/romm/config`,
  ROMM_RESOURCES_ROOT: `${defaultConfigRoot}/romm/resources`,
  ROMM_REDIS_DATA_ROOT: `${defaultConfigRoot}/romm/redis`,
  ROMM_REDIS_HOST: 'redis',
  ROMM_REDIS_PORT: '6379',
  ROMM_ENABLE_RESCAN_ON_FILESYSTEM_CHANGE: 'false',
  ROMM_RESCAN_ON_FILESYSTEM_CHANGE_DELAY: '5',
  ROMM_DB_DATA_LOCATION: `${defaultConfigRoot}/romm/mysql`,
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
  ROMM_IGDB_CLIENT_ID: '',
  ROMM_IGDB_CLIENT_SECRET: '',
  ROMM_MOBYGAMES_API_KEY: '',
  ROMM_SCREENSCRAPER_USER: '',
  ROMM_SCREENSCRAPER_PASSWORD: '',
  ROMM_RETROACHIEVEMENTS_API_KEY: '',
  ROMM_REFRESH_RETROACHIEVEMENTS_CACHE_DAYS: '30',
  ROMM_STEAMGRIDDB_API_KEY: '',
  ROMM_HASHEOUS_API_ENABLED: 'true',
  ROMM_PLAYMATCH_API_ENABLED: 'false',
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
  QUESTARR_DATA_ROOT: `${defaultConfigRoot}/questarr`,
  CLAMAV_DATA_ROOT: `${defaultConfigRoot}/clamav`,
  QUESTARR_LIBRARY_ROOT: defaultGamesRoot,
  QUESTARR_SQLITE_DB_PATH: '/app/data/sqlite.db',
  QUESTARR_JWT_SECRET: '',
  QUESTARR_IGDB_CLIENT_ID: '',
  QUESTARR_IGDB_CLIENT_SECRET: '',
  YOUTARR_URL: 'http://127.0.0.1:3087',
  YOUTARR_BIND_IP: '127.0.0.1',
  YOUTARR_WEB_PORT: '3087',
  YOUTARR_CONTAINER_PORT: '3011',
  YOUTARR_OUTPUT_ROOT: `${defaultMediaRoot}/Videos/YouTube`,
  YOUTARR_CONFIG_ROOT: `${defaultConfigRoot}/youtarr/config`,
  YOUTARR_JOBS_ROOT: `${defaultConfigRoot}/youtarr/jobs`,
  YOUTARR_IMAGES_ROOT: `${defaultConfigRoot}/youtarr/images`,
  YOUTARR_DB_HOST: 'youtarr-db',
  YOUTARR_DB_PORT: '3306',
  YOUTARR_DB_NAME: 'youtarr',
  YOUTARR_DB_USER: 'youtarr',
  YOUTARR_DB_PASSWORD: '',
  YOUTARR_DB_ROOT_PASSWORD: '',
  YOUTARR_LOGIN_ENABLED: 'true',
  YOUTARR_ADMIN_USERNAME: '',
  YOUTARR_ADMIN_PASSWORD: '',
  YOUTARR_TRUST_PROXY: 'false',
  YOUTARR_LOG_LEVEL: 'info',
  YOUTARR_PLEX_URL: 'http://host.docker.internal:32400',
  YOUTARR_API_KEY: '',
  BAZARR_URL: 'http://127.0.0.1:6767',
  SEERR_URL: 'http://127.0.0.1:5055',
  PULSARR_URL: 'http://127.0.0.1:3003',
  MAINTAINERR_URL: 'http://127.0.0.1:6246',
  PLEX_URL: 'http://127.0.0.1:32400',
  JELLYFIN_URL: 'http://127.0.0.1:8096',
  TINYMEDIAMANAGER_URL: 'http://127.0.0.1:7878',
  FLARESOLVERR_URL: 'http://127.0.0.1:8191',
  TIDARR_URL: 'http://127.0.0.1:8484',

  PROWLARR_API_KEY: '',
  RADARR_API_KEY: '',
  RADARR4K_API_KEY: '',
  SONARR_API_KEY: '',
  SONARR4K_API_KEY: '',
  LIDARR_API_KEY: '',
  SEERR_API_KEY: '',
  PLEX_TOKEN: '',
  JELLYFIN_API_KEY: '',
  IMMICH_API_KEY: '',
  PULSARR_API_KEY: '',
  TRACEARR_API_KEY: '',
  ROMM_API_KEY: '',
  BOOKORBIT_TOKEN: '',
  BAZARR_API_KEY: '',
  TINYMEDIAMANAGER_API_KEY: '',
  TIDARR_API_KEY: '',

  BACKUP_TIME: '02:00',
  BACKUP_SCHEDULE: 'weekly',
  BACKUP_WEEKDAY: 'Sun',
  BACKUP_RETENTION_COUNT: '52',
  BACKUP_ENCRYPTION: 'keyfile',
  ENABLE_SCHEDULED_UPDATES: 'false',
  UPDATE_TIME: '04:30',
  UPDATE_WEEKDAY: 'Sun',
  PLEX_BACKUP_MODE: 'lite',
  STACKARR_STORAGE_WAIT_SECONDS: '600',

  STACKARR_API_KEY: '',
  STACKARR_SESSION_SECRET: '',
  STACKARR_SESSION_VERSION: '1',
  STACKARR_DOCKER_CONTEXT: '',
  STACKARR_WEB_ENABLED: 'true',
  STACKARR_IMAGE: 'polyphonic/stackarr:alpha',
  STACKARR_BIND_IP: '127.0.0.1',
  STACKARR_WEB_PORT: '7777',
  STACKARR_MCP_HTTP_ENABLED: 'false',
  STACKARR_MCP_HTTP_PORT: '7780',
  STACKARR_MCP_HTTP_ALLOWED_ORIGINS: '',
  STACKARR_TELEMETRY_FEATURE_ENABLED: 'true',
  STACKARR_TELEMETRY_ENABLED: 'false',
  STACKARR_TELEMETRY_ENDPOINT: 'https://stackarr.app/api/telemetry/events',
  STACKARR_TELEMETRY_CHANNEL: '',
  STACKARR_TELEMETRY_INGEST_KEY: '',
  STACKARR_TELEMETRY_CLIENT_TOKEN: '',

  TRANSMISSION_IMAGE: 'lscr.io/linuxserver/transmission:latest',
  QBITTORRENT_IMAGE: 'lscr.io/linuxserver/qbittorrent:latest',
  RADARR_IMAGE: 'lscr.io/linuxserver/radarr:latest',
  SONARR_IMAGE: 'lscr.io/linuxserver/sonarr:latest',
  PROWLARR_IMAGE: 'lscr.io/linuxserver/prowlarr:latest',
  BAZARR_IMAGE: 'lscr.io/linuxserver/bazarr:latest',
  SEERR_IMAGE: 'ghcr.io/seerr-team/seerr:latest',
  PULSARR_IMAGE: 'lakker/pulsarr:latest',
  MAINTAINERR_IMAGE: 'ghcr.io/maintainerr/maintainerr:latest',
  CLEANUPARR_IMAGE: 'ghcr.io/cleanuparr/cleanuparr:latest',
  CLAMAV_IMAGE: 'clamav/clamav-debian:stable',
  AGREGARR_IMAGE: 'agregarr/agregarr:latest',
  TRACEARR_IMAGE: 'ghcr.io/connorgallopo/tracearr:latest',
  REDIS_IMAGE: 'redis:8.8.0-alpine',
  RECYCLARR_IMAGE: 'ghcr.io/recyclarr/recyclarr:8',
  FLARESOLVERR_IMAGE: 'ghcr.io/flaresolverr/flaresolverr:latest',
  LIDARR_IMAGE: 'lscr.io/linuxserver/lidarr:latest',
  BOOKORBIT_IMAGE: 'ghcr.io/bookorbit/bookorbit:latest',
  IMMICH_SERVER_IMAGE: 'ghcr.io/immich-app/immich-server',
  IMMICH_MACHINE_LEARNING_IMAGE: 'ghcr.io/immich-app/immich-machine-learning',
  ROMM_IMAGE: 'rommapp/romm:latest',
  QUESTARR_IMAGE: 'ghcr.io/doezer/questarr:latest',
  YOUTARR_IMAGE: 'dialmaster/youtarr:latest',
  YOUTARR_DB_IMAGE: 'mariadb:10.11',
  ROMM_DB_IMAGE: '',
  STACKARR_DATABASE_MODE: 'app-default',
  POSTGRES_DEPLOYMENT_MODE: 'managed',
  POSTGRES_HOST_ADDRESS: '',
  POSTGRES_HOST_PORT: '',
  POSTGRES_INSTANCE_ID: '',
  POSTGRES_HOST_CLIENT_BIN: '',
  POSTGRES_HOST: '',
  POSTGRES_PORT: '',
  REDIS_DEPLOYMENT_MODE: 'managed',
  REDIS_HOST: '',
  REDIS_PORT: '',
  YOUTARR_DATABASE_DEPLOYMENT_MODE: 'managed',
  DATABASE_IMAGE: 'timescale/timescaledb-ha:pg18.1-ts2.25.0',
  DATABASE_PGDATA: '',
  DATABASE_BIND_IP: '127.0.0.1',
  DATABASE_HOST_PORT: '5433',
  DATABASE_NAME: 'postgres',
  DATABASE_SUPERUSER: 'postgres',
  DATABASE_SUPERUSER_PASSWORD: '',
  STACKARR_POSTGRES_DATABASE: 'stackarr-main',
  STACKARR_POSTGRES_MAIN_DATABASE: 'stackarr-main',
  STACKARR_POSTGRES_LOG_DATABASE: 'stackarr-log',
  STACKARR_POSTGRES_USER: 'stackarr',
  STACKARR_POSTGRES_PASSWORD: '',
  STACKARR_DATABASE_URL: '',
  STACKARR_LOG_DATABASE_URL: '',
  BOOKORBIT_POSTGRES_DATABASE: 'bookorbit',
  BOOKORBIT_POSTGRES_USER: 'bookorbit',
  BOOKORBIT_POSTGRES_PASSWORD: '',
  SEERR_POSTGRES_DATABASE: 'seerr',
  SEERR_POSTGRES_USER: 'seerr',
  SEERR_POSTGRES_PASSWORD: '',
  SEERR_DB_TYPE: 'postgres',
  PULSARR_DB_TYPE: 'sqlite',
  PULSARR_DB_PATH: '/app/data/db/pulsarr.db',
  PULSARR_DB_HOST: '',
  PULSARR_DB_PORT: '5432',
  PULSARR_DB_NAME: '',
  PULSARR_DB_USER: '',
  PULSARR_DB_PASSWORD: '',
  PULSARR_POSTGRES_DATABASE: 'pulsarr',
  PULSARR_POSTGRES_USER: 'pulsarr',
  PULSARR_POSTGRES_PASSWORD: '',
  BAZARR_POSTGRES_ENABLED: 'false',
  BAZARR_POSTGRES_HOST: '',
  BAZARR_POSTGRES_PORT: '',
  BAZARR_POSTGRES_DATABASE: 'bazarr',
  BAZARR_POSTGRES_USER: 'bazarr',
  BAZARR_POSTGRES_PASSWORD: '',
  PROWLARR_POSTGRES_HOST: '',
  PROWLARR_POSTGRES_PORT: '',
  PROWLARR_POSTGRES_MAIN_DATABASE: 'prowlarr-main',
  PROWLARR_POSTGRES_LOG_DATABASE: 'prowlarr-log',
  PROWLARR_POSTGRES_USER: 'prowlarr',
  PROWLARR_POSTGRES_PASSWORD: '',
  RADARR_POSTGRES_HOST: '',
  RADARR_POSTGRES_PORT: '',
  RADARR_POSTGRES_MAIN_DATABASE: 'radarr-main',
  RADARR_POSTGRES_LOG_DATABASE: 'radarr-log',
  RADARR_POSTGRES_USER: 'radarr',
  RADARR_POSTGRES_PASSWORD: '',
  RADARR4K_POSTGRES_HOST: '',
  RADARR4K_POSTGRES_PORT: '',
  RADARR4K_POSTGRES_MAIN_DATABASE: 'radarr4k-main',
  RADARR4K_POSTGRES_LOG_DATABASE: 'radarr4k-log',
  RADARR4K_POSTGRES_USER: 'radarr4k',
  RADARR4K_POSTGRES_PASSWORD: '',
  SONARR_POSTGRES_HOST: '',
  SONARR_POSTGRES_PORT: '',
  SONARR_POSTGRES_MAIN_DATABASE: 'sonarr-main',
  SONARR_POSTGRES_LOG_DATABASE: 'sonarr-log',
  SONARR_POSTGRES_USER: 'sonarr',
  SONARR_POSTGRES_PASSWORD: '',
  SONARR4K_POSTGRES_HOST: '',
  SONARR4K_POSTGRES_PORT: '',
  SONARR4K_POSTGRES_MAIN_DATABASE: 'sonarr4k-main',
  SONARR4K_POSTGRES_LOG_DATABASE: 'sonarr4k-log',
  SONARR4K_POSTGRES_USER: 'sonarr4k',
  SONARR4K_POSTGRES_PASSWORD: '',
  LIDARR_POSTGRES_HOST: '',
  LIDARR_POSTGRES_PORT: '',
  LIDARR_POSTGRES_MAIN_DATABASE: 'lidarr-main',
  LIDARR_POSTGRES_LOG_DATABASE: 'lidarr-log',
  LIDARR_POSTGRES_USER: 'lidarr',
  LIDARR_POSTGRES_PASSWORD: '',
  BOOKORBIT_JWT_SECRET: '',
  BOOKORBIT_SETUP_TOKEN: '',
  TIDARR_IMAGE: 'cstaelen/tidarr:latest',
  TINYMEDIAMANAGER_IMAGE: 'tinymediamanager/tinymediamanager:latest',
  PLEX_IMAGE: 'lscr.io/linuxserver/plex:latest',
  PLEX_DOCKER_PORT: '32400',
  JELLYFIN_IMAGE: 'lscr.io/linuxserver/jellyfin:latest',
  JELLYFIN_DOCKER_PORT: '8096',

  PRIVACY_PROVIDER: 'off',
  GLUETUN_WIREGUARD_CONFIG: '',
  CLOUDFLARE_API_TOKEN: '',
  CLOUDFLARE_ACCOUNT_ID: '',
  CLOUDFLARE_ZONE_ID: '',
  CLOUDFLARED_TUNNEL_NAME: 'stackarr',
  CLOUDFLARED_TUNNEL_ID: '',
  CLOUDFLARED_METRICS_PORT: '42183',
  CLOUDFLARED_BIN: '',
  CLOUDFLARED_TOKEN_FILE: '',
  CLOUDFLARED_KEEP_LAN: 'true',
  CLOUDFLARE_ROUTE_MANAGED: 'false',
  CLOUDFLARE_TUNNEL_ROUTES: '',
  CLOUDFLARE_ACCESS_ENABLED: 'false',
  CLOUDFLARE_ACCESS_ALLOWED_EMAILS: '',
  CLOUDFLARE_ACCESS_SESSION_DURATION: '720h',
  CLOUDFLARE_FRIENDS_RECONCILE_ENABLED: 'false',
  CLOUDFLARE_FRIENDS_POLICY_ID: '',
  CLOUDFLARE_FRIENDS_APP_IDS: '',
  CLOUDFLARE_FRIENDS_PINNED_EMAILS: '',
  CLOUDFLARE_FRIENDS_HOOK_SECRET_FILE: '',
  CLOUDFLARE_FRIENDS_API_TOKEN_FILE: '',
  SEERR_ORIGIN_URL: 'http://127.0.0.1:5055'
};

const secretKeys = ['PASSWORD', 'TOKEN', 'API_KEY', 'SECRET', 'KEY', 'CLAIM_CODE'];
const accessPasswordKeys = [
  'TRANSMISSION_PASSWORD',
  'QBITTORRENT_PASSWORD',
  'PROWLARR_PASSWORD',
  'RADARR_PASSWORD',
  'RADARR4K_PASSWORD',
  'SONARR_PASSWORD',
  'SONARR4K_PASSWORD',
  'LIDARR_PASSWORD',
  'BAZARR_PASSWORD',
  'PULSARR_PASSWORD',
  'BOOKORBIT_PASSWORD',
  'TINYMEDIAMANAGER_PASSWORD'
];

export const editableEnvKeys = Object.keys(managedEnvDefaults);

const runtimeConfigKey = 'stackarr.runtimeConfig';

export function readEnv(): StackarrEnv {
  if (!databaseExists()) {
    const seeded = withRuntimeDefaults({ MEDIA_PATH_LAYOUT: 'shared' });
    writeJsonSetting(runtimeConfigKey, seeded);
    return seeded;
  }

  const stored = readJsonSetting<StackarrEnv | null>(runtimeConfigKey, null);
  if (stored) {
    const normalized = withRuntimeDefaults(stored);
    if (JSON.stringify(normalized) !== JSON.stringify(stored)) {
      writeJsonSetting(runtimeConfigKey, normalized);
    }
    return normalized;
  }

  // A database predating runtimeConfig is an existing installation, not a fresh install.
  const seeded = withRuntimeDefaults({ MEDIA_PATH_LAYOUT: 'legacy' });
  writeJsonSetting(runtimeConfigKey, seeded);

  return seeded;
}

export function writeEnvConfig(next: StackarrEnv): StackarrEnv {
  const current = readEnv();
  const merged = projectDatabaseEndpoints(mergeEditableEnv(current, next));
  // Only a URL matching the pre-write credentials is ours to rotate. An
  // already-inconsistent stored URL has no reliable provenance; leave it alone.
  if (
    current.ENABLE_TRACEARR === 'true' &&
    !['external', 'independent'].includes(merged.POSTGRES_DEPLOYMENT_MODE || 'managed') &&
    isManagedTracearrPostgresUrl(current.TRACEARR_DATABASE_URL, current) &&
    (!next.TRACEARR_DATABASE_URL || next.TRACEARR_DATABASE_URL === current.TRACEARR_DATABASE_URL)
  ) {
    merged.TRACEARR_DATABASE_URL = buildPostgresUrl(
      merged.TRACEARR_POSTGRES_USER || 'tracearr',
      merged.TRACEARR_POSTGRES_PASSWORD || merged.TRACEARR_DB_PASSWORD,
      merged.TRACEARR_POSTGRES_DATABASE || 'tracearr'
    );
  }
  if (
    merged.STACKARR_PG_BACKUP_ENABLED === 'true' &&
    current.STACKARR_PG_BACKUP_ENABLED === 'true' &&
    (merged.POSTGRES_DEPLOYMENT_MODE !== current.POSTGRES_DEPLOYMENT_MODE ||
      Object.keys(merged).some(
        (key) =>
          (key.startsWith('STACKARR_PG_BACKUP_SOURCE_') ||
            (merged.POSTGRES_DEPLOYMENT_MODE === 'independent' &&
              [
                'POSTGRES_HOST_ADDRESS',
                'POSTGRES_HOST_PORT',
                'POSTGRES_INSTANCE_ID',
                'POSTGRES_HOST_CLIENT_BIN',
                'DATABASE_SUPERUSER',
                'DATABASE_SUPERUSER_PASSWORD'
              ].includes(key))) &&
          merged[key] !== current[key]
      ))
  )
    throw new Error('Disable scheduled PostgreSQL backup before changing its source mode or capabilities.');
  validatePostgresBackupConfig(merged);
  validatePrivacyConfig(merged);
  if (merged.ROMM_WEB_SERVER_CONCURRENCY && !/^(?:[1-9]|1[0-6])$/.test(merged.ROMM_WEB_SERVER_CONCURRENCY)) {
    throw new Error('ROMM_WEB_SERVER_CONCURRENCY must be an integer from 1 to 16 or empty.');
  }
  if (merged.ENABLE_FRIGATE === 'true' || merged.ENABLE_HOMEASSISTANT === 'true') merged.ENABLE_MOSQUITTO = 'true';
  if (merged.ENABLE_MOSQUITTO === 'true') {
    for (const key of ['MOSQUITTO_FRIGATE_PASSWORD', 'MOSQUITTO_HOMEASSISTANT_PASSWORD']) {
      if (!merged[key]) merged[key] = nodeCrypto.randomBytes(24).toString('hex');
    }
  }
  writeJsonSetting(runtimeConfigKey, merged);
  return merged;
}

export function redactEnv(env: StackarrEnv): StackarrEnv {
  return Object.fromEntries(
    Object.entries(env).map(([key, value]) => [
      key,
      key === 'STACKARR_PG_BACKUP_URL' ||
      key === 'STACKARR_PG_BACKUP_SOURCE_PASSWORD' ||
      key === 'GLUETUN_WIREGUARD_CONFIG' ||
      key === 'CLOUDFLARE_API_TOKEN'
        ? value
          ? '********'
          : ''
        : isSecretKey(key) && value
          ? redactSecretValue(value)
          : value
    ])
  ) as StackarrEnv;
}

export function protectedEnvConfigChanged(config: StackarrEnv, current: StackarrEnv) {
  return envConfigChanged(config, current, isCurrentPasswordProtectedConfigKey);
}

export function credentialEnvConfigChanged(config: StackarrEnv, current: StackarrEnv) {
  return envConfigChanged(config, current, isCredentialConfigKey);
}

export function controlPlaneBoundaryEnvConfigChanged(config: StackarrEnv, current: StackarrEnv) {
  return envConfigChanged(config, current, isControlPlaneBoundaryConfigKey);
}

function envConfigChanged(config: StackarrEnv, current: StackarrEnv, protectedKey: (key: string) => boolean) {
  const redactedCurrent = redactEnv(current);

  for (const [key, value] of Object.entries(config)) {
    if (!protectedKey(key)) {
      continue;
    }

    const nextValue = value == null ? '' : String(value);
    const currentValue = current[key] ?? '';
    const redactedValue = redactedCurrent[key] ?? '';

    if (nextValue === currentValue || nextValue === redactedValue) {
      continue;
    }

    return true;
  }

  return false;
}

export function isCurrentPasswordProtectedConfigKey(key: string) {
  return (
    key.startsWith('STACKARR_PG_BACKUP_SOURCE_') ||
    ['POSTGRES_HOST_ADDRESS', 'POSTGRES_HOST_PORT', 'POSTGRES_INSTANCE_ID', 'POSTGRES_HOST_CLIENT_BIN'].includes(key) ||
    isCredentialConfigKey(key) ||
    isControlPlaneBoundaryConfigKey(key)
  );
}

export function isCredentialConfigKey(key: string) {
  const normalized = key.toUpperCase();

  return normalized === 'USERNAME' || normalized === 'USER_EMAIL' || isSecretKey(normalized);
}

export function isControlPlaneBoundaryConfigKey(key: string) {
  const normalized = key.toUpperCase();

  return (
    normalized === 'PRIVACY_PROVIDER' ||
    normalized === 'CLOUDFLARE_ACCOUNT_ID' ||
    normalized.endsWith('_URL') ||
    normalized.endsWith('_BIND_IP') ||
    normalized.endsWith('_IMAGE')
  );
}

export function mergeEditableEnv(current: StackarrEnv, next: StackarrEnv): StackarrEnv {
  const merged = { ...current };

  for (const key of editableEnvKeys) {
    if (Object.prototype.hasOwnProperty.call(next, key)) {
      if (isSecretKey(key) && isRedactedSecretValue(next[key], current[key])) {
        continue;
      }

      if (isHostPathKey(key) && shouldPreserveHostPath(current[key], next[key])) {
        continue;
      }

      merged[key] = String(next[key] ?? '');
    }
  }

  if (next.STACKARR_API_KEY && !isRedactedSecretValue(next.STACKARR_API_KEY, current.STACKARR_API_KEY)) {
    merged.STACKARR_API_KEY = next.STACKARR_API_KEY;
  }

  dropDeprecatedCloudflareHostnameKeys(merged);
  normalizeRommDatabaseDefaults(merged);
  applyYoutarrSecretDefaults(merged);
  merged.TDARR_CACHE_ROOT ||=
    merged.MEDIA_PATH_LAYOUT === 'shared' ? `${merged.DOWNLOADS_ROOT}/transcodes` : `${merged.APP_ROOT}/cache/tdarr`;
  merged.TDARR_MEDIA_ROOT ||= merged.MEDIA_ROOT;
  if (flagValue(merged.ENABLE_TDARR)) merged.TDARR_API_KEY ||= `tapi_${nodeCrypto.randomBytes(24).toString('hex')}`;
  applyAppDependencyRules(merged);
  applyAccessPasswordDefaults(merged);
  return merged;
}

function withRuntimeDefaults(env: StackarrEnv): StackarrEnv {
  const merged = { ...managedEnvDefaults, ...env };
  const appRoot = merged.APP_ROOT || managedEnvDefaults.APP_ROOT || defaultAppRoot;

  merged.APP_ROOT = appRoot;
  merged.CONFIG_ROOT = merged.CONFIG_ROOT || `${appRoot}/config`;
  merged.STATE_ROOT = merged.STATE_ROOT || `${appRoot}/state`;
  merged.LOG_ROOT = merged.LOG_ROOT || `${appRoot}/logs`;
  if (!env.MEDIA_ROOT) merged.MEDIA_ROOT = `${appRoot}/media`;
  if (!env.MUSIC_ROOT) merged.MUSIC_ROOT = `${merged.MEDIA_ROOT}/Music`;
  if (!env.GAMES_ROOT) merged.GAMES_ROOT = `${merged.MEDIA_ROOT}/Games`;
  if (!env.ROMM_LIBRARY_ROOT) merged.ROMM_LIBRARY_ROOT = merged.GAMES_ROOT;
  if (!env.ROMM_ASSETS_ROOT) merged.ROMM_ASSETS_ROOT = `${appRoot}/config/romm/assets`;
  if (!env.ROMM_CONFIG_ROOT) merged.ROMM_CONFIG_ROOT = `${appRoot}/config/romm/config`;
  if (!env.ROMM_RESOURCES_ROOT) merged.ROMM_RESOURCES_ROOT = `${appRoot}/config/romm/resources`;
  if (!env.ROMM_REDIS_DATA_ROOT) merged.ROMM_REDIS_DATA_ROOT = `${appRoot}/config/romm/redis`;
  if (!env.ROMM_DB_DATA_LOCATION) merged.ROMM_DB_DATA_LOCATION = `${appRoot}/config/romm/mysql`;
  if (!env.QUESTARR_DATA_ROOT) merged.QUESTARR_DATA_ROOT = `${appRoot}/config/questarr`;
  if (!env.CLAMAV_DATA_ROOT) merged.CLAMAV_DATA_ROOT = `${appRoot}/config/clamav`;
  if (!env.QUESTARR_LIBRARY_ROOT) merged.QUESTARR_LIBRARY_ROOT = merged.ROMM_LIBRARY_ROOT || merged.GAMES_ROOT;
  if (!env.QUESTARR_IGDB_CLIENT_ID) merged.QUESTARR_IGDB_CLIENT_ID = merged.ROMM_IGDB_CLIENT_ID || '';
  if (!env.QUESTARR_IGDB_CLIENT_SECRET) merged.QUESTARR_IGDB_CLIENT_SECRET = merged.ROMM_IGDB_CLIENT_SECRET || '';
  if (!env.YOUTARR_OUTPUT_ROOT) merged.YOUTARR_OUTPUT_ROOT = `${merged.MEDIA_ROOT}/Videos/YouTube`;
  if (!env.YOUTARR_CONFIG_ROOT) merged.YOUTARR_CONFIG_ROOT = `${appRoot}/config/youtarr/config`;
  if (!env.YOUTARR_JOBS_ROOT) merged.YOUTARR_JOBS_ROOT = `${appRoot}/config/youtarr/jobs`;
  if (!env.YOUTARR_IMAGES_ROOT) merged.YOUTARR_IMAGES_ROOT = `${appRoot}/config/youtarr/images`;
  normalizeRommDatabaseDefaults(merged);
  if (!env.IMMICH_UPLOAD_LOCATION) merged.IMMICH_UPLOAD_LOCATION = `${merged.MEDIA_ROOT}/Pictures`;
  if (merged.IMMICH_DB_USERNAME === 'postgres') merged.IMMICH_DB_USERNAME = 'immich';
  merged.IMMICH_DB_VECTOR_EXTENSION = merged.IMMICH_DB_VECTOR_EXTENSION || 'pgvector';
  if (!env.DOWNLOADS_ROOT)
    merged.DOWNLOADS_ROOT =
      merged.MEDIA_PATH_LAYOUT === 'shared' ? `${merged.MEDIA_ROOT}/Downloads` : `${appRoot}/downloads`;
  if (!env.TORRENT_ARCHIVE_ROOT) merged.TORRENT_ARCHIVE_ROOT = `${merged.STATE_ROOT}/torrent-archive`;
  if (!env.BACKUP_ROOT) merged.BACKUP_ROOT = `${appRoot}/backups`;
  if (!env.DATABASE_PGDATA) merged.DATABASE_PGDATA = detectDatabasePgdata(merged.CONFIG_ROOT);
  merged.PUID = merged.PUID || defaultUid();
  merged.PGID = merged.PGID || defaultGid();
  dropDeprecatedCloudflareHostnameKeys(merged);
  applyHostNativePathDefaults(merged, env);
  if (!env.STACKARR_DATABASE_MODE && env.STACKARR_DATABASE_URL) {
    merged.STACKARR_DATABASE_MODE = 'postgres';
  }
  merged.STACKARR_DATABASE_MODE = normalizeDatabaseMode(merged.STACKARR_DATABASE_MODE);
  applyAccessPasswordDefaults(merged);
  const databasePassword = merged.DATABASE_SUPERUSER_PASSWORD || '';
  merged.CLEANUPARR_POSTGRES_HOST = merged.CLEANUPARR_POSTGRES_HOST || 'database';
  merged.CLEANUPARR_POSTGRES_PORT = merged.CLEANUPARR_POSTGRES_PORT || '5432';
  merged.CLEANUPARR_POSTGRES_PASSWORD = merged.CLEANUPARR_POSTGRES_PASSWORD || databasePassword;

  merged.STACKARR_POSTGRES_MAIN_DATABASE =
    merged.STACKARR_POSTGRES_MAIN_DATABASE || merged.STACKARR_POSTGRES_DATABASE || 'stackarr-main';
  merged.STACKARR_POSTGRES_DATABASE = merged.STACKARR_POSTGRES_MAIN_DATABASE;
  merged.STACKARR_POSTGRES_LOG_DATABASE = merged.STACKARR_POSTGRES_LOG_DATABASE || 'stackarr-log';
  merged.STACKARR_POSTGRES_USER = merged.STACKARR_POSTGRES_USER || 'stackarr';
  merged.STACKARR_POSTGRES_PASSWORD = merged.STACKARR_POSTGRES_PASSWORD || databasePassword;
  if (merged.STACKARR_DATABASE_MODE === 'postgres' && isLegacyStackarrPostgresUrl(merged.STACKARR_DATABASE_URL)) {
    merged.STACKARR_DATABASE_URL = '';
  }
  if (
    merged.STACKARR_DATABASE_MODE === 'postgres' &&
    !merged.STACKARR_DATABASE_URL &&
    merged.STACKARR_POSTGRES_PASSWORD
  ) {
    merged.STACKARR_DATABASE_URL = `postgres://${encodeURIComponent(merged.STACKARR_POSTGRES_USER)}:${encodeURIComponent(merged.STACKARR_POSTGRES_PASSWORD)}@database:5432/${encodeURIComponent(merged.STACKARR_POSTGRES_DATABASE)}`;
  }
  if (
    merged.STACKARR_DATABASE_MODE === 'postgres' &&
    !merged.STACKARR_LOG_DATABASE_URL &&
    merged.STACKARR_POSTGRES_PASSWORD
  ) {
    merged.STACKARR_LOG_DATABASE_URL = `postgres://${encodeURIComponent(merged.STACKARR_POSTGRES_USER)}:${encodeURIComponent(merged.STACKARR_POSTGRES_PASSWORD)}@database:5432/${encodeURIComponent(merged.STACKARR_POSTGRES_LOG_DATABASE)}`;
  }
  if (merged.STACKARR_DATABASE_MODE !== 'postgres' && !env.STACKARR_DATABASE_URL) {
    merged.STACKARR_DATABASE_URL = '';
  }
  if (merged.STACKARR_DATABASE_MODE !== 'postgres' && !env.STACKARR_LOG_DATABASE_URL) {
    merged.STACKARR_LOG_DATABASE_URL = '';
  }

  if (flagValue(merged.ENABLE_TRACEARR) && merged.DATABASE_IMAGE === 'pgvector/pgvector:pg18-trixie') {
    merged.DATABASE_IMAGE = 'timescale/timescaledb-ha:pg18.1-ts2.25.0';
  }

  applyDatabaseModeDefaults(merged, databasePassword);
  applyTracearrSecretDefaults(merged, databasePassword);
  applyImmichSecretDefaults(merged);
  applyRommSecretDefaults(merged);
  applyQuestarrSecretDefaults(merged);
  applyYoutarrSecretDefaults(merged);
  merged.TDARR_CACHE_ROOT ||=
    merged.MEDIA_PATH_LAYOUT === 'shared' ? `${merged.DOWNLOADS_ROOT}/transcodes` : `${merged.APP_ROOT}/cache/tdarr`;
  merged.TDARR_MEDIA_ROOT ||= merged.MEDIA_ROOT;
  if (flagValue(merged.ENABLE_TDARR)) merged.TDARR_API_KEY ||= `tapi_${nodeCrypto.randomBytes(24).toString('hex')}`;

  return projectDatabaseEndpoints(merged);
}

function applyAppDependencyRules(env: StackarrEnv) {
  const plexEnabled = env.PLEX_INSTALL_MODE?.toLowerCase() !== 'disabled';
  const jellyfinEnabled = env.JELLYFIN_INSTALL_MODE?.toLowerCase() !== 'disabled';
  const mediaServerEnabled = plexEnabled || jellyfinEnabled;
  const videoAutomationEnabled = flagValue(env.ENABLE_MOVIES) || flagValue(env.ENABLE_TV_SHOWS);
  const arrEnabled = videoAutomationEnabled || flagValue(env.ENABLE_LIDARR);

  if (!plexEnabled || !videoAutomationEnabled) env.ENABLE_PULSARR = 'false';
  if (!mediaServerEnabled || !videoAutomationEnabled) {
    env.ENABLE_SEERR = 'false';
    env.STACKARR_CONFIGURE_SEERR = 'false';
  }
  if (!mediaServerEnabled) {
    env.ENABLE_MAINTAINERR = 'false';
    if (!env.TRACEARR_EMBY_SERVER_URL?.trim()) env.ENABLE_TRACEARR = 'false';
  }
  if (!videoAutomationEnabled) {
    env.ENABLE_4K_SERVARR = 'false';
    env.ENABLE_BAZARR = 'false';
    env.ENABLE_RECYCLARR = 'false';
    env.ENABLE_TINYMEDIAMANAGER = 'false';
  }
  if (!arrEnabled) env.ENABLE_FLARESOLVERR = 'false';
}

function detectDatabasePgdata(configRoot: string | undefined) {
  const databaseRoot = `${configRoot || defaultConfigRoot}/database`;

  if (nodeFs.existsSync(`${databaseRoot}/data/PG_VERSION`)) {
    return defaultDatabasePgdata;
  }

  if (nodeFs.existsSync(`${databaseRoot}/18/docker/PG_VERSION`)) {
    return legacyPgvectorDatabasePgdata;
  }

  return defaultDatabasePgdata;
}

function normalizeRommDatabaseDefaults(env: StackarrEnv) {
  if (!env.ROMM_REDIS_HOST) env.ROMM_REDIS_HOST = 'redis';
  if (!env.ROMM_REDIS_PORT) env.ROMM_REDIS_PORT = '6379';

  if (!env.ROMM_DB_HOST || ['romm-db', 'mysql', 'mariadb'].includes(env.ROMM_DB_HOST)) {
    env.ROMM_DB_HOST = 'database';
  }

  if (!env.ROMM_DB_DRIVER || ['mysql', 'mariadb'].includes(env.ROMM_DB_DRIVER)) {
    env.ROMM_DB_DRIVER = 'postgresql';
  }

  if (!env.ROMM_DB_PORT || env.ROMM_DB_PORT === '3306') {
    env.ROMM_DB_PORT = '5432';
  }

  if (
    env.ROMM_DB_IMAGE === 'mysql:8' ||
    env.ROMM_DB_IMAGE === 'mysql:latest' ||
    env.ROMM_DB_IMAGE?.startsWith('mariadb:')
  ) {
    env.ROMM_DB_IMAGE = '';
  }
}

function applyAccessPasswordDefaults(env: StackarrEnv) {
  if (!env.PASSWORD) {
    return;
  }

  for (const key of accessPasswordKeys) {
    // Managed application logins share the global credential. Older per-app
    // values (including redacted previews) must not survive a rotation.
    env[key] = env.PASSWORD;
  }
}

function dropDeprecatedCloudflareHostnameKeys(env: StackarrEnv) {
  delete env.CLOUDFLARE_HOSTNAME;
  delete env.CLOUDFLARED_TUNNEL_HOSTNAME;
  delete env.CLOUDFLARE_TUNNEL_TOKEN;
}

function normalizeDatabaseMode(value: string | undefined) {
  switch (String(value ?? '').toLowerCase()) {
    case 'postgres':
    case 'postgresql':
    case 'pg':
      return 'postgres';
    default:
      return 'app-default';
  }
}

function isLegacyStackarrPostgresUrl(value: string | undefined) {
  if (!value) {
    return false;
  }

  try {
    return decodeURIComponent(new URL(value).pathname.replace(/^\//, '')) === 'stackarr';
  } catch {
    return false;
  }
}

function applyDatabaseModeDefaults(env: StackarrEnv, databasePassword: string) {
  const postgresMode = env.STACKARR_DATABASE_MODE === 'postgres';
  const postgresHost = postgresMode ? 'database' : '';
  const postgresPort = postgresMode ? '5432' : '';

  env.DATABASE_SUPERUSER_PASSWORD = env.DATABASE_SUPERUSER_PASSWORD || databasePassword;
  env.BOOKORBIT_POSTGRES_PASSWORD = env.BOOKORBIT_POSTGRES_PASSWORD || databasePassword;
  if (env.BOOKORBIT_POSTGRES_PASSWORD && isManagedBookOrbitPostgresUrl(env.BOOKORBIT_DATABASE_URL, env)) {
    env.BOOKORBIT_DATABASE_URL = buildBookOrbitPostgresUrl(env, databasePassword);
  }
  env.SEERR_POSTGRES_PASSWORD = env.SEERR_POSTGRES_PASSWORD || databasePassword;
  env.PULSARR_POSTGRES_PASSWORD = env.PULSARR_POSTGRES_PASSWORD || databasePassword;
  env.BAZARR_POSTGRES_PASSWORD = env.BAZARR_POSTGRES_PASSWORD || databasePassword;
  env.PROWLARR_POSTGRES_PASSWORD = env.PROWLARR_POSTGRES_PASSWORD || databasePassword;
  env.RADARR_POSTGRES_PASSWORD = env.RADARR_POSTGRES_PASSWORD || databasePassword;
  env.RADARR4K_POSTGRES_PASSWORD = env.RADARR4K_POSTGRES_PASSWORD || databasePassword;
  env.SONARR_POSTGRES_PASSWORD = env.SONARR_POSTGRES_PASSWORD || databasePassword;
  env.SONARR4K_POSTGRES_PASSWORD = env.SONARR4K_POSTGRES_PASSWORD || databasePassword;
  env.LIDARR_POSTGRES_PASSWORD = env.LIDARR_POSTGRES_PASSWORD || databasePassword;

  env.PULSARR_DB_TYPE = postgresMode ? 'postgres' : env.PULSARR_DB_TYPE || 'sqlite';
  env.PULSARR_DB_PORT = env.PULSARR_DB_PORT || '5432';
  if (postgresMode && env.PULSARR_DB_TYPE === 'postgres') {
    env.PULSARR_DB_HOST = env.PULSARR_DB_HOST || 'database';
    env.PULSARR_DB_NAME = env.PULSARR_DB_NAME || env.PULSARR_POSTGRES_DATABASE || 'pulsarr';
    env.PULSARR_DB_USER = env.PULSARR_DB_USER || env.PULSARR_POSTGRES_USER || 'pulsarr';
    env.PULSARR_DB_PASSWORD = env.PULSARR_DB_PASSWORD || env.PULSARR_POSTGRES_PASSWORD || databasePassword;
  }

  env.BAZARR_POSTGRES_ENABLED = postgresMode ? 'true' : 'false';
  env.BAZARR_POSTGRES_HOST = env.BAZARR_POSTGRES_HOST || postgresHost;
  env.BAZARR_POSTGRES_PORT = env.BAZARR_POSTGRES_PORT || postgresPort;
  env.PROWLARR_POSTGRES_HOST = env.PROWLARR_POSTGRES_HOST || postgresHost;
  env.PROWLARR_POSTGRES_PORT = env.PROWLARR_POSTGRES_PORT || postgresPort;
  env.RADARR_POSTGRES_HOST = env.RADARR_POSTGRES_HOST || postgresHost;
  env.RADARR_POSTGRES_PORT = env.RADARR_POSTGRES_PORT || postgresPort;
  env.RADARR4K_POSTGRES_HOST = env.RADARR4K_POSTGRES_HOST || postgresHost;
  env.RADARR4K_POSTGRES_PORT = env.RADARR4K_POSTGRES_PORT || postgresPort;
  env.SONARR_POSTGRES_HOST = env.SONARR_POSTGRES_HOST || postgresHost;
  env.SONARR_POSTGRES_PORT = env.SONARR_POSTGRES_PORT || postgresPort;
  env.SONARR4K_POSTGRES_HOST = env.SONARR4K_POSTGRES_HOST || postgresHost;
  env.SONARR4K_POSTGRES_PORT = env.SONARR4K_POSTGRES_PORT || postgresPort;
  env.LIDARR_POSTGRES_HOST = env.LIDARR_POSTGRES_HOST || postgresHost;
  env.LIDARR_POSTGRES_PORT = env.LIDARR_POSTGRES_PORT || postgresPort;
}

function applyTracearrSecretDefaults(env: StackarrEnv, databasePassword: string) {
  if (!flagValue(env.ENABLE_TRACEARR)) {
    return;
  }

  env.TRACEARR_DB_PASSWORD = env.TRACEARR_DB_PASSWORD || databasePassword || nodeCrypto.randomBytes(24).toString('hex');
  env.TRACEARR_POSTGRES_PASSWORD = env.TRACEARR_POSTGRES_PASSWORD || env.TRACEARR_DB_PASSWORD;
  if (
    !['external', 'independent'].includes(env.POSTGRES_DEPLOYMENT_MODE || 'managed') &&
    isManagedTracearrPostgresUrl(env.TRACEARR_DATABASE_URL, env)
  ) {
    env.TRACEARR_DATABASE_URL = buildPostgresUrl(
      env.TRACEARR_POSTGRES_USER || 'tracearr',
      env.TRACEARR_POSTGRES_PASSWORD,
      env.TRACEARR_POSTGRES_DATABASE || 'tracearr'
    );
  }
  env.TRACEARR_JWT_SECRET = env.TRACEARR_JWT_SECRET || nodeCrypto.randomBytes(32).toString('hex');
  env.TRACEARR_COOKIE_SECRET = env.TRACEARR_COOKIE_SECRET || nodeCrypto.randomBytes(32).toString('hex');
  env.TRACEARR_ADMIN_USERNAME = env.TRACEARR_ADMIN_USERNAME || env.USERNAME || 'stackarr';
  env.TRACEARR_ADMIN_EMAIL = env.TRACEARR_ADMIN_EMAIL || env.USER_EMAIL || '';
  env.TRACEARR_ADMIN_PASSWORD = env.TRACEARR_ADMIN_PASSWORD || env.PASSWORD || '';
}

function buildPostgresUrl(user: string, password: string, database: string) {
  return `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@database:5432/${encodeURIComponent(database)}`;
}

function applyImmichSecretDefaults(env: StackarrEnv) {
  if (!flagValue(env.ENABLE_IMMICH)) {
    return;
  }

  env.IMMICH_DB_PASSWORD = env.IMMICH_DB_PASSWORD || nodeCrypto.randomBytes(24).toString('hex');
}

function applyRommSecretDefaults(env: StackarrEnv) {
  if (!flagValue(env.ENABLE_ROMM)) {
    return;
  }

  env.ROMM_DB_PASSWORD = env.ROMM_DB_PASSWORD || nodeCrypto.randomBytes(24).toString('hex');
  env.ROMM_AUTH_SECRET_KEY = env.ROMM_AUTH_SECRET_KEY || nodeCrypto.randomBytes(32).toString('hex');
  env.ROMM_AUTO_CONFIGURE = 'false';
  env.ROMM_ADMIN_USERNAME = '';
  env.ROMM_ADMIN_EMAIL = '';
  env.ROMM_ADMIN_PASSWORD = '';
}

function applyQuestarrSecretDefaults(env: StackarrEnv) {
  if (!flagValue(env.ENABLE_QUESTARR)) {
    return;
  }

  env.QUESTARR_JWT_SECRET = env.QUESTARR_JWT_SECRET || nodeCrypto.randomBytes(32).toString('hex');
}

function applyYoutarrSecretDefaults(env: StackarrEnv) {
  if (!flagValue(env.ENABLE_YOUTARR)) {
    return;
  }

  env.YOUTARR_DB_PASSWORD = env.YOUTARR_DB_PASSWORD || nodeCrypto.randomBytes(24).toString('hex');
  env.YOUTARR_DB_ROOT_PASSWORD = env.YOUTARR_DB_ROOT_PASSWORD || nodeCrypto.randomBytes(24).toString('hex');
  env.YOUTARR_ADMIN_USERNAME = env.YOUTARR_ADMIN_USERNAME || env.USERNAME || 'admin';
  env.YOUTARR_ADMIN_PASSWORD = env.YOUTARR_ADMIN_PASSWORD || env.PASSWORD || nodeCrypto.randomBytes(24).toString('hex');
}

function flagValue(value: string | undefined) {
  return ['1', 'true', 'yes', 'on'].includes(String(value ?? '').toLowerCase());
}

function buildBookOrbitPostgresUrl(env: StackarrEnv, databasePassword: string) {
  const user = env.BOOKORBIT_POSTGRES_USER || 'bookorbit';
  const password = env.BOOKORBIT_POSTGRES_PASSWORD || databasePassword;
  const database = env.BOOKORBIT_POSTGRES_DATABASE || 'bookorbit';

  return `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@database:5432/${encodeURIComponent(database)}`;
}

function isManagedBookOrbitPostgresUrl(value: string | undefined, env: StackarrEnv) {
  if (!value) {
    return true;
  }

  try {
    const url = new URL(value);
    const expectedUser = env.BOOKORBIT_POSTGRES_USER || 'bookorbit';
    const expectedDatabase = env.BOOKORBIT_POSTGRES_DATABASE || 'bookorbit';
    const database = decodeURIComponent(url.pathname.replace(/^\//, ''));

    return (
      ['postgres:', 'postgresql:'].includes(url.protocol) &&
      url.hostname === 'database' &&
      (!url.port || url.port === '5432') &&
      decodeURIComponent(url.username) === expectedUser &&
      database === expectedDatabase
    );
  } catch {
    return false;
  }
}

export function isManagedTracearrPostgresUrl(value: string | undefined, env: StackarrEnv) {
  if (!value) return true;

  try {
    const url = new URL(value);
    return (
      ['postgres:', 'postgresql:'].includes(url.protocol) &&
      url.hostname === 'database' &&
      (!url.port || url.port === '5432') &&
      !url.search &&
      !url.hash &&
      decodeURIComponent(url.username) === (env.TRACEARR_POSTGRES_USER || 'tracearr') &&
      decodeURIComponent(url.password) === (env.TRACEARR_POSTGRES_PASSWORD || env.TRACEARR_DB_PASSWORD) &&
      decodeURIComponent(url.pathname.replace(/^\//, '')) === (env.TRACEARR_POSTGRES_DATABASE || 'tracearr')
    );
  } catch {
    return false;
  }
}

function applyHostNativePathDefaults(merged: StackarrEnv, original: StackarrEnv) {
  const hostHome = inferredHostHome(merged);

  if (!hostHome) {
    return;
  }

  if (!original.PLEX_CONFIG_PATH || isContainerHomeNativePath(original.PLEX_CONFIG_PATH)) {
    merged.PLEX_CONFIG_PATH = `${hostHome}/Library/Application Support/Plex Media Server`;
  }

  if (!original.PLEX_PREFS_PATH || isContainerHomeNativePath(original.PLEX_PREFS_PATH)) {
    merged.PLEX_PREFS_PATH = `${hostHome}/Library/Preferences/com.plexapp.plexmediaserver.plist`;
  }

  if (!original.JELLYFIN_CONFIG_PATH || isContainerHomeNativePath(original.JELLYFIN_CONFIG_PATH)) {
    merged.JELLYFIN_CONFIG_PATH = `${hostHome}/.local/share/jellyfin`;
  }
}

function inferredHostHome(env: StackarrEnv) {
  const roots = [
    env.APP_ROOT,
    env.CONFIG_ROOT,
    env.BACKUP_ROOT,
    env.MEDIA_ROOT,
    env.MUSIC_ROOT,
    env.DOWNLOADS_ROOT
  ].filter(Boolean) as string[];

  for (const root of roots) {
    const match = root.match(/^(\/Users\/[^/]+)/);
    if (match) {
      return match[1];
    }
  }

  return undefined;
}

function isContainerHomeNativePath(value: string | undefined) {
  return Boolean(value && /^(\/root|\/home\/node)\//.test(value));
}

function isHostPathKey(key: string) {
  return [
    'APP_ROOT',
    'CONFIG_ROOT',
    'STATE_ROOT',
    'LOG_ROOT',
    'MEDIA_ROOT',
    'MUSIC_ROOT',
    'DOWNLOADS_ROOT',
    'TORRENT_ARCHIVE_ROOT',
    'BACKUP_ROOT',
    'BACKUP_STAGING_ROOT',
    'BOOKS_ROOT',
    'GAMES_ROOT',
    'ROMM_LIBRARY_ROOT',
    'ROMM_ADDITIONAL_GAMES_ROOT',
    'ROMM_ASSETS_ROOT',
    'ROMM_CONFIG_ROOT',
    'ROMM_RESOURCES_ROOT',
    'ROMM_REDIS_DATA_ROOT',
    'ROMM_DB_DATA_LOCATION',
    'QUESTARR_DATA_ROOT',
    'CLAMAV_DATA_ROOT',
    'QUESTARR_LIBRARY_ROOT',
    'YOUTARR_OUTPUT_ROOT',
    'YOUTARR_CONFIG_ROOT',
    'YOUTARR_JOBS_ROOT',
    'YOUTARR_IMAGES_ROOT',
    'IMMICH_UPLOAD_LOCATION',
    'IMMICH_EXTERNAL_LIBRARY_LOCATION',
    'PLEX_CONFIG_PATH',
    'PLEX_PREFS_PATH',
    'JELLYFIN_CONFIG_PATH'
  ].includes(key);
}

function shouldPreserveHostPath(currentValue: string | undefined, nextValue: unknown) {
  const currentText = String(currentValue ?? '');
  const nextText = String(nextValue ?? '');

  return Boolean(currentText && !isContainerFallbackPath(currentText) && isContainerFallbackPath(nextText));
}

function isContainerFallbackPath(value: string) {
  return value.startsWith('/stackarr-workspace/') || value.startsWith('/stackarr-state/');
}

export function isSecretKey(key: string): boolean {
  const normalized = key.toUpperCase();

  return (
    normalized === 'GLUETUN_WIREGUARD_CONFIG' ||
    secretKeys.some((fragment) => normalized.includes(fragment)) ||
    normalized === 'STACKARR_PG_BACKUP_URL' ||
    normalized === 'DATABASE_URL' ||
    normalized.endsWith('_DATABASE_URL') ||
    normalized.endsWith('_DB_URL') ||
    normalized === 'TRACEARR_REDIS_URL'
  );
}

export function redactSecretValue(value: string) {
  const text = String(value);

  if (text.length <= 1) {
    return '***';
  }

  if (text.length <= 4) {
    return `${text.slice(0, 1)}...${text.slice(-1)}`;
  }

  if (text.length <= 10) {
    return `${text.slice(0, 2)}...${text.slice(-2)}`;
  }

  return `${text.slice(0, 6)}...${text.slice(-4)}`;
}

function isRedactedSecretValue(value: unknown, currentValue: unknown) {
  const text = String(value ?? '');

  if (text === '********') {
    return true;
  }

  return Boolean(currentValue) && text === redactSecretValue(String(currentValue));
}

export function defaultStackarrAppRoot() {
  if (process.env.APP_ROOT_DEFAULT_OVERRIDE) {
    return process.env.APP_ROOT_DEFAULT_OVERRIDE;
  }

  if (process.env.STACKARR_RUNTIME === 'docker' && process.env.STACKARR_REPO_ROOT) {
    return `${process.env.STACKARR_REPO_ROOT}/stackarr/.stackarr`;
  }

  if (process.platform === 'darwin') {
    return `${home}/Library/Application Support/Stackarr`;
  }

  if (process.platform === 'win32') {
    return `${process.env.LOCALAPPDATA ?? process.env.APPDATA ?? home}/Stackarr`;
  }

  return `${process.env.XDG_DATA_HOME ?? `${home}/.local/share`}/stackarr`;
}

function defaultUid() {
  return typeof process.getuid === 'function' ? String(process.getuid()) : '501';
}

function defaultGid() {
  return typeof process.getgid === 'function' ? String(process.getgid()) : '20';
}
