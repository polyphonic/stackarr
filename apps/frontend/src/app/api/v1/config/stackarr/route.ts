import * as nodeCrypto from 'node:crypto';
import path from 'node:path';
import {
  accountUsernameValidationError,
  isManagedTracearrPostgresUrl,
  omitHostManagedWarpConfig,
  portablePasswordValidationError,
  protectedEnvConfigChanged,
  readEnv,
  readJsonPreset,
  readSettings,
  redactEnv,
  type StackarrEnv,
  writeEnvConfig,
  writeJsonPreset,
  writeSettings
} from '@stackarr/core';
import { validateTorrentArchiveRoot } from '@stackarr/core/archiveRootValidation';
import type { NextRequest } from 'next/server';
import { hasValidStackarrSession, json, requireApiKey, setStackarrSessionCookie } from '../../../../../lib/api';
import { portlessHostActionIfNeeded } from '../../../../../lib/portlessSetup';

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
] as const;

export async function GET(request: NextRequest) {
  const auth = requireApiKey(request);

  if (auth) {
    return auth;
  }

  const env = readEnv();

  return json({
    config: omitHostManagedWarpConfig(redactEnv(env)),
    settings: readSettings(),
    presets: {
      naming: readJsonPreset('naming'),
      downloads: readJsonPreset('downloads'),
      requests: readJsonPreset('requests')
    }
  });
}

export async function PUT(request: NextRequest) {
  const currentEnv = readEnv();
  const renewBrowserSession = hasValidStackarrSession(request, currentEnv);
  const existingApiKey = currentEnv.STACKARR_API_KEY?.trim() ?? '';
  if (existingApiKey) {
    const auth = requireApiKey(request);

    if (auth) {
      return auth;
    }
  }

  const beforeSettings = readSettings();
  const body = await request.json().catch(() => ({}));
  let afterSettings = beforeSettings;
  let nextEnv: StackarrEnv | null = null;

  if (
    !beforeSettings.telemetry.enabled &&
    body.settings?.telemetry?.enabled === true &&
    body.confirmTelemetry !== true
  ) {
    return json(
      { accepted: false, error: 'Explicit confirmation is required to enable anonymous usage data.' },
      { status: 400 }
    );
  }

  const config = typeof body.config === 'object' && body.config ? body.config : null;
  if (config && typeof config === 'object') {
    const archiveError = validateTorrentArchiveRoot(
      (config as StackarrEnv).TORRENT_ARCHIVE_ROOT,
      currentEnv.TORRENT_ARCHIVE_ROOT,
      (() => {
        const incoming = config as StackarrEnv;
        const app = incoming.APP_ROOT || currentEnv.APP_ROOT || '';
        const backup = incoming.BACKUP_ROOT || currentEnv.BACKUP_ROOT || path.join(app, 'backups');
        return {
          config: incoming.CONFIG_ROOT || currentEnv.CONFIG_ROOT || path.join(app, 'config'),
          state: incoming.STATE_ROOT || currentEnv.STATE_ROOT || path.join(app, 'state'),
          logs: incoming.LOG_ROOT || currentEnv.LOG_ROOT || path.join(app, 'logs'),
          backup,
          staging:
            incoming.BACKUP_STAGING_ROOT || currentEnv.BACKUP_STAGING_ROOT || path.join(backup, '.stackarr-staging')
        };
      })(),
      (config as StackarrEnv).STACKARR_STORAGE_POLICY ||
        currentEnv.STACKARR_STORAGE_POLICY ||
        path.join((config as StackarrEnv).STATE_ROOT || currentEnv.STATE_ROOT || '', 'storage-policy.json')
    );
    if (archiveError) return json({ accepted: false, error: archiveError }, { status: 400 });
    const usernameError = validateConfigUsernames(config as StackarrEnv, currentEnv);
    if (usernameError) {
      return json({ accepted: false, error: usernameError }, { status: 400 });
    }

    const passwordError = validatePortableConfigPasswords(config as StackarrEnv, currentEnv);
    if (passwordError) {
      return json({ accepted: false, error: passwordError }, { status: 400 });
    }

    const currentPasswordError = validateCurrentPasswordForProtectedConfigChange(
      config as StackarrEnv,
      currentEnv,
      body.currentPassword
    );
    if (currentPasswordError) {
      return json({ accepted: false, error: currentPasswordError }, { status: 403 });
    }

    try {
      const requested = omitHostManagedWarpConfig(config as StackarrEnv);
      if (requested.STACKARR_PG_BACKUP_URL === '') delete requested.STACKARR_PG_BACKUP_URL;
      nextEnv = writeEnvConfig(withGeneratedOptionalSecrets(requested));
    } catch (error) {
      return json(
        { accepted: false, error: error instanceof Error ? error.message : 'Invalid configuration.' },
        { status: 400 }
      );
    }
  }

  if (!nextEnv && !existingApiKey) {
    nextEnv = writeEnvConfig({ STACKARR_API_KEY: nodeCrypto.randomBytes(24).toString('hex') });
  }

  if (body.settings && typeof body.settings === 'object') {
    afterSettings = writeSettings(body.settings);
  }

  if (body.presets?.naming) {
    writeJsonPreset('naming', body.presets.naming);
  }

  if (body.presets?.downloads) {
    writeJsonPreset('downloads', body.presets.downloads);
  }

  if (body.presets?.requests) {
    writeJsonPreset('requests', body.presets.requests);
  }

  const portlessHostAction = portlessHostActionIfNeeded(beforeSettings, afterSettings);

  const response = json({
    accepted: true,
    apiKey: !existingApiKey && nextEnv?.STACKARR_API_KEY ? nextEnv.STACKARR_API_KEY : undefined,
    portlessHostAction: portlessHostAction ?? undefined
  });

  return renewBrowserSession ? setStackarrSessionCookie(response, request, nextEnv ?? readEnv()) : response;
}

function withGeneratedOptionalSecrets(config: StackarrEnv): StackarrEnv {
  const current = readEnv();
  const safeCurrent = redactEnv(current);
  const stackPassword =
    unredactedConfigValue('PASSWORD') || current.PASSWORD || nodeCrypto.randomBytes(24).toString('hex');
  const currentSessionVersion = normalizedSessionVersion(current.STACKARR_SESSION_VERSION);
  const requestedStackPassword = unredactedConfigValue('PASSWORD');
  const requestedStackUsername = config.USERNAME?.trim() || '';
  const usernameChanged = Boolean(requestedStackUsername && requestedStackUsername !== current.USERNAME);
  const passwordChanged = Boolean(requestedStackPassword && requestedStackPassword !== current.PASSWORD);
  const databasePassword =
    unredactedConfigValue('DATABASE_SUPERUSER_PASSWORD') ||
    current.DATABASE_SUPERUSER_PASSWORD ||
    nodeCrypto.randomBytes(24).toString('hex');
  const databaseMode = normalizeDatabaseMode(config.STACKARR_DATABASE_MODE || current.STACKARR_DATABASE_MODE);
  const postgresMode = databaseMode === 'postgres';
  const tracearrEnabled = String(config.ENABLE_TRACEARR ?? current.ENABLE_TRACEARR ?? '').toLowerCase() === 'true';
  const immichEnabled = String(config.ENABLE_IMMICH ?? current.ENABLE_IMMICH ?? '').toLowerCase() === 'true';
  const rommEnabled = String(config.ENABLE_ROMM ?? current.ENABLE_ROMM ?? '').toLowerCase() === 'true';
  const questarrEnabled = String(config.ENABLE_QUESTARR ?? current.ENABLE_QUESTARR ?? '').toLowerCase() === 'true';
  const youtarrEnabled = String(config.ENABLE_YOUTARR ?? current.ENABLE_YOUTARR ?? '').toLowerCase() === 'true';
  const requestedDatabaseImage =
    config.DATABASE_IMAGE || current.DATABASE_IMAGE || 'timescale/timescaledb-ha:pg18.1-ts2.25.0';
  const databaseImage =
    tracearrEnabled && requestedDatabaseImage === 'pgvector/pgvector:pg18-trixie'
      ? 'timescale/timescaledb-ha:pg18.1-ts2.25.0'
      : requestedDatabaseImage;
  const databasePgdata = config.DATABASE_PGDATA || current.DATABASE_PGDATA || '/var/lib/postgresql/data';
  const requestedStackarrDatabaseUrl = isLegacyStackarrPostgresUrl(unredactedConfigValue('STACKARR_DATABASE_URL'))
    ? ''
    : unredactedConfigValue('STACKARR_DATABASE_URL');
  const currentStackarrDatabaseUrl = isLegacyStackarrPostgresUrl(current.STACKARR_DATABASE_URL)
    ? ''
    : current.STACKARR_DATABASE_URL;
  const requestedStackarrLogDatabaseUrl = isLegacyStackarrPostgresUrl(
    unredactedConfigValue('STACKARR_LOG_DATABASE_URL')
  )
    ? ''
    : unredactedConfigValue('STACKARR_LOG_DATABASE_URL');
  const currentStackarrLogDatabaseUrl = isLegacyStackarrPostgresUrl(current.STACKARR_LOG_DATABASE_URL)
    ? ''
    : current.STACKARR_LOG_DATABASE_URL;
  const requestedRommDbDriver =
    !config.ROMM_DB_DRIVER || ['mysql', 'mariadb'].includes(config.ROMM_DB_DRIVER)
      ? 'postgresql'
      : config.ROMM_DB_DRIVER;
  const currentRommDbDriver =
    !current.ROMM_DB_DRIVER || ['mysql', 'mariadb'].includes(current.ROMM_DB_DRIVER)
      ? 'postgresql'
      : current.ROMM_DB_DRIVER;
  const requestedRommDbHost =
    !config.ROMM_DB_HOST || ['romm-db', 'mysql', 'mariadb'].includes(config.ROMM_DB_HOST)
      ? 'database'
      : config.ROMM_DB_HOST;
  const currentRommDbHost =
    !current.ROMM_DB_HOST || ['romm-db', 'mysql', 'mariadb'].includes(current.ROMM_DB_HOST)
      ? 'database'
      : current.ROMM_DB_HOST;
  const requestedRommDbImage =
    config.ROMM_DB_IMAGE === 'mysql:8' ||
    config.ROMM_DB_IMAGE === 'mysql:latest' ||
    config.ROMM_DB_IMAGE?.startsWith('mariadb:')
      ? ''
      : config.ROMM_DB_IMAGE;
  const currentRommDbImage =
    current.ROMM_DB_IMAGE === 'mysql:8' ||
    current.ROMM_DB_IMAGE === 'mysql:latest' ||
    current.ROMM_DB_IMAGE?.startsWith('mariadb:')
      ? ''
      : current.ROMM_DB_IMAGE;
  const requestedImmichDbUser = config.IMMICH_DB_USERNAME || current.IMMICH_DB_USERNAME || 'immich';
  const next: StackarrEnv = {
    ...config,
    STACKARR_API_KEY:
      unredactedConfigValue('STACKARR_API_KEY') ||
      current.STACKARR_API_KEY?.trim() ||
      nodeCrypto.randomBytes(24).toString('hex'),
    STACKARR_SESSION_SECRET:
      unredactedConfigValue('STACKARR_SESSION_SECRET') ||
      current.STACKARR_SESSION_SECRET?.trim() ||
      nodeCrypto.randomBytes(32).toString('hex'),
    STACKARR_SESSION_VERSION: String(passwordChanged ? currentSessionVersion + 1 : currentSessionVersion),
    STACKARR_DATABASE_MODE: databaseMode,
    PASSWORD: unredactedConfigValue('PASSWORD') || current.PASSWORD || stackPassword,
    DATABASE_IMAGE: databaseImage,
    DATABASE_PGDATA: databasePgdata,
    DATABASE_SUPERUSER_PASSWORD: databasePassword,
    STACKARR_POSTGRES_MAIN_DATABASE:
      config.STACKARR_POSTGRES_MAIN_DATABASE ||
      config.STACKARR_POSTGRES_DATABASE ||
      current.STACKARR_POSTGRES_MAIN_DATABASE ||
      current.STACKARR_POSTGRES_DATABASE ||
      'stackarr-main',
    STACKARR_POSTGRES_LOG_DATABASE:
      config.STACKARR_POSTGRES_LOG_DATABASE || current.STACKARR_POSTGRES_LOG_DATABASE || 'stackarr-log',
    STACKARR_POSTGRES_USER: config.STACKARR_POSTGRES_USER || current.STACKARR_POSTGRES_USER || 'stackarr',
    STACKARR_POSTGRES_PASSWORD:
      unredactedConfigValue('STACKARR_POSTGRES_PASSWORD') || current.STACKARR_POSTGRES_PASSWORD || databasePassword,
    BOOKORBIT_POSTGRES_DATABASE:
      config.BOOKORBIT_POSTGRES_DATABASE || current.BOOKORBIT_POSTGRES_DATABASE || 'bookorbit',
    BOOKORBIT_POSTGRES_USER: config.BOOKORBIT_POSTGRES_USER || current.BOOKORBIT_POSTGRES_USER || 'bookorbit',
    BOOKORBIT_POSTGRES_PASSWORD:
      unredactedConfigValue('BOOKORBIT_POSTGRES_PASSWORD') || current.BOOKORBIT_POSTGRES_PASSWORD || databasePassword,
    IMMICH_DB_USERNAME: requestedImmichDbUser === 'postgres' ? 'immich' : requestedImmichDbUser,
    IMMICH_DB_DATABASE_NAME: config.IMMICH_DB_DATABASE_NAME || current.IMMICH_DB_DATABASE_NAME || 'immich',
    IMMICH_DB_PASSWORD:
      unredactedConfigValue('IMMICH_DB_PASSWORD') ||
      current.IMMICH_DB_PASSWORD ||
      (immichEnabled ? nodeCrypto.randomBytes(24).toString('hex') : ''),
    IMMICH_DB_VECTOR_EXTENSION: config.IMMICH_DB_VECTOR_EXTENSION || current.IMMICH_DB_VECTOR_EXTENSION || 'pgvector',
    GAMES_ROOT: config.GAMES_ROOT || current.GAMES_ROOT || `${config.MEDIA_ROOT || current.MEDIA_ROOT || ''}/Games`,
    ROMM_URL: config.ROMM_URL || current.ROMM_URL || 'http://127.0.0.1:7583',
    ROMM_BIND_IP: config.ROMM_BIND_IP || current.ROMM_BIND_IP || '127.0.0.1',
    ROMM_WEB_PORT: config.ROMM_WEB_PORT || current.ROMM_WEB_PORT || '7583',
    ROMM_CONTAINER_PORT: config.ROMM_CONTAINER_PORT || current.ROMM_CONTAINER_PORT || '8080',
    ROMM_LIBRARY_ROOT:
      config.ROMM_LIBRARY_ROOT || current.ROMM_LIBRARY_ROOT || config.GAMES_ROOT || current.GAMES_ROOT || '',
    ROMM_ASSETS_ROOT: config.ROMM_ASSETS_ROOT || current.ROMM_ASSETS_ROOT || '',
    ROMM_CONFIG_ROOT: config.ROMM_CONFIG_ROOT || current.ROMM_CONFIG_ROOT || '',
    ROMM_RESOURCES_ROOT: config.ROMM_RESOURCES_ROOT || current.ROMM_RESOURCES_ROOT || '',
    ROMM_REDIS_DATA_ROOT: config.ROMM_REDIS_DATA_ROOT || current.ROMM_REDIS_DATA_ROOT || '',
    ROMM_REDIS_HOST: config.ROMM_REDIS_HOST || current.ROMM_REDIS_HOST || 'redis',
    ROMM_REDIS_PORT: config.ROMM_REDIS_PORT || current.ROMM_REDIS_PORT || '6379',
    ROMM_DB_DATA_LOCATION: config.ROMM_DB_DATA_LOCATION || current.ROMM_DB_DATA_LOCATION || '',
    ROMM_DB_DRIVER: requestedRommDbDriver || currentRommDbDriver || 'postgresql',
    ROMM_DB_HOST: requestedRommDbHost || currentRommDbHost || 'database',
    ROMM_DB_PORT: config.ROMM_DB_PORT || current.ROMM_DB_PORT || '5432',
    ROMM_DB_IMAGE: requestedRommDbImage || currentRommDbImage || '',
    ROMM_DB_NAME: config.ROMM_DB_NAME || current.ROMM_DB_NAME || 'romm',
    ROMM_DB_USER: config.ROMM_DB_USER || current.ROMM_DB_USER || 'romm',
    ROMM_DB_PASSWORD:
      unredactedConfigValue('ROMM_DB_PASSWORD') ||
      current.ROMM_DB_PASSWORD ||
      (rommEnabled ? nodeCrypto.randomBytes(24).toString('hex') : ''),
    ROMM_DB_ROOT_PASSWORD: '',
    ROMM_DB_QUERY_JSON: config.ROMM_DB_QUERY_JSON || current.ROMM_DB_QUERY_JSON || '',
    ROMM_AUTH_SECRET_KEY:
      unredactedConfigValue('ROMM_AUTH_SECRET_KEY') ||
      current.ROMM_AUTH_SECRET_KEY ||
      (rommEnabled ? nodeCrypto.randomBytes(32).toString('hex') : ''),
    ROMM_AUTO_CONFIGURE: 'false',
    ROMM_ADMIN_USERNAME: '',
    ROMM_ADMIN_EMAIL: '',
    ROMM_ADMIN_PASSWORD: '',
    ROMM_IGDB_CLIENT_ID: config.ROMM_IGDB_CLIENT_ID || current.ROMM_IGDB_CLIENT_ID || '',
    ROMM_IGDB_CLIENT_SECRET: unredactedConfigValue('ROMM_IGDB_CLIENT_SECRET') || current.ROMM_IGDB_CLIENT_SECRET || '',
    ROMM_MOBYGAMES_API_KEY: unredactedConfigValue('ROMM_MOBYGAMES_API_KEY') || current.ROMM_MOBYGAMES_API_KEY || '',
    ROMM_SCREENSCRAPER_USER: config.ROMM_SCREENSCRAPER_USER || current.ROMM_SCREENSCRAPER_USER || '',
    ROMM_SCREENSCRAPER_PASSWORD:
      unredactedConfigValue('ROMM_SCREENSCRAPER_PASSWORD') || current.ROMM_SCREENSCRAPER_PASSWORD || '',
    ROMM_RETROACHIEVEMENTS_API_KEY:
      unredactedConfigValue('ROMM_RETROACHIEVEMENTS_API_KEY') || current.ROMM_RETROACHIEVEMENTS_API_KEY || '',
    ROMM_REFRESH_RETROACHIEVEMENTS_CACHE_DAYS:
      config.ROMM_REFRESH_RETROACHIEVEMENTS_CACHE_DAYS || current.ROMM_REFRESH_RETROACHIEVEMENTS_CACHE_DAYS || '30',
    ROMM_STEAMGRIDDB_API_KEY:
      unredactedConfigValue('ROMM_STEAMGRIDDB_API_KEY') || current.ROMM_STEAMGRIDDB_API_KEY || '',
    ROMM_HASHEOUS_API_ENABLED: config.ROMM_HASHEOUS_API_ENABLED || current.ROMM_HASHEOUS_API_ENABLED || 'true',
    ROMM_PLAYMATCH_API_ENABLED: config.ROMM_PLAYMATCH_API_ENABLED || current.ROMM_PLAYMATCH_API_ENABLED || 'false',
    ROMM_LAUNCHBOX_API_ENABLED: config.ROMM_LAUNCHBOX_API_ENABLED || current.ROMM_LAUNCHBOX_API_ENABLED || 'false',
    ROMM_FLASHPOINT_API_ENABLED: config.ROMM_FLASHPOINT_API_ENABLED || current.ROMM_FLASHPOINT_API_ENABLED || 'false',
    ROMM_HLTB_API_ENABLED: config.ROMM_HLTB_API_ENABLED || current.ROMM_HLTB_API_ENABLED || 'false',
    ROMM_TGDB_API_ENABLED: config.ROMM_TGDB_API_ENABLED || current.ROMM_TGDB_API_ENABLED || 'false',
    ROMM_ENABLE_SCHEDULED_UPDATE_LAUNCHBOX_METADATA:
      config.ROMM_ENABLE_SCHEDULED_UPDATE_LAUNCHBOX_METADATA ||
      current.ROMM_ENABLE_SCHEDULED_UPDATE_LAUNCHBOX_METADATA ||
      'false',
    ROMM_SCHEDULED_UPDATE_LAUNCHBOX_METADATA_CRON:
      config.ROMM_SCHEDULED_UPDATE_LAUNCHBOX_METADATA_CRON ||
      current.ROMM_SCHEDULED_UPDATE_LAUNCHBOX_METADATA_CRON ||
      '0 4 * * *',
    QUESTARR_URL: config.QUESTARR_URL || current.QUESTARR_URL || 'http://127.0.0.1:7584',
    QUESTARR_APP_URL: config.QUESTARR_APP_URL || current.QUESTARR_APP_URL || 'http://127.0.0.1:7584',
    QUESTARR_ALLOWED_ORIGINS:
      config.QUESTARR_ALLOWED_ORIGINS ||
      current.QUESTARR_ALLOWED_ORIGINS ||
      'http://127.0.0.1:7584,http://localhost:7584',
    QUESTARR_BIND_IP: config.QUESTARR_BIND_IP || current.QUESTARR_BIND_IP || '127.0.0.1',
    QUESTARR_WEB_PORT: config.QUESTARR_WEB_PORT || current.QUESTARR_WEB_PORT || '7584',
    QUESTARR_CONTAINER_PORT: config.QUESTARR_CONTAINER_PORT || current.QUESTARR_CONTAINER_PORT || '5000',
    QUESTARR_DATA_ROOT:
      config.QUESTARR_DATA_ROOT ||
      current.QUESTARR_DATA_ROOT ||
      `${config.CONFIG_ROOT || current.CONFIG_ROOT || ''}/questarr`,
    QUESTARR_LIBRARY_ROOT:
      config.QUESTARR_LIBRARY_ROOT ||
      current.QUESTARR_LIBRARY_ROOT ||
      config.ROMM_LIBRARY_ROOT ||
      current.ROMM_LIBRARY_ROOT ||
      config.GAMES_ROOT ||
      current.GAMES_ROOT ||
      '',
    QUESTARR_SQLITE_DB_PATH: config.QUESTARR_SQLITE_DB_PATH || current.QUESTARR_SQLITE_DB_PATH || '/app/data/sqlite.db',
    QUESTARR_JWT_SECRET:
      unredactedConfigValue('QUESTARR_JWT_SECRET') ||
      current.QUESTARR_JWT_SECRET ||
      (questarrEnabled ? nodeCrypto.randomBytes(32).toString('hex') : ''),
    QUESTARR_IGDB_CLIENT_ID:
      config.QUESTARR_IGDB_CLIENT_ID ||
      current.QUESTARR_IGDB_CLIENT_ID ||
      config.ROMM_IGDB_CLIENT_ID ||
      current.ROMM_IGDB_CLIENT_ID ||
      '',
    QUESTARR_IGDB_CLIENT_SECRET:
      unredactedConfigValue('QUESTARR_IGDB_CLIENT_SECRET') ||
      current.QUESTARR_IGDB_CLIENT_SECRET ||
      unredactedConfigValue('ROMM_IGDB_CLIENT_SECRET') ||
      current.ROMM_IGDB_CLIENT_SECRET ||
      '',
    QUESTARR_IMAGE: config.QUESTARR_IMAGE || current.QUESTARR_IMAGE || 'ghcr.io/doezer/questarr:latest',
    YOUTARR_URL: config.YOUTARR_URL || current.YOUTARR_URL || 'http://127.0.0.1:3087',
    YOUTARR_BIND_IP: config.YOUTARR_BIND_IP || current.YOUTARR_BIND_IP || '127.0.0.1',
    YOUTARR_WEB_PORT: config.YOUTARR_WEB_PORT || current.YOUTARR_WEB_PORT || '3087',
    YOUTARR_CONTAINER_PORT: config.YOUTARR_CONTAINER_PORT || current.YOUTARR_CONTAINER_PORT || '3011',
    YOUTARR_OUTPUT_ROOT:
      config.YOUTARR_OUTPUT_ROOT ||
      current.YOUTARR_OUTPUT_ROOT ||
      `${config.MEDIA_ROOT || current.MEDIA_ROOT || ''}/YouTube`,
    YOUTARR_CONFIG_ROOT:
      config.YOUTARR_CONFIG_ROOT ||
      current.YOUTARR_CONFIG_ROOT ||
      `${config.CONFIG_ROOT || current.CONFIG_ROOT || ''}/youtarr/config`,
    YOUTARR_JOBS_ROOT:
      config.YOUTARR_JOBS_ROOT ||
      current.YOUTARR_JOBS_ROOT ||
      `${config.CONFIG_ROOT || current.CONFIG_ROOT || ''}/youtarr/jobs`,
    YOUTARR_IMAGES_ROOT:
      config.YOUTARR_IMAGES_ROOT ||
      current.YOUTARR_IMAGES_ROOT ||
      `${config.CONFIG_ROOT || current.CONFIG_ROOT || ''}/youtarr/images`,
    YOUTARR_DB_HOST: config.YOUTARR_DB_HOST || current.YOUTARR_DB_HOST || 'youtarr-db',
    YOUTARR_DB_PORT: config.YOUTARR_DB_PORT || current.YOUTARR_DB_PORT || '3306',
    YOUTARR_DB_NAME: config.YOUTARR_DB_NAME || current.YOUTARR_DB_NAME || 'youtarr',
    YOUTARR_DB_USER: config.YOUTARR_DB_USER || current.YOUTARR_DB_USER || 'youtarr',
    YOUTARR_DB_PASSWORD:
      unredactedConfigValue('YOUTARR_DB_PASSWORD') ||
      current.YOUTARR_DB_PASSWORD ||
      (youtarrEnabled ? nodeCrypto.randomBytes(24).toString('hex') : ''),
    YOUTARR_DB_ROOT_PASSWORD:
      unredactedConfigValue('YOUTARR_DB_ROOT_PASSWORD') ||
      current.YOUTARR_DB_ROOT_PASSWORD ||
      (youtarrEnabled ? nodeCrypto.randomBytes(24).toString('hex') : ''),
    YOUTARR_LOGIN_ENABLED: config.YOUTARR_LOGIN_ENABLED || current.YOUTARR_LOGIN_ENABLED || 'true',
    YOUTARR_ADMIN_USERNAME:
      (config.YOUTARR_ADMIN_USERNAME && config.YOUTARR_ADMIN_USERNAME !== current.YOUTARR_ADMIN_USERNAME
        ? config.YOUTARR_ADMIN_USERNAME
        : '') ||
      (usernameChanged ? requestedStackUsername : '') ||
      current.YOUTARR_ADMIN_USERNAME ||
      current.USERNAME ||
      'admin',
    YOUTARR_ADMIN_PASSWORD:
      unredactedConfigValue('YOUTARR_ADMIN_PASSWORD') ||
      (passwordChanged ? stackPassword : '') ||
      current.YOUTARR_ADMIN_PASSWORD ||
      (youtarrEnabled ? stackPassword : ''),
    YOUTARR_TRUST_PROXY: config.YOUTARR_TRUST_PROXY || current.YOUTARR_TRUST_PROXY || 'false',
    YOUTARR_LOG_LEVEL: config.YOUTARR_LOG_LEVEL || current.YOUTARR_LOG_LEVEL || 'info',
    YOUTARR_PLEX_URL: config.YOUTARR_PLEX_URL ?? current.YOUTARR_PLEX_URL ?? '',
    YOUTARR_API_KEY: unredactedConfigValue('YOUTARR_API_KEY') || current.YOUTARR_API_KEY || '',
    YOUTARR_IMAGE: config.YOUTARR_IMAGE || current.YOUTARR_IMAGE || 'dialmaster/youtarr:latest',
    YOUTARR_DB_IMAGE: config.YOUTARR_DB_IMAGE || current.YOUTARR_DB_IMAGE || 'mariadb:10.11',
    SEERR_DB_TYPE: config.SEERR_DB_TYPE || current.SEERR_DB_TYPE || 'postgres',
    SEERR_POSTGRES_DATABASE: config.SEERR_POSTGRES_DATABASE || current.SEERR_POSTGRES_DATABASE || 'seerr',
    SEERR_POSTGRES_USER: config.SEERR_POSTGRES_USER || current.SEERR_POSTGRES_USER || 'seerr',
    SEERR_POSTGRES_PASSWORD:
      unredactedConfigValue('SEERR_POSTGRES_PASSWORD') || current.SEERR_POSTGRES_PASSWORD || databasePassword,
    PULSARR_POSTGRES_DATABASE: config.PULSARR_POSTGRES_DATABASE || current.PULSARR_POSTGRES_DATABASE || 'pulsarr',
    PULSARR_POSTGRES_USER: config.PULSARR_POSTGRES_USER || current.PULSARR_POSTGRES_USER || 'pulsarr',
    PULSARR_POSTGRES_PASSWORD:
      unredactedConfigValue('PULSARR_POSTGRES_PASSWORD') || current.PULSARR_POSTGRES_PASSWORD || databasePassword,
    TRACEARR_POSTGRES_DATABASE: config.TRACEARR_POSTGRES_DATABASE || current.TRACEARR_POSTGRES_DATABASE || 'tracearr',
    TRACEARR_POSTGRES_USER: config.TRACEARR_POSTGRES_USER || current.TRACEARR_POSTGRES_USER || 'tracearr',
    TRACEARR_POSTGRES_PASSWORD:
      unredactedConfigValue('TRACEARR_POSTGRES_PASSWORD') ||
      current.TRACEARR_POSTGRES_PASSWORD ||
      unredactedConfigValue('TRACEARR_DB_PASSWORD') ||
      current.TRACEARR_DB_PASSWORD ||
      databasePassword,
    PULSARR_DB_TYPE: postgresMode ? 'postgres' : config.PULSARR_DB_TYPE || current.PULSARR_DB_TYPE || 'sqlite',
    PULSARR_DB_PATH: config.PULSARR_DB_PATH || current.PULSARR_DB_PATH || '/app/data/db/pulsarr.db',
    PULSARR_DB_HOST: postgresMode ? 'database' : '',
    PULSARR_DB_PORT: '5432',
    PULSARR_DB_NAME: postgresMode ? 'pulsarr' : '',
    PULSARR_DB_USER: postgresMode ? 'pulsarr' : '',
    PULSARR_DB_PASSWORD: postgresMode
      ? unredactedConfigValue('PULSARR_POSTGRES_PASSWORD') || current.PULSARR_POSTGRES_PASSWORD || databasePassword
      : '',
    BAZARR_POSTGRES_ENABLED: postgresMode ? 'true' : 'false',
    BAZARR_POSTGRES_HOST: postgresMode ? 'database' : '',
    BAZARR_POSTGRES_PORT: postgresMode ? '5432' : '',
    BAZARR_POSTGRES_DATABASE: config.BAZARR_POSTGRES_DATABASE || current.BAZARR_POSTGRES_DATABASE || 'bazarr',
    BAZARR_POSTGRES_USER: config.BAZARR_POSTGRES_USER || current.BAZARR_POSTGRES_USER || 'bazarr',
    BAZARR_POSTGRES_PASSWORD:
      unredactedConfigValue('BAZARR_POSTGRES_PASSWORD') || current.BAZARR_POSTGRES_PASSWORD || databasePassword,
    PROWLARR_POSTGRES_HOST: postgresMode ? 'database' : '',
    PROWLARR_POSTGRES_PORT: postgresMode ? '5432' : '',
    PROWLARR_POSTGRES_MAIN_DATABASE:
      config.PROWLARR_POSTGRES_MAIN_DATABASE || current.PROWLARR_POSTGRES_MAIN_DATABASE || 'prowlarr-main',
    PROWLARR_POSTGRES_LOG_DATABASE:
      config.PROWLARR_POSTGRES_LOG_DATABASE || current.PROWLARR_POSTGRES_LOG_DATABASE || 'prowlarr-log',
    PROWLARR_POSTGRES_USER: config.PROWLARR_POSTGRES_USER || current.PROWLARR_POSTGRES_USER || 'prowlarr',
    PROWLARR_POSTGRES_PASSWORD:
      unredactedConfigValue('PROWLARR_POSTGRES_PASSWORD') || current.PROWLARR_POSTGRES_PASSWORD || databasePassword,
    RADARR_POSTGRES_HOST: postgresMode ? 'database' : '',
    RADARR_POSTGRES_PORT: postgresMode ? '5432' : '',
    RADARR_POSTGRES_MAIN_DATABASE:
      config.RADARR_POSTGRES_MAIN_DATABASE || current.RADARR_POSTGRES_MAIN_DATABASE || 'radarr-main',
    RADARR_POSTGRES_LOG_DATABASE:
      config.RADARR_POSTGRES_LOG_DATABASE || current.RADARR_POSTGRES_LOG_DATABASE || 'radarr-log',
    RADARR_POSTGRES_USER: config.RADARR_POSTGRES_USER || current.RADARR_POSTGRES_USER || 'radarr',
    RADARR_POSTGRES_PASSWORD:
      unredactedConfigValue('RADARR_POSTGRES_PASSWORD') || current.RADARR_POSTGRES_PASSWORD || databasePassword,
    RADARR4K_POSTGRES_HOST: postgresMode ? 'database' : '',
    RADARR4K_POSTGRES_PORT: postgresMode ? '5432' : '',
    RADARR4K_POSTGRES_MAIN_DATABASE:
      config.RADARR4K_POSTGRES_MAIN_DATABASE || current.RADARR4K_POSTGRES_MAIN_DATABASE || 'radarr4k-main',
    RADARR4K_POSTGRES_LOG_DATABASE:
      config.RADARR4K_POSTGRES_LOG_DATABASE || current.RADARR4K_POSTGRES_LOG_DATABASE || 'radarr4k-log',
    RADARR4K_POSTGRES_USER: config.RADARR4K_POSTGRES_USER || current.RADARR4K_POSTGRES_USER || 'radarr4k',
    RADARR4K_POSTGRES_PASSWORD:
      unredactedConfigValue('RADARR4K_POSTGRES_PASSWORD') || current.RADARR4K_POSTGRES_PASSWORD || databasePassword,
    SONARR_POSTGRES_HOST: postgresMode ? 'database' : '',
    SONARR_POSTGRES_PORT: postgresMode ? '5432' : '',
    SONARR_POSTGRES_MAIN_DATABASE:
      config.SONARR_POSTGRES_MAIN_DATABASE || current.SONARR_POSTGRES_MAIN_DATABASE || 'sonarr-main',
    SONARR_POSTGRES_LOG_DATABASE:
      config.SONARR_POSTGRES_LOG_DATABASE || current.SONARR_POSTGRES_LOG_DATABASE || 'sonarr-log',
    SONARR_POSTGRES_USER: config.SONARR_POSTGRES_USER || current.SONARR_POSTGRES_USER || 'sonarr',
    SONARR_POSTGRES_PASSWORD:
      unredactedConfigValue('SONARR_POSTGRES_PASSWORD') || current.SONARR_POSTGRES_PASSWORD || databasePassword,
    SONARR4K_POSTGRES_HOST: postgresMode ? 'database' : '',
    SONARR4K_POSTGRES_PORT: postgresMode ? '5432' : '',
    SONARR4K_POSTGRES_MAIN_DATABASE:
      config.SONARR4K_POSTGRES_MAIN_DATABASE || current.SONARR4K_POSTGRES_MAIN_DATABASE || 'sonarr4k-main',
    SONARR4K_POSTGRES_LOG_DATABASE:
      config.SONARR4K_POSTGRES_LOG_DATABASE || current.SONARR4K_POSTGRES_LOG_DATABASE || 'sonarr4k-log',
    SONARR4K_POSTGRES_USER: config.SONARR4K_POSTGRES_USER || current.SONARR4K_POSTGRES_USER || 'sonarr4k',
    SONARR4K_POSTGRES_PASSWORD:
      unredactedConfigValue('SONARR4K_POSTGRES_PASSWORD') || current.SONARR4K_POSTGRES_PASSWORD || databasePassword,
    LIDARR_POSTGRES_HOST: postgresMode ? 'database' : '',
    LIDARR_POSTGRES_PORT: postgresMode ? '5432' : '',
    LIDARR_POSTGRES_MAIN_DATABASE:
      config.LIDARR_POSTGRES_MAIN_DATABASE || current.LIDARR_POSTGRES_MAIN_DATABASE || 'lidarr-main',
    LIDARR_POSTGRES_LOG_DATABASE:
      config.LIDARR_POSTGRES_LOG_DATABASE || current.LIDARR_POSTGRES_LOG_DATABASE || 'lidarr-log',
    LIDARR_POSTGRES_USER: config.LIDARR_POSTGRES_USER || current.LIDARR_POSTGRES_USER || 'lidarr',
    LIDARR_POSTGRES_PASSWORD:
      unredactedConfigValue('LIDARR_POSTGRES_PASSWORD') || current.LIDARR_POSTGRES_PASSWORD || databasePassword
  };

  for (const key of accessPasswordKeys) {
    next[key] = unredactedConfigValue(key) || (passwordChanged ? stackPassword : '') || current[key] || stackPassword;
  }

  next.TRACEARR_AUTO_CONFIGURE = config.TRACEARR_AUTO_CONFIGURE || current.TRACEARR_AUTO_CONFIGURE || 'true';
  next.TRACEARR_ADMIN_USERNAME =
    (config.TRACEARR_ADMIN_USERNAME && config.TRACEARR_ADMIN_USERNAME !== current.TRACEARR_ADMIN_USERNAME
      ? config.TRACEARR_ADMIN_USERNAME
      : '') ||
    (usernameChanged ? requestedStackUsername : '') ||
    current.TRACEARR_ADMIN_USERNAME ||
    next.USERNAME ||
    'stackarr';
  next.TRACEARR_ADMIN_EMAIL = config.TRACEARR_ADMIN_EMAIL || current.TRACEARR_ADMIN_EMAIL || next.USER_EMAIL || '';
  next.TRACEARR_ADMIN_PASSWORD =
    unredactedConfigValue('TRACEARR_ADMIN_PASSWORD') ||
    (passwordChanged ? next.PASSWORD : '') ||
    current.TRACEARR_ADMIN_PASSWORD ||
    next.PASSWORD ||
    '';
  next.TRACEARR_CLAIM_CODE = unredactedConfigValue('TRACEARR_CLAIM_CODE') || current.TRACEARR_CLAIM_CODE || '';

  next.STACKARR_POSTGRES_DATABASE = next.STACKARR_POSTGRES_MAIN_DATABASE;

  const generatedStackarrDatabaseUrl = buildPostgresUrl(
    next.STACKARR_POSTGRES_USER ?? 'stackarr',
    next.STACKARR_POSTGRES_PASSWORD ?? databasePassword,
    next.STACKARR_POSTGRES_DATABASE ?? 'stackarr-main'
  );
  const generatedStackarrLogDatabaseUrl = buildPostgresUrl(
    next.STACKARR_POSTGRES_USER ?? 'stackarr',
    next.STACKARR_POSTGRES_PASSWORD ?? databasePassword,
    next.STACKARR_POSTGRES_LOG_DATABASE ?? 'stackarr-log'
  );

  next.STACKARR_DATABASE_URL = postgresMode
    ? preserveCustomStackarrDatabaseUrl(
        requestedStackarrDatabaseUrl || currentStackarrDatabaseUrl,
        current,
        next,
        'main'
      )
      ? requestedStackarrDatabaseUrl || currentStackarrDatabaseUrl
      : generatedStackarrDatabaseUrl
    : '';
  next.STACKARR_LOG_DATABASE_URL = postgresMode
    ? preserveCustomStackarrDatabaseUrl(
        requestedStackarrLogDatabaseUrl || currentStackarrLogDatabaseUrl,
        current,
        next,
        'log'
      )
      ? requestedStackarrLogDatabaseUrl || currentStackarrLogDatabaseUrl
      : generatedStackarrLogDatabaseUrl
    : '';
  next.BOOKORBIT_DATABASE_URL = `postgres://${encodeURIComponent(next.BOOKORBIT_POSTGRES_USER ?? 'bookorbit')}:${encodeURIComponent(next.BOOKORBIT_POSTGRES_PASSWORD ?? databasePassword)}@database:5432/${encodeURIComponent(next.BOOKORBIT_POSTGRES_DATABASE ?? 'bookorbit')}`;

  if (tracearrEnabled) {
    next.TRACEARR_DB_PASSWORD =
      unredactedConfigValue('TRACEARR_DB_PASSWORD') || current.TRACEARR_DB_PASSWORD || databasePassword;
    next.TRACEARR_POSTGRES_PASSWORD =
      unredactedConfigValue('TRACEARR_POSTGRES_PASSWORD') ||
      current.TRACEARR_POSTGRES_PASSWORD ||
      next.TRACEARR_DB_PASSWORD;
    const requestedTracearrDatabaseUrl = unredactedConfigValue('TRACEARR_DATABASE_URL');
    const tracearrDatabaseUrl = requestedTracearrDatabaseUrl || current.TRACEARR_DATABASE_URL;
    next.TRACEARR_DATABASE_URL =
      (!requestedTracearrDatabaseUrl || requestedTracearrDatabaseUrl === current.TRACEARR_DATABASE_URL) &&
      isManagedTracearrPostgresUrl(current.TRACEARR_DATABASE_URL, current)
        ? buildPostgresUrl(
            next.TRACEARR_POSTGRES_USER || 'tracearr',
            next.TRACEARR_POSTGRES_PASSWORD,
            next.TRACEARR_POSTGRES_DATABASE || 'tracearr'
          )
        : tracearrDatabaseUrl;
    next.TRACEARR_JWT_SECRET =
      unredactedConfigValue('TRACEARR_JWT_SECRET') ||
      current.TRACEARR_JWT_SECRET ||
      nodeCrypto.randomBytes(32).toString('hex');
    next.TRACEARR_COOKIE_SECRET =
      unredactedConfigValue('TRACEARR_COOKIE_SECRET') ||
      current.TRACEARR_COOKIE_SECRET ||
      nodeCrypto.randomBytes(32).toString('hex');
  }

  if (rommEnabled) {
    next.ROMM_DB_PASSWORD =
      unredactedConfigValue('ROMM_DB_PASSWORD') ||
      current.ROMM_DB_PASSWORD ||
      nodeCrypto.randomBytes(24).toString('hex');
    next.ROMM_AUTH_SECRET_KEY =
      unredactedConfigValue('ROMM_AUTH_SECRET_KEY') ||
      current.ROMM_AUTH_SECRET_KEY ||
      nodeCrypto.randomBytes(32).toString('hex');
    next.ROMM_ADMIN_USERNAME = '';
    next.ROMM_ADMIN_EMAIL = '';
    next.ROMM_ADMIN_PASSWORD = '';
  }

  if (String(config.ENABLE_BOOKORBIT ?? '').toLowerCase() !== 'true') {
    return next;
  }

  return {
    ...next,
    BOOKORBIT_JWT_SECRET:
      unredactedConfigValue('BOOKORBIT_JWT_SECRET') ||
      current.BOOKORBIT_JWT_SECRET ||
      nodeCrypto.randomBytes(32).toString('hex'),
    BOOKORBIT_SETUP_TOKEN:
      unredactedConfigValue('BOOKORBIT_SETUP_TOKEN') ||
      current.BOOKORBIT_SETUP_TOKEN ||
      unredactedConfigValue('PASSWORD') ||
      current.PASSWORD ||
      nodeCrypto.randomBytes(32).toString('hex'),
    BOOKORBIT_CONTAINER_PORT: config.BOOKORBIT_CONTAINER_PORT || current.BOOKORBIT_CONTAINER_PORT || '7582'
  };

  function unredactedConfigValue(key: keyof StackarrEnv) {
    const value = config[key];

    if (!value || value === safeCurrent[key]) {
      return '';
    }

    return value;
  }
}

function normalizedSessionVersion(value: string | undefined) {
  const version = Number(value);
  return Number.isSafeInteger(version) && version > 0 ? version : 1;
}

function normalizeDatabaseMode(value: string | undefined) {
  return ['postgres', 'postgresql', 'pg'].includes(String(value ?? '').toLowerCase()) ? 'postgres' : 'app-default';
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

function buildPostgresUrl(user: string, password: string, database: string) {
  return `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@database:5432/${encodeURIComponent(database)}`;
}

function preserveCustomStackarrDatabaseUrl(
  value: string | undefined,
  current: StackarrEnv,
  next: StackarrEnv,
  target: 'main' | 'log'
) {
  if (!value || isLegacyStackarrPostgresUrl(value)) {
    return false;
  }

  try {
    const url = new URL(value);
    const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
    const managedUsers = new Set([
      current.STACKARR_POSTGRES_USER || 'stackarr',
      next.STACKARR_POSTGRES_USER || 'stackarr'
    ]);
    const managedDatabases = new Set(
      target === 'main'
        ? [
            current.STACKARR_POSTGRES_DATABASE || current.STACKARR_POSTGRES_MAIN_DATABASE || 'stackarr-main',
            current.STACKARR_POSTGRES_MAIN_DATABASE || current.STACKARR_POSTGRES_DATABASE || 'stackarr-main',
            next.STACKARR_POSTGRES_DATABASE || next.STACKARR_POSTGRES_MAIN_DATABASE || 'stackarr-main',
            next.STACKARR_POSTGRES_MAIN_DATABASE || next.STACKARR_POSTGRES_DATABASE || 'stackarr-main'
          ]
        : [
            current.STACKARR_POSTGRES_LOG_DATABASE || 'stackarr-log',
            next.STACKARR_POSTGRES_LOG_DATABASE || 'stackarr-log'
          ]
    );

    return !(
      ['postgres:', 'postgresql:'].includes(url.protocol) &&
      url.hostname === 'database' &&
      (!url.port || url.port === '5432') &&
      managedUsers.has(decodeURIComponent(url.username)) &&
      managedDatabases.has(database)
    );
  } catch {
    return true;
  }
}

function validateCurrentPasswordForProtectedConfigChange(
  config: StackarrEnv,
  current: StackarrEnv,
  currentPassword: unknown
) {
  if (!protectedEnvConfigChanged(config, current)) {
    return undefined;
  }

  if (!current.PASSWORD) {
    return undefined;
  }

  if (typeof currentPassword !== 'string' || !currentPassword) {
    return 'Current admin password is required to change protected account or secret fields.';
  }

  if (!constantTimeStringEqual(currentPassword, current.PASSWORD)) {
    return 'Current admin password is incorrect.';
  }

  return undefined;
}

function constantTimeStringEqual(left: string, right: string) {
  const leftHash = nodeCrypto.createHash('sha256').update(left).digest();
  const rightHash = nodeCrypto.createHash('sha256').update(right).digest();

  return nodeCrypto.timingSafeEqual(leftHash, rightHash);
}

function validatePortableConfigPasswords(config: StackarrEnv, current: StackarrEnv) {
  const redactedCurrent = redactEnv(current);

  for (const [key, value] of Object.entries(config)) {
    if (!isPortablePasswordConfigKey(key) || !value || value === redactedCurrent[key]) {
      continue;
    }

    const error = portablePasswordValidationError(String(value), humanizePasswordKey(key));
    if (error) {
      return error;
    }
  }

  return undefined;
}

function validateConfigUsernames(config: StackarrEnv, current: StackarrEnv) {
  for (const [key, value] of Object.entries(config)) {
    if (!isUsernameConfigKey(key) || value === current[key]) {
      continue;
    }

    if (key !== 'USERNAME' && !String(value ?? '')) {
      continue;
    }

    const error = accountUsernameValidationError(String(value ?? ''), humanizeUsernameKey(key));
    if (error) {
      return error;
    }
  }

  return undefined;
}

function isUsernameConfigKey(key: string) {
  return key === 'USERNAME' || key.endsWith('_USERNAME') || key.endsWith('_USER');
}

function humanizeUsernameKey(key: string) {
  return key === 'USERNAME'
    ? 'Global username'
    : key
        .toLowerCase()
        .split('_')
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(' ');
}

function isPortablePasswordConfigKey(key: string) {
  return key === 'PASSWORD' || key.endsWith('_PASSWORD');
}

function humanizePasswordKey(key: string) {
  if (key === 'PASSWORD') {
    return 'Global password';
  }

  return key
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}
