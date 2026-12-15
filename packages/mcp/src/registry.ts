import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  addCloudflareAccessEmailAction,
  addMagnetAction,
  addMovieAction,
  addReleaseToDownloaderAction,
  addSeriesAction,
  addTorrentUrlAction,
  administerNativeAppAction,
  applySafeFixAction,
  approveRequestAction,
  auditFinished,
  auditStarted,
  cancelStreamripJobAction,
  checkServiceDatabasesAction,
  configureLidarrManualLibraryAction,
  createMcpConnectionPolicyAction,
  createRequestAction,
  DangerousActionError,
  declineRequestAction,
  deleteRoutineAction,
  diagnoseServiceAction,
  downloadLidarrAlbumWithStreamripAction,
  ensureAgregarrCollectionPresetAction,
  executeAuditedInstanceMutation,
  executeInstanceOperation,
  getAgregarrCollectionAction,
  getAgregarrHomeOrderAction,
  getAgregarrOverviewAction,
  getArrQueueAction,
  getBackupStatusAction,
  getCloudflareAccessAction,
  getCloudflareRoutesAction,
  getCommonIssuesAction,
  getDiskUsageAction,
  getDockerOverviewAction,
  getDownloadHistoryAction,
  getDownloadQueueAction,
  getEnabledMcpServiceNames,
  getEpisodeDownloadProvenanceAction,
  getFileFlowsStatusAction,
  getHealthReportAction,
  getIndexerStatusAction,
  getLidarrLibraryStatusAction,
  getMcpConnectionKit,
  getMcpProfileDescription,
  getMcpServiceSelection,
  getMcpToolCatalog,
  getMediaServerSetupProfileAction,
  getMissingEpisodesAction,
  getMovieDownloadProvenanceAction,
  getMovieStatusAction,
  getNativeAppCapabilitiesAction,
  getPlexLibrariesAction,
  getPlexServerStatusAction,
  getPlexSessionsAction,
  getPlexWatchSummaryAction,
  getPostgresBackupStatusAction,
  getPulsarrUserDiagnosticsAction,
  getQuestarrDownloadsAction,
  getRecentlyAddedAction,
  getRecentlyWatchedAction,
  getRequestStatusAction,
  getRequestsAction,
  getRommMetadataProvidersAction,
  getRoutinesAction,
  getSeriesStatusAction,
  getServiceConfigAction,
  getServiceStatusAction,
  getStackConfigSummaryAction,
  getStalledDownloadsAction,
  getStreamripConfigAction,
  getSystemStatusAction,
  getTdarrStatusAction,
  getTelemetryStatusAction,
  getWantedMoviesAction,
  getYoutarrHealthAction,
  getYoutarrVideosAction,
  InstanceActionError,
  instanceAuditEvidence,
  instanceOperations,
  listAgentActivityRecords,
  listBackupsAction,
  listLidarrStreamripAlbumsAction,
  listMcpConnectionPoliciesAction,
  listPulsarrUsersAction,
  listQuestarrRommImportMappingsAction,
  listServiceConfigsAction,
  listServicesAction,
  listStreamripJobsAction,
  listTdarrLibrariesAction,
  listTdarrNodesAction,
  type McpProfile,
  manageDockerResourceAction,
  manageNativeAppAction,
  migrateCurrentStackAction,
  monitorMovieAction,
  monitorSeriesAction,
  pauseDownloadAction,
  pauseTdarrNodeAction,
  prepareLidarrStreamripAlbumAction,
  previewTelemetryPayloadAction,
  queueStackarrCommandAction,
  queueYoutarrDownloadAction,
  readEnv,
  readNativeAppAction,
  readTasks,
  reconcileQuestarrRommImportsAction,
  redactSecrets,
  refreshArrItemAction,
  refreshPlexMetadataAction,
  registerQuestarrRommGameAction,
  removeDownloadAction,
  requestQuestarrGameAction,
  resolveMcpGroups,
  resolveMcpProfile,
  restoreBackupAction,
  restoreServiceDatabaseFromBackupAction,
  resumeDownloadAction,
  rotateMcpConnectionPolicyTokenAction,
  runAgregarrJobAction,
  runBackupWorkflowAction,
  runDoctorAction,
  runPermissionsAuditAction,
  runPermissionsFixAction,
  runRoutineAction,
  runUpdateAction,
  saveRoutineAction,
  scanPlexLibraryAction,
  searchMovieAction,
  searchQuestarrGamesAction,
  searchQuestarrReleasesAction,
  searchReleasesAction,
  searchSeriesAction,
  sendTelemetryAction,
  setDownloadPriorityAction,
  setPulsarrUserQuotasAction,
  setPulsarrUserSyncAction,
  setupMediaServerAction,
  startQuestarrDownloadAction,
  startStackAction,
  startStreamripDownloadAction,
  startStreamripSearchDownloadAction,
  stopStackAction,
  syncAgregarrCollectionAction,
  syncAgregarrCollectionGroupAction,
  syncRommOwnedGamesAction,
  type ToolCatalogEntry,
  type ToolCategory,
  testArrToDownloaderAction,
  testIndexersAction,
  testPlexIdentityAction,
  testProwlarrToArrAction,
  testSeerrToArrAction,
  testServiceApiAction,
  testServiceConnectivityAction,
  testStreamripAction,
  triggerArrSearchAction,
  unmonitorMovieAction,
  unmonitorSeriesAction,
  updateAgregarrCollectionGroupAction,
  updateCloudflareAccessAction,
  updateCloudflareRoutesAction,
  updateLidarrMusicMountAction,
  updateMcpConnectionPolicyAction,
  updateStreamripConfigAction,
  updateTelemetryConfigAction,
  validateBackupAction,
  validateSqliteDbAction
} from '@stackarr/core';
import { privacyStatus } from '@stackarr/core/privacy';
import { z } from 'zod';
import {
  discoverConfigurationAction,
  getNativeDatabaseGuidanceAction,
  previewServiceConfigurationAction,
  previewStackConfigurationAction,
  readConfigurationAction,
  updateSafeServiceConfigurationAction,
  updateSafeStackConfigurationAction
} from './configurationControl';
import { serializeError } from './errors';
import { jsonContent } from './format';
import { getWarpVpnSetupStatus } from './tools/warpVpn';

type Handler = (input: any) => Promise<unknown> | unknown;
type ToolDef = {
  name: string;
  description: string;
  shape: z.ZodRawShape;
  strictInput?: z.ZodObject<z.ZodRawShape>;
  localOnly?: boolean;
  handler: Handler;
};
const empty = {};
const draftId = z.string().uuid();
const service = { service: z.string() };
const dangerous = { reason: z.string().optional() };
const downloader = { downloader: z.enum(['transmission', 'qbittorrent']).optional() };
const seriesInstance = z.enum(['sonarr', 'sonarr4k']);
const movieInstance = z.enum(['radarr', 'radarr4k']);
const arrInstance = z.enum(['sonarr', 'sonarr4k', 'radarr', 'radarr4k']);
const nativeApp = z.enum([
  'jellyfin',
  'immich',
  'pulsarr',
  'maintainerr',
  'tracearr',
  'romm',
  'bookorbit',
  'bazarr',
  'lidarr',
  'tinymediamanager',
  'recyclarr',
  'flaresolverr',
  'tidarr'
]);
const nativeAppOperation = {
  app: nativeApp,
  operation: z.string().min(1).max(80),
  libraryId: z.string().max(128).optional(),
  itemId: z.string().max(128).optional(),
  taskId: z.string().max(100).optional(),
  sessionId: z.string().max(64).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  days: z.number().int().min(1).max(365).optional(),
  scope: z.enum(['all', 'radarr', 'sonarr']).optional()
};
const pulsarrQuota = z
  .object({
    enabled: z.boolean(),
    quotaType: z.enum(['daily', 'weekly_rolling', 'monthly']).optional(),
    quotaLimit: z.number().int().min(1).max(1000).optional(),
    bypassApproval: z.boolean().optional(),
    watchlistCap: z.number().int().min(1).max(1000).nullable().optional()
  })
  .superRefine((value, context) => {
    if (!value.enabled) return;
    if (!value.quotaType) context.addIssue({ code: 'custom', path: ['quotaType'], message: 'Required when enabled.' });
    if (value.quotaLimit === undefined)
      context.addIssue({ code: 'custom', path: ['quotaLimit'], message: 'Required when enabled.' });
  });
const routineStep = z.object({
  kind: z.enum(['read_app', 'manage_app']),
  app: nativeApp,
  operation: z.string().min(1),
  libraryId: z.string().optional()
});

const tools: ToolDef[] = [
  {
    name: 'stackarr_list_app_definitions',
    description: 'List canonical app definitions; not installed apps.',
    shape: empty,
    strictInput: z.strictObject(empty),
    handler: () => executeInstanceOperation('catalog')
  },
  {
    name: 'stackarr_list_instance_drafts',
    description: 'List draft instance metadata.',
    shape: { limit: z.number().int().min(1).max(100).optional(), cursor: draftId.optional() },
    strictInput: z.strictObject({ limit: z.number().int().min(1).max(100).optional(), cursor: draftId.optional() }),
    handler: (input) => executeInstanceOperation('list', input)
  },
  {
    name: 'stackarr_create_instance_draft',
    description: 'Create a draft metadata record, without installing an app.',
    shape: { definitionId: z.string(), displayName: z.string(), ownership: z.enum(['managed', 'external', 'native']) },
    strictInput: z.strictObject({
      definitionId: z.string(),
      displayName: z.string(),
      ownership: z.enum(['managed', 'external', 'native'])
    }),
    handler: (input) => executeInstanceOperation('create', input)
  },
  {
    name: 'stackarr_rename_instance_draft',
    description: 'Rename draft metadata only.',
    shape: { id: draftId, displayName: z.string() },
    strictInput: z.strictObject({ id: draftId, displayName: z.string() }),
    handler: (input) => executeInstanceOperation('rename', input)
  },
  {
    name: 'stackarr_remove_instance_draft',
    description: 'Remove a draft metadata record only; no runtime deletion.',
    shape: { id: draftId },
    strictInput: z.strictObject({ id: draftId }),
    handler: (input) => executeInstanceOperation('remove', input)
  },
  {
    name: 'stackarr_list_instance_connections',
    description: 'List incident draft downloader connections with a bounded cursor.',
    shape: { instanceId: draftId, limit: z.number().int().min(1).max(100).optional(), cursor: z.string().optional() },
    strictInput: z.strictObject({
      instanceId: draftId,
      limit: z.number().int().min(1).max(100).optional(),
      cursor: z.string().optional()
    }),
    handler: (input) => executeInstanceOperation('connections', input)
  },
  {
    name: 'stackarr_connect_instance_drafts',
    description: 'Connect a draft Arr instance to an optional draft downloader.',
    shape: { sourceId: draftId, targetId: draftId, kind: z.literal('download-client') },
    strictInput: z.strictObject({ sourceId: draftId, targetId: draftId, kind: z.literal('download-client') }),
    handler: (input) => executeInstanceOperation('connect', input)
  },
  {
    name: 'stackarr_disconnect_instance_drafts',
    description: 'Disconnect one optional draft downloader edge.',
    shape: { sourceId: draftId, targetId: draftId, kind: z.literal('download-client') },
    strictInput: z.strictObject({ sourceId: draftId, targetId: draftId, kind: z.literal('download-client') }),
    handler: (input) => executeInstanceOperation('disconnect', input)
  },
  {
    name: 'stackarr_get_setup_profile',
    description: 'Get opinionated setup questions/defaults and browser port.',
    shape: empty,
    handler: getMediaServerSetupProfileAction
  },
  {
    name: 'stackarr_get_mcp_control_plane',
    description: 'Get the active MCP profile, approval mode, enabled services, and grouped tool catalog.',
    shape: empty,
    handler: (input) =>
      getRegisteredControlPlaneSummary(input.__stackarrCallerProfile, { groups: input.__stackarrGroups })
  },
  {
    name: 'stackarr_get_mcp_connection_kit',
    description:
      'Generate a copy-ready connection kit for Codex, Claude, LM Studio, ChatGPT, Hermes, OpenClaw, or another MCP client.',
    shape: {
      client: z.enum(['codex', 'claude', 'lmstudio', 'chatgpt', 'hermes', 'openclaw', 'generic']),
      profile: z.enum(['observe', 'manage', 'admin', 'unrestricted']).optional(),
      groups: z
        .array(
          z.enum([
            'stack',
            'services',
            'apps',
            'automations',
            'connections',
            'containers',
            'arr',
            'releases',
            'downloads',
            'plex',
            'seerr',
            'backups',
            'health'
          ])
        )
        .optional(),
      containerName: z
        .string()
        .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/)
        .optional(),
      tunnelId: z
        .string()
        .regex(/^tunnel_[a-zA-Z0-9_-]+$/)
        .optional()
    },
    handler: (input) =>
      getMcpConnectionKit({
        client: input.client,
        profile: input.profile,
        groups: input.groups as ToolCategory[] | undefined,
        containerName: input.containerName,
        tunnelId: input.tunnelId
      })
  },
  {
    name: 'stackarr_setup_media_server',
    description:
      'Perform the full opinionated Stackarr setup workflow. Defaults to dryRun; execution asks the user for approval in the MCP client.',
    shape: {
      torrentClient: z.enum(['transmission', 'qbittorrent']).optional(),
      mediaRoot: z.string().optional(),
      musicRoot: z.string().optional(),
      downloadsRoot: z.string().optional(),
      torrentArchiveRoot: z.string().optional(),
      backupRoot: z.string().optional(),
      backupRetentionCount: z.number().int().positive().optional(),
      plexInstallMode: z.enum(['disabled', 'existing', 'docker']).optional(),
      plexToken: z.string().optional(),
      jellyfinInstallMode: z.enum(['disabled', 'existing', 'docker']).optional(),
      enabledMediaTypes: z.array(z.enum(['movies', 'tv', 'music', 'books', 'photos', 'games', 'home'])).optional(),
      requestManagers: z.array(z.enum(['seerr', 'pulsarr'])).optional(),
      enabledServices: z
        .array(
          z.enum([
            'bazarr',
            'tinymediamanager',
            'lidarr',
            'bookorbit',
            'immich',
            'romm',
            'questarr',
            'fileflows',
            'tdarr',
            'youtarr',
            'recyclarr',
            'flaresolverr',
            'tidarr',
            'maintainerr',
            'homeassistant',
            'frigate',
            'mosquitto',
            'tracearr'
          ])
        )
        .optional(),
      enableMovies: z.boolean().optional(),
      enableTvShows: z.boolean().optional(),
      enable4kServarr: z.boolean().optional(),
      enableBazarr: z.boolean().optional(),
      enableLidarr: z.boolean().optional(),
      enableBookOrbit: z.boolean().optional(),
      enableImmich: z.boolean().optional(),
      enableRomm: z.boolean().optional(),
      enableYoutarr: z.boolean().optional(),
      enableTinyMediaManager: z.boolean().optional(),
      enableRecyclarr: z.boolean().optional(),
      enableFlaresolverr: z.boolean().optional(),
      enableTidarr: z.boolean().optional(),
      enableFileFlows: z.boolean().optional(),
      enableTdarr: z.boolean().optional(),
      enableMaintainerr: z.boolean().optional(),
      enableHomeAssistant: z.boolean().optional(),
      enableFrigate: z.boolean().optional(),
      enableMosquitto: z.boolean().optional(),
      enableTracearr: z.boolean().optional(),
      maintainerrCleanupPresets: z.array(z.enum(['watched-movies', 'abandoned-shows', 'stale-requests'])).optional(),
      movieProfilePreset: z.enum(['lite', 'balanced']).optional(),
      movie4kProfilePreset: z.enum(['lite', 'balanced']).optional(),
      tvProfilePreset: z.enum(['lite', 'balanced']).optional(),
      tv4kProfilePreset: z.enum(['lite', 'balanced']).optional(),
      musicProfilePreset: z.enum(['lossless', 'lossy']).optional(),
      movieDefaultProfile: z.string().optional(),
      movie4kDefaultProfile: z.string().optional(),
      tvDefaultProfile: z.string().optional(),
      tv4kDefaultProfile: z.string().optional(),
      musicDefaultProfile: z.string().optional(),
      enableRequestManagement: z.boolean().optional(),
      enableSeerr: z.boolean().optional(),
      enablePulsarr: z.boolean().optional(),
      globalUsername: z.string().optional(),
      globalPassword: z.string().optional(),
      globalEmail: z.string().email().optional().or(z.literal('')),
      seerrBindIp: z.string().optional(),
      transmissionBindIp: z.string().optional(),
      qbittorrentBindIp: z.string().optional(),
      webPort: z.number().optional(),
      installBackup: z.boolean().optional(),
      installUpdates: z.boolean().optional(),
      startStack: z.boolean().optional(),
      configureServices: z.boolean().optional(),
      applyPresets: z.boolean().optional(),
      openBrowser: z.boolean().optional(),
      dryRun: z.boolean().optional()
    },
    handler: (input) =>
      setupMediaServerAction({
        ...input,
        plexInstallMode: normalizeMcpMediaServerMode(input.plexInstallMode),
        jellyfinInstallMode: normalizeMcpMediaServerMode(input.jellyfinInstallMode)
      })
  },
  {
    name: 'stackarr_get_system_status',
    description: 'Get Stackarr system status.',
    shape: empty,
    handler: getSystemStatusAction
  },
  { name: 'stackarr_list_services', description: 'List Stackarr services.', shape: empty, handler: listServicesAction },
  {
    name: 'stackarr_get_service_status',
    description: 'Get service status/connectivity.',
    shape: service,
    handler: getServiceStatusAction
  },
  {
    name: 'stackarr_list_service_configs',
    description: 'List service config cards/fields.',
    shape: empty,
    handler: listServiceConfigsAction
  },
  {
    name: 'stackarr_get_service_config',
    description: 'Get editable config for one service.',
    shape: service,
    handler: getServiceConfigAction
  },
  {
    name: 'stackarr_get_romm_metadata_providers',
    description: 'List every RomM metadata provider and its secret-safe configured/enabled state.',
    shape: empty,
    handler: getRommMetadataProvidersAction
  },
  {
    name: 'stackarr_get_app_capabilities',
    description: 'List enabled native apps and their named, allowlisted operations.',
    shape: empty,
    handler: getNativeAppCapabilitiesAction
  },
  {
    name: 'stackarr_read_app',
    description: 'Read an enabled app through a named native API operation. Arbitrary paths are not accepted.',
    shape: nativeAppOperation,
    handler: readNativeAppAction
  },
  {
    name: 'stackarr_manage_app',
    description: 'Run a safe named management operation in an enabled app. Arbitrary paths are not accepted.',
    shape: nativeAppOperation,
    handler: manageNativeAppAction
  },
  {
    name: 'stackarr_administer_app',
    description:
      'Run a destructive or file-changing named native-app operation. The control plane asks the user for approval first.',
    shape: { ...nativeAppOperation, reason: z.string().max(500).optional() },
    handler: administerNativeAppAction
  },
  {
    name: 'stackarr_list_pulsarr_users',
    description: 'List Pulsarr users with watchlist counts and configured quotas through Pulsarr’s native API.',
    shape: empty,
    handler: listPulsarrUsersAction
  },
  {
    name: 'stackarr_get_pulsarr_user_diagnostics',
    description:
      'Read one Pulsarr user profile, watchlist, quota configuration, and held-request count through Pulsarr’s native API.',
    shape: { userId: z.number().int().min(1).max(2_147_483_647) },
    handler: getPulsarrUserDiagnosticsAction
  },
  {
    name: 'stackarr_set_pulsarr_user_sync',
    description: 'Enable or disable Pulsarr watchlist synchronization for one user through Pulsarr’s native API.',
    shape: { userId: z.number().int().min(1).max(2_147_483_647), canSync: z.boolean() },
    handler: setPulsarrUserSyncAction
  },
  {
    name: 'stackarr_set_pulsarr_user_quotas',
    description:
      'Create, update, or disable separate Pulsarr movie/show quotas through the native API. No held requests are auto-approved unless explicitly requested.',
    shape: {
      userId: z.number().int().min(1).max(2_147_483_647),
      movieQuota: pulsarrQuota.optional(),
      showQuota: pulsarrQuota.optional(),
      autoApproveHeld: z.boolean().optional()
    },
    handler: setPulsarrUserQuotasAction
  },
  {
    name: 'stackarr_get_agregarr_overview',
    description:
      'Summarize Agregarr managed collections, linked pre-existing collections, default hubs, sync health, and schedules.',
    shape: empty,
    handler: getAgregarrOverviewAction
  },
  {
    name: 'stackarr_get_agregarr_collection',
    description: 'Read one managed Agregarr collection and its targeted sync status.',
    shape: { collectionId: z.string().regex(/^\d{1,10}$/) },
    handler: getAgregarrCollectionAction
  },
  {
    name: 'stackarr_get_agregarr_home_order',
    description: 'Read configured Plex home rows in order, including fixed versus randomized rows.',
    shape: empty,
    handler: getAgregarrHomeOrderAction
  },
  {
    name: 'stackarr_sync_agregarr_collection',
    description: 'Start a targeted sync for one managed Agregarr collection.',
    shape: { collectionId: z.string().regex(/^\d{1,10}$/) },
    handler: syncAgregarrCollectionAction
  },
  {
    name: 'stackarr_sync_agregarr_collection_group',
    description: 'Start targeted syncs for a linked group of Agregarr movie and TV collections.',
    shape: {
      collectionIds: z
        .array(z.string().regex(/^\d{1,10}$/))
        .min(1)
        .max(20)
    },
    handler: syncAgregarrCollectionGroupAction
  },
  {
    name: 'stackarr_update_agregarr_collection_group',
    description: 'Update visibility, active state, or home-order randomization for linked Agregarr collections.',
    shape: {
      collectionIds: z
        .array(z.string().regex(/^\d{1,10}$/))
        .min(1)
        .max(20),
      active: z.boolean().optional(),
      showOnHome: z.boolean().optional(),
      recommended: z.boolean().optional(),
      randomizeHomeOrder: z.boolean().optional()
    },
    handler: updateAgregarrCollectionGroupAction
  },
  {
    name: 'stackarr_ensure_agregarr_collection_preset',
    description:
      'Create or normalize Coming Soon, TMDb Trending, or IMDb Popular across the selected Plex movie and TV libraries.',
    shape: {
      preset: z.enum(['coming-soon', 'tmdb-trending', 'imdb-popular']),
      mediaScope: z.enum(['movie', 'tv', 'both']).optional(),
      maxItems: z.number().int().min(10).max(200).optional(),
      daysAhead: z.number().int().min(30).max(1825).optional()
    },
    handler: ensureAgregarrCollectionPresetAction
  },
  {
    name: 'stackarr_run_agregarr_job',
    description: 'Run an allowlisted Agregarr full sync, quick sync, or home-order randomization job.',
    shape: { job: z.enum(['full-sync', 'quick-sync', 'randomize-home-order']) },
    handler: runAgregarrJobAction
  },
  {
    name: 'stackarr_search_questarr_games',
    description: 'Search IGDB through Questarr and return a compact list of games.',
    shape: {
      query: z.string().trim().min(1).max(200),
      limit: z.number().int().min(1).max(20).optional()
    },
    handler: searchQuestarrGamesAction
  },
  {
    name: 'stackarr_search_questarr_releases',
    description: 'Search Questarr indexers without exposing credential-bearing download links.',
    shape: {
      query: z.string().trim().min(1).max(200),
      limit: z.number().int().min(1).max(25).optional()
    },
    handler: searchQuestarrReleasesAction
  },
  {
    name: 'stackarr_get_questarr_downloads',
    description: 'List a compact summary of downloads visible to Questarr.',
    shape: { limit: z.number().int().min(1).max(50).optional() },
    handler: getQuestarrDownloadsAction
  },
  {
    name: 'stackarr_start_questarr_download',
    description: 'Start one exact Questarr search result through its configured downloader.',
    shape: {
      query: z.string().trim().min(1).max(200),
      releaseTitle: z.string().trim().min(1).max(500),
      indexerName: z.string().trim().min(1).max(200).optional(),
      gameId: z.string().uuid().optional(),
      downloadType: z.enum(['main', 'update', 'dlc', 'extra']).optional()
    },
    handler: startQuestarrDownloadAction
  },
  {
    name: 'stackarr_request_game',
    description:
      'Resolve one exact IGDB game through Questarr, add it to the wanted collection, and map its platform into RomM. Returns candidates instead of guessing when the title is ambiguous.',
    shape: {
      title: z.string().trim().min(1).max(200),
      platform: z.string().trim().min(1).max(200).optional(),
      fsSlug: z
        .string()
        .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)
        .optional()
    },
    handler: requestQuestarrGameAction
  },
  {
    name: 'stackarr_register_questarr_romm_game',
    description: 'Add one IGDB game to Questarr and explicitly register its RomM platform filesystem slug.',
    shape: {
      igdbId: z.number().int().positive().max(2_147_483_647),
      fsSlug: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)
    },
    handler: registerQuestarrRommGameAction
  },
  {
    name: 'stackarr_list_questarr_romm_import_mappings',
    description: 'List Stackarr-owned Questarr-to-RomM import mappings and their idempotent import status.',
    shape: empty,
    handler: listQuestarrRommImportMappingsAction
  },
  {
    name: 'stackarr_sync_romm_owned_games',
    description:
      'Dry-run by default: mirror RomM games that are still present on disk into Questarr as owned. Uses RomM IGDB identity and returns unidentified records for review.',
    shape: {
      dryRun: z.boolean().optional(),
      limit: z.number().int().min(1).max(20).optional()
    },
    handler: syncRommOwnedGamesAction
  },
  {
    name: 'stackarr_reconcile_questarr_romm_imports',
    description: 'Dry-run by default: safely reconcile only registered completed Questarr downloads into RomM.',
    shape: {
      dryRun: z.boolean().optional(),
      mode: z.enum(['hardlink', 'copy']).optional(),
      limit: z.number().int().min(1).max(100).optional()
    },
    handler: reconcileQuestarrRommImportsAction
  },
  {
    name: 'stackarr_get_fileflows_status',
    description: 'Check the authenticated status of the optional licensed FileFlows API.',
    shape: empty,
    handler: getFileFlowsStatusAction
  },
  {
    name: 'stackarr_get_tdarr_status',
    description: 'Read Tdarr health and version.',
    shape: empty,
    handler: getTdarrStatusAction
  },
  {
    name: 'stackarr_list_tdarr_libraries',
    description: 'List Tdarr libraries and processing settings.',
    shape: { limit: z.number().int().min(1).max(100).optional() },
    handler: listTdarrLibrariesAction
  },
  {
    name: 'stackarr_list_tdarr_nodes',
    description: 'List Tdarr worker nodes and paused state without credentials.',
    shape: { limit: z.number().int().min(1).max(100).optional() },
    handler: listTdarrNodesAction
  },
  {
    name: 'stackarr_pause_tdarr_node',
    description: 'Pause new work on one connected Tdarr node. Existing work may finish.',
    shape: { nodeId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/) },
    handler: pauseTdarrNodeAction
  },
  {
    name: 'stackarr_get_youtarr_health',
    description: 'Read Youtarr application and database health.',
    shape: empty,
    handler: getYoutarrHealthAction
  },
  {
    name: 'stackarr_get_youtarr_videos',
    description: 'List a bounded summary of videos in the Youtarr library.',
    shape: {
      page: z.number().int().min(1).max(100_000).optional(),
      limit: z.number().int().min(1).max(50).optional(),
      search: z.string().trim().min(1).max(200).optional()
    },
    handler: getYoutarrVideosAction
  },
  {
    name: 'stackarr_queue_youtarr_download',
    description: 'Queue one exact YouTube video URL in Youtarr.',
    shape: {
      url: z.string().url().max(2048),
      resolution: z.enum(['360', '480', '720', '1080', '1440', '2160']).optional(),
      subfolder: z.string().trim().min(1).max(128).optional()
    },
    handler: queueYoutarrDownloadAction
  },
  {
    name: 'stackarr_get_routines',
    description: 'List typed agent routines and their daily or weekly schedules.',
    shape: empty,
    handler: getRoutinesAction
  },
  {
    name: 'stackarr_save_routine',
    description: 'Create or update a routine made only from named native-app operations.',
    shape: {
      id: z.string().uuid().optional(),
      name: z.string().min(1).max(80),
      enabled: z.boolean().optional(),
      steps: z.array(routineStep).min(1).max(10),
      schedule: z
        .object({
          frequency: z.enum(['daily', 'weekly']),
          time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
          weekday: z.number().int().min(0).max(6).optional()
        })
        .optional()
    },
    handler: saveRoutineAction
  },
  {
    name: 'stackarr_delete_routine',
    description: 'Delete a saved agent routine.',
    shape: { id: z.string().uuid() },
    handler: deleteRoutineAction
  },
  {
    name: 'stackarr_run_routine',
    description: 'Run a saved typed routine now and record the result.',
    shape: { id: z.string().uuid() },
    handler: runRoutineAction
  },
  {
    name: 'stackarr_get_connection_policies',
    description: 'List named remote MCP policies without returning token hashes.',
    shape: empty,
    handler: listMcpConnectionPoliciesAction
  },
  {
    name: 'stackarr_create_connection_policy',
    description: 'Create a revocable MCP connection token. The token is returned once after user approval.',
    shape: {
      name: z.string().min(1).max(80),
      profile: z.enum(['observe', 'manage', 'admin', 'unrestricted']),
      groups: z
        .array(
          z.enum([
            'stack',
            'services',
            'apps',
            'automations',
            'connections',
            'containers',
            'arr',
            'releases',
            'downloads',
            'plex',
            'seerr',
            'backups',
            'health'
          ])
        )
        .optional()
    },
    handler: (input) =>
      createMcpConnectionPolicyAction({
        name: input.name,
        profile: input.profile,
        groups: input.groups,
        callerProfile: input.__stackarrCallerProfile
      })
  },
  {
    name: 'stackarr_update_connection_policy',
    description: 'Rename, enable, disable, or narrow a remote MCP policy after user approval.',
    shape: {
      id: z.string().uuid(),
      name: z.string().min(1).max(80).optional(),
      profile: z.enum(['observe', 'manage', 'admin', 'unrestricted']).optional(),
      groups: z
        .array(
          z.enum([
            'stack',
            'services',
            'apps',
            'automations',
            'connections',
            'containers',
            'arr',
            'releases',
            'downloads',
            'plex',
            'seerr',
            'backups',
            'health'
          ])
        )
        .optional(),
      enabled: z.boolean().optional()
    },
    handler: (input) => updateMcpConnectionPolicyAction({ ...input, callerProfile: input.__stackarrCallerProfile })
  },
  {
    name: 'stackarr_rotate_connection_token',
    description: 'Revoke a remote MCP token and issue a one-time replacement after user approval.',
    shape: { id: z.string().uuid() },
    handler: (input) =>
      rotateMcpConnectionPolicyTokenAction({ id: input.id, callerProfile: input.__stackarrCallerProfile })
  },
  {
    name: 'stackarr_update_service_config',
    description:
      'Unavailable: generic MCP service configuration mutation is disabled; use authenticated settings or specialized tools.',
    shape: empty,
    handler: updateSafeServiceConfigurationAction
  },
  {
    name: 'stackarr_discover_configuration',
    description:
      'Read initialized SQLite settings inventory; generic MCP writes and service catalog discovery are unavailable.',
    shape: empty,
    handler: discoverConfigurationAction
  },
  {
    name: 'stackarr_read_configuration',
    description:
      'Read initialized SQLite managed environment and settings without initializing defaults; service catalog unavailable.',
    shape: empty,
    handler: readConfigurationAction
  },
  {
    name: 'stackarr_preview_stack_configuration',
    description:
      'Provisional read-only SQLite snapshot comparison for limited non-secret settings; no generic MCP commit exists.',
    shape: {
      settings: z
        .object({
          ui: z
            .object({
              theme: z.enum(['light', 'dark', 'system']).optional(),
              showAdvanced: z.boolean().optional(),
              refreshIntervalSeconds: z.number().int().optional(),
              diskWarningThresholdPercent: z.number().int().optional(),
              unifyServiceUrls: z.boolean().optional(),
              serviceFavorites: z.array(z.string()).optional()
            })
            .strict()
            .optional(),
          connect: z
            .object({ exposeSeerrOnly: z.boolean().optional(), warnBeforePublicExposure: z.boolean().optional() })
            .strict()
            .optional(),
          metadata: z
            .object({
              tinyMediaManagerEnabled: z.boolean().optional(),
              plexMetadataMonitoring: z.boolean().optional(),
              jellyfinMetadataMonitoring: z.boolean().optional()
            })
            .strict()
            .optional()
        })
        .strict()
    },
    handler: previewStackConfigurationAction
  },
  {
    name: 'stackarr_get_native_database_guidance',
    description:
      'Explain managed versus external connection, migration prerequisites and backup coverage limits without probing or writing.',
    shape: empty,
    handler: getNativeDatabaseGuidanceAction
  },
  {
    name: 'stackarr_preview_service_configuration',
    description: 'Unavailable: generic service catalog preview is disabled pending safe non-initializing validation.',
    shape: empty,
    handler: previewServiceConfigurationAction
  },
  {
    name: 'stackarr_get_container_overview',
    description: 'List Docker containers, volumes, images, and networks.',
    shape: empty,
    handler: getDockerOverviewAction
  },
  {
    name: 'stackarr_manage_container_resource',
    description: 'Manage Docker containers, images, and networks after interactive approval in the MCP client.',
    shape: {
      kind: z.enum(['container', 'image', 'network']),
      action: z.enum(['start', 'stop', 'restart', 'remove', 'pruneExited', 'pruneDangling', 'pruneUnused']),
      id: z.string().optional(),
      force: z.boolean().optional(),
      deleteVolumes: z.boolean().optional(),
      ...dangerous
    },
    handler: manageDockerResourceAction
  },
  {
    name: 'stackarr_remove_docker_volume',
    description: 'Remove one reviewed Docker volume by exact name after interactive approval in the MCP client.',
    shape: {
      id: z.string().min(1),
      force: z.boolean().optional(),
      ...dangerous
    },
    handler: (input) => manageDockerResourceAction({ ...input, kind: 'volume', action: 'remove' })
  },
  {
    name: 'stackarr_get_disk_usage',
    description: 'Get disk usage for configured roots.',
    shape: empty,
    handler: getDiskUsageAction
  },
  {
    name: 'stackarr_get_lidarr_library_status',
    description:
      'Inspect Lidarr health warnings, roots, manual-library settings, indexers, queue, and compact library statistics.',
    shape: empty,
    handler: getLidarrLibraryStatusAction
  },
  {
    name: 'stackarr_configure_lidarr_manual_library',
    description:
      'Keep completed-download handling and automatic track renaming off, ensure /music exists, optionally rescan, and verify Lidarr.',
    shape: { rescan: z.boolean().optional() },
    handler: configureLidarrManualLibraryAction
  },
  {
    name: 'stackarr_update_lidarr_music_mount',
    description:
      'Change the host directory mounted into Lidarr as /music, recreate only Lidarr, and verify the live mount and library status.',
    shape: {
      musicRoot: z.string().min(1).max(500),
      dryRun: z.boolean().optional(),
      confirmMountChange: z.boolean().optional()
    },
    handler: updateLidarrMusicMountAction
  },
  {
    name: 'stackarr_get_stack_config_summary',
    description: 'Get redacted stack config.',
    shape: empty,
    handler: getStackConfigSummaryAction
  },
  {
    name: 'stackarr_update_stack_config',
    description:
      'Unavailable: generic MCP stack configuration mutation is disabled; use authenticated settings or specialized tools.',
    shape: empty,
    handler: updateSafeStackConfigurationAction
  },
  {
    name: 'stackarr_get_telemetry_status',
    description: 'Read opt-in telemetry status and a sanitized payload preview.',
    shape: empty,
    handler: getTelemetryStatusAction
  },
  {
    name: 'stackarr_update_telemetry_config',
    description: 'Enable, disable, or configure first-party telemetry after interactive approval.',
    shape: {
      enabled: z.boolean().optional(),
      endpoint: z.string().optional(),
      channel: z.string().optional()
    },
    handler: updateTelemetryConfigAction
  },
  {
    name: 'stackarr_preview_telemetry_payload',
    description: 'Preview the exact sanitized telemetry heartbeat payload without sending it.',
    shape: empty,
    handler: previewTelemetryPayloadAction
  },
  {
    name: 'stackarr_send_telemetry',
    description: 'Send the sanitized telemetry heartbeat. Defaults to dryRun and requires telemetry to be enabled.',
    shape: {
      dryRun: z.boolean().optional(),
      force: z.boolean().optional()
    },
    handler: sendTelemetryAction
  },
  {
    name: 'stackarr_get_privacy_status',
    description: 'Read configured privacy provider and application attachment. This does not verify public egress.',
    shape: empty,
    handler: async () => {
      const { provider, apps } = await privacyStatus();
      return { provider, apps };
    },
    localOnly: true
  },
  {
    name: 'stackarr_get_warp_vpn_status',
    description: 'Read local WARP VPN setup. This does not verify the connection or protect P2P applications.',
    shape: empty,
    handler: getWarpVpnSetupStatus,
    localOnly: true
  },
  {
    name: 'stackarr_get_cloudflare_access',
    description: 'Get Cloudflare Access allowlist settings and required token permissions.',
    shape: empty,
    handler: getCloudflareAccessAction
  },
  {
    name: 'stackarr_add_cloudflare_access_email',
    description:
      'Add one email to the existing Cloudflare Access allowlist, preserve current members, and queue route publishing.',
    shape: {
      email: z.string().trim().email().max(254)
    },
    handler: addCloudflareAccessEmailAction
  },
  {
    name: 'stackarr_update_cloudflare_access',
    description:
      'Update Cloudflare Access protection defaults. Route-level access is controlled by stackarr_update_cloudflare_routes.',
    shape: {
      enabled: z.boolean().optional(),
      allowedEmails: z.union([z.array(z.string().email()), z.string()]).optional(),
      sessionDuration: z.string().optional()
    },
    handler: updateCloudflareAccessAction
  },
  {
    name: 'stackarr_get_cloudflare_routes',
    description: 'Get configured Cloudflare tunnel routes.',
    shape: empty,
    handler: getCloudflareRoutesAction
  },
  {
    name: 'stackarr_update_cloudflare_routes',
    description:
      'Update Cloudflare tunnel routes. Each route maps a public hostname to a Stackarr service and can opt in or out of Cloudflare Access.',
    shape: {
      routes: z.array(
        z.object({
          hostname: z.string(),
          service: z.enum([
            'stackarr',
            'pulsarr',
            'maintainerr',
            'tracearr',
            'bookorbit',
            'immich',
            'romm',
            'questarr',
            'fileflows',
            'tdarr',
            'youtarr',
            'seerr',
            'transmission',
            'qbittorrent',
            'plex',
            'jellyfin',
            'tinymm',
            'radarr',
            'sonarr',
            'lidarr',
            'prowlarr',
            'bazarr'
          ]),
          access: z.boolean().optional()
        })
      )
    },
    handler: updateCloudflareRoutesAction
  },
  {
    name: 'stackarr_get_recent_activity',
    description: 'Get recent agent activity.',
    shape: { limit: z.number().optional() },
    handler: (i) => listAgentActivityRecords(i.limit)
  },
  {
    name: 'stackarr_get_tasks',
    description: 'Get queued/running/recent Stackarr command tasks with progress output.',
    shape: { activeOnly: z.boolean().optional(), limit: z.number().int().positive().optional() },
    handler: (i) => {
      const tasks = i.activeOnly
        ? readTasks().filter((task) => task.status === 'queued' || task.status === 'running')
        : readTasks();
      return typeof i.limit === 'number' ? tasks.slice(0, i.limit) : tasks;
    }
  },
  {
    name: 'stackarr_start_stack',
    description: 'Start Stackarr stack; dangerous.',
    shape: dangerous,
    handler: startStackAction
  },
  {
    name: 'stackarr_stop_stack',
    description: 'Stop Stackarr stack; dangerous.',
    shape: dangerous,
    handler: stopStackAction
  },
  {
    name: 'stackarr_restart_service',
    description: 'Restart service placeholder.',
    shape: { service: z.string(), ...dangerous },
    handler: (i) => ({
      accepted: false,
      service: i.service,
      note: 'Restart not exposed in V1 command wrapper to avoid accidental downtime.'
    })
  },
  {
    name: 'stackarr_run_update',
    description: 'Run Stackarr update; dangerous.',
    shape: dangerous,
    handler: runUpdateAction
  },
  { name: 'stackarr_run_doctor', description: 'Run doctor diagnostics.', shape: empty, handler: runDoctorAction },
  {
    name: 'stackarr_run_permissions_audit',
    description: 'Run permissions audit.',
    shape: empty,
    handler: runPermissionsAuditAction
  },
  {
    name: 'stackarr_run_permissions_fix',
    description: 'Run permissions fix; dangerous.',
    shape: dangerous,
    handler: runPermissionsFixAction
  },
  {
    name: 'stackarr_search_series',
    description: 'Search Sonarr series.',
    shape: { instance: seriesInstance, term: z.string() },
    handler: searchSeriesAction
  },
  {
    name: 'stackarr_add_series',
    description: 'Add Sonarr series.',
    shape: { instance: seriesInstance, series: z.unknown() },
    handler: addSeriesAction
  },
  {
    name: 'stackarr_monitor_series',
    description: 'Monitor Sonarr series.',
    shape: { instance: seriesInstance, seriesId: z.number(), monitored: z.boolean().default(true) },
    handler: monitorSeriesAction
  },
  {
    name: 'stackarr_unmonitor_series',
    description: 'Unmonitor Sonarr series.',
    shape: { instance: seriesInstance, seriesId: z.number() },
    handler: unmonitorSeriesAction
  },
  {
    name: 'stackarr_search_movie',
    description: 'Search Radarr movie.',
    shape: { instance: movieInstance, term: z.string() },
    handler: searchMovieAction
  },
  {
    name: 'stackarr_add_movie',
    description: 'Add Radarr movie.',
    shape: { instance: movieInstance, movie: z.unknown() },
    handler: addMovieAction
  },
  {
    name: 'stackarr_monitor_movie',
    description: 'Monitor Radarr movie.',
    shape: { instance: movieInstance, movieId: z.number(), monitored: z.boolean().default(true) },
    handler: monitorMovieAction
  },
  {
    name: 'stackarr_unmonitor_movie',
    description: 'Unmonitor Radarr movie.',
    shape: { instance: movieInstance, movieId: z.number() },
    handler: unmonitorMovieAction
  },
  {
    name: 'stackarr_get_series_status',
    description: 'Get series status.',
    shape: { instance: seriesInstance, seriesId: z.number().optional() },
    handler: getSeriesStatusAction
  },
  {
    name: 'stackarr_get_movie_status',
    description: 'Get movie status.',
    shape: { instance: movieInstance, movieId: z.number().optional() },
    handler: getMovieStatusAction
  },
  {
    name: 'stackarr_get_movie_download_provenance',
    description: 'Get safe Radarr grab and import provenance without returning download URLs or credentials.',
    shape: {
      instance: movieInstance,
      movieId: z.number().int().min(1),
      limit: z.number().int().min(1).max(100).optional()
    },
    handler: getMovieDownloadProvenanceAction
  },
  {
    name: 'stackarr_get_episode_download_provenance',
    description: 'Get safe Sonarr grab and import provenance without returning download URLs or credentials.',
    shape: {
      instance: seriesInstance,
      episodeId: z.number().int().min(1),
      limit: z.number().int().min(1).max(100).optional()
    },
    handler: getEpisodeDownloadProvenanceAction
  },
  {
    name: 'stackarr_get_missing_episodes',
    description: 'Get missing episodes.',
    shape: { instance: seriesInstance, page: z.number().optional(), pageSize: z.number().optional() },
    handler: getMissingEpisodesAction
  },
  {
    name: 'stackarr_get_wanted_movies',
    description: 'Get wanted movies.',
    shape: { instance: movieInstance, page: z.number().optional(), pageSize: z.number().optional() },
    handler: getWantedMoviesAction
  },
  {
    name: 'stackarr_get_arr_queue',
    description: 'Get Arr queue.',
    shape: { instance: arrInstance, page: z.number().optional(), pageSize: z.number().optional() },
    handler: getArrQueueAction
  },
  {
    name: 'stackarr_trigger_arr_search',
    description: 'Trigger Arr search.',
    shape: {
      instance: arrInstance,
      command: z.enum([
        'SeriesSearch',
        'EpisodeSearch',
        'MissingEpisodeSearch',
        'MoviesSearch',
        'RefreshSeries',
        'RefreshMovie'
      ]),
      ids: z.array(z.number()).optional()
    },
    handler: triggerArrSearchAction
  },
  {
    name: 'stackarr_refresh_arr_item',
    description: 'Refresh Arr item.',
    shape: { instance: arrInstance, id: z.number() },
    handler: refreshArrItemAction
  },
  {
    name: 'stackarr_search_releases',
    description: 'Search releases.',
    shape: {
      query: z.string(),
      categories: z.array(z.number()).optional(),
      indexerIds: z.array(z.number()).optional()
    },
    handler: searchReleasesAction
  },
  { name: 'stackarr_get_indexer_status', description: 'Get indexers.', shape: empty, handler: getIndexerStatusAction },
  { name: 'stackarr_test_indexers', description: 'Test indexers.', shape: empty, handler: testIndexersAction },
  {
    name: 'stackarr_add_release_to_downloader',
    description: 'Add release to downloader.',
    shape: {
      guid: z.string().optional(),
      indexerId: z.number().optional(),
      downloadUrl: z.string().optional(),
      protocol: z.string().optional()
    },
    handler: addReleaseToDownloaderAction
  },
  {
    name: 'stackarr_get_download_queue',
    description: 'Get download queue.',
    shape: downloader,
    handler: getDownloadQueueAction
  },
  {
    name: 'stackarr_get_download_history',
    description: 'Get download history.',
    shape: downloader,
    handler: getDownloadHistoryAction
  },
  {
    name: 'stackarr_get_stalled_downloads',
    description: 'Get stalled downloads.',
    shape: downloader,
    handler: getStalledDownloadsAction
  },
  {
    name: 'stackarr_add_magnet',
    description: 'Add magnet.',
    shape: { ...downloader, magnet: z.string() },
    handler: addMagnetAction
  },
  {
    name: 'stackarr_add_torrent_url',
    description: 'Add torrent URL.',
    shape: { ...downloader, url: z.string().url() },
    handler: addTorrentUrlAction
  },
  {
    name: 'stackarr_pause_download',
    description: 'Pause download.',
    shape: { ...downloader, id: z.string() },
    handler: pauseDownloadAction
  },
  {
    name: 'stackarr_resume_download',
    description: 'Resume download.',
    shape: { ...downloader, id: z.string() },
    handler: resumeDownloadAction
  },
  {
    name: 'stackarr_remove_download',
    description: 'Remove download.',
    shape: {
      ...downloader,
      id: z.string(),
      deleteData: z.boolean().optional()
    },
    handler: removeDownloadAction
  },
  {
    name: 'stackarr_set_download_priority',
    description: 'Set download priority.',
    shape: { ...downloader, id: z.string(), priority: z.number() },
    handler: setDownloadPriorityAction
  },
  {
    name: 'stackarr_get_streamrip_config',
    description: 'Get redacted Streamrip config.',
    shape: empty,
    handler: getStreamripConfigAction
  },
  {
    name: 'stackarr_update_streamrip_config',
    description: 'Update Streamrip config using UI field ids such as deezer.arl and qobuz.quality.',
    shape: { values: z.record(z.string(), z.unknown()) },
    handler: updateStreamripConfigAction
  },
  {
    name: 'stackarr_test_streamrip',
    description: 'Check whether the Streamrip rip CLI is available.',
    shape: empty,
    handler: testStreamripAction
  },
  {
    name: 'stackarr_start_streamrip_download',
    description: 'Start a Streamrip URL download as a Stackarr-managed job.',
    shape: { url: z.string().url() },
    handler: startStreamripDownloadAction
  },
  {
    name: 'stackarr_start_streamrip_search_download',
    description: 'Search a Streamrip source and automatically download the first matching result.',
    shape: {
      source: z.enum(['qobuz', 'tidal', 'deezer', 'soundcloud']),
      mediaType: z.enum(['album', 'track', 'playlist', 'artist']).optional(),
      query: z.string()
    },
    handler: startStreamripSearchDownloadAction
  },
  {
    name: 'stackarr_list_streamrip_jobs',
    description: 'List recent Stackarr-managed Streamrip jobs.',
    shape: empty,
    handler: listStreamripJobsAction
  },
  {
    name: 'stackarr_cancel_streamrip_job',
    description: 'Cancel a running Streamrip job.',
    shape: { id: z.string() },
    handler: cancelStreamripJobAction
  },
  {
    name: 'stackarr_list_lidarr_streamrip_albums',
    description: 'List Lidarr albums prepared for Streamrip downloading.',
    shape: {
      query: z.string().optional(),
      missingOnly: z.boolean().optional(),
      limit: z.number().optional(),
      offset: z.number().optional()
    },
    handler: listLidarrStreamripAlbumsAction
  },
  {
    name: 'stackarr_prepare_lidarr_streamrip_album',
    description: 'Read Lidarr album/artist metadata and produce a Streamrip search query.',
    shape: { albumId: z.number() },
    handler: prepareLidarrStreamripAlbumAction
  },
  {
    name: 'stackarr_download_lidarr_album_with_streamrip',
    description: 'Download a Lidarr album with Streamrip using either an explicit URL or Streamrip source search.',
    shape: {
      albumId: z.number(),
      url: z.string().url().optional(),
      source: z.enum(['qobuz', 'tidal', 'deezer', 'soundcloud']).optional()
    },
    handler: downloadLidarrAlbumWithStreamripAction
  },
  {
    name: 'stackarr_get_plex_server_status',
    description: 'Get Plex status.',
    shape: empty,
    handler: getPlexServerStatusAction
  },
  {
    name: 'stackarr_get_plex_libraries',
    description: 'Get Plex libraries.',
    shape: empty,
    handler: getPlexLibrariesAction
  },
  {
    name: 'stackarr_get_plex_sessions',
    description: 'Get Plex sessions.',
    shape: empty,
    handler: getPlexSessionsAction
  },
  {
    name: 'stackarr_get_recently_added',
    description: 'Get recently added Plex items.',
    shape: { limit: z.number().optional() },
    handler: getRecentlyAddedAction
  },
  {
    name: 'stackarr_get_recently_watched',
    description: 'Get recently watched Plex items.',
    shape: { limit: z.number().optional() },
    handler: getRecentlyWatchedAction
  },
  {
    name: 'stackarr_get_plex_watch_summary',
    description: 'Get Plex watch summary.',
    shape: { provider: z.enum(['plex', 'tracearr']).optional() },
    handler: getPlexWatchSummaryAction
  },
  {
    name: 'stackarr_scan_plex_library',
    description: 'Scan Plex library.',
    shape: { sectionId: z.union([z.string(), z.number()]) },
    handler: scanPlexLibraryAction
  },
  {
    name: 'stackarr_refresh_plex_metadata',
    description: 'Refresh Plex metadata.',
    shape: { ratingKey: z.union([z.string(), z.number()]) },
    handler: refreshPlexMetadataAction
  },
  {
    name: 'stackarr_get_requests',
    description: 'Get Seerr requests.',
    shape: { take: z.number().optional(), skip: z.number().optional(), filter: z.string().optional() },
    handler: getRequestsAction
  },
  {
    name: 'stackarr_create_request',
    description: 'Create Seerr request.',
    shape: {
      mediaType: z.enum(['movie', 'tv']),
      mediaId: z.number(),
      is4k: z.boolean().optional(),
      seasons: z.array(z.number()).optional()
    },
    handler: createRequestAction
  },
  {
    name: 'stackarr_approve_request',
    description: 'Approve request.',
    shape: { requestId: z.number() },
    handler: approveRequestAction
  },
  {
    name: 'stackarr_decline_request',
    description: 'Decline request.',
    shape: { requestId: z.number(), reason: z.string().optional() },
    handler: declineRequestAction
  },
  {
    name: 'stackarr_get_request_status',
    description: 'Get request status.',
    shape: { requestId: z.number() },
    handler: getRequestStatusAction
  },
  { name: 'stackarr_run_backup', description: 'Run backup.', shape: empty, handler: runBackupWorkflowAction },
  {
    name: 'stackarr_get_postgres_backup_status',
    description: 'Read cached PostgreSQL archive backup status without waking the target.',
    shape: empty,
    handler: () => getPostgresBackupStatusAction(readEnv())
  },
  {
    name: 'stackarr_test_postgres_backup',
    description: 'Queue a PostgreSQL backup target test.',
    shape: empty,
    handler: () => queueStackarrCommandAction({ command: 'PostgresBackupTest' })
  },
  {
    name: 'stackarr_run_postgres_backup',
    description: 'Queue a PostgreSQL archive sync.',
    shape: empty,
    handler: () => queueStackarrCommandAction({ command: 'PostgresBackupSync' })
  },
  { name: 'stackarr_list_backups', description: 'List backups.', shape: empty, handler: listBackupsAction },
  {
    name: 'stackarr_validate_backup',
    description: 'Validate backup.',
    shape: { backupPath: z.string() },
    handler: validateBackupAction
  },
  {
    name: 'stackarr_get_backup_status',
    description: 'Get backup status.',
    shape: empty,
    handler: getBackupStatusAction
  },
  {
    name: 'stackarr_restore_backup',
    description: 'Restore backup; dangerous.',
    shape: {
      backupPath: z.string(),
      dryRun: z.boolean().optional(),
      forceConfig: z.boolean().optional(),
      restorePostgres: z.boolean().optional(),
      restoreYoutarr: z.boolean().optional(),
      restoreNativePlex: z.boolean().optional(),
      restorePlexPreferences: z.boolean().optional(),
      restoreNativeJellyfin: z.boolean().optional(),
      backupKeyPath: z.string().optional(),
      markOnboardingComplete: z.boolean().optional(),
      ...dangerous
    },
    handler: restoreBackupAction
  },
  {
    name: 'stackarr_migrate_current_stack',
    description:
      'Plan or run migration from an existing local media stack into Stackarr; dangerous when dryRun is false.',
    shape: {
      dryRun: z.boolean().optional(),
      sourceRoot: z.string().optional(),
      stopSourceContainers: z.boolean().optional(),
      overwrite: z.boolean().optional(),
      ...dangerous
    },
    handler: migrateCurrentStackAction
  },
  {
    name: 'stackarr_check_service_databases',
    description: 'Check DBs.',
    shape: empty,
    handler: checkServiceDatabasesAction
  },
  {
    name: 'stackarr_validate_sqlite_db',
    description: 'Validate SQLite DB.',
    shape: { path: z.string() },
    handler: validateSqliteDbAction
  },
  {
    name: 'stackarr_restore_service_database_from_backup',
    description: 'Restore service DB; dangerous.',
    shape: { service: z.string(), backupPath: z.string(), ...dangerous },
    handler: restoreServiceDatabaseFromBackupAction
  },
  {
    name: 'stackarr_diagnose_service',
    description: 'Diagnose service.',
    shape: service,
    handler: diagnoseServiceAction
  },
  {
    name: 'stackarr_test_service_api',
    description: 'Test service API.',
    shape: service,
    handler: testServiceApiAction
  },
  {
    name: 'stackarr_test_service_connectivity',
    description: 'Test service connectivity.',
    shape: service,
    handler: testServiceConnectivityAction
  },
  {
    name: 'stackarr_test_arr_to_downloader',
    description: 'Test Arr to downloader.',
    shape: empty,
    handler: testArrToDownloaderAction
  },
  {
    name: 'stackarr_test_prowlarr_to_arr',
    description: 'Test Prowlarr to Arr.',
    shape: empty,
    handler: testProwlarrToArrAction
  },
  {
    name: 'stackarr_test_seerr_to_arr',
    description: 'Test Seerr to Arr.',
    shape: empty,
    handler: testSeerrToArrAction
  },
  {
    name: 'stackarr_test_plex_identity',
    description: 'Test Plex identity.',
    shape: empty,
    handler: testPlexIdentityAction
  },
  {
    name: 'stackarr_get_health_report',
    description:
      'Read live application, task, downloader, container, and backup reliability findings; host Portless is unsupported in-container.',
    shape: empty,
    handler: getHealthReportAction
  },
  {
    name: 'stackarr_get_common_issues',
    description: 'Get common issues.',
    shape: empty,
    handler: getCommonIssuesAction
  },
  {
    name: 'stackarr_apply_safe_fix',
    description: 'Apply enumerated safe fix.',
    shape: { fixId: z.enum(['refresh-status-cache', 'none']) },
    handler: applySafeFixAction
  }
];

export function registerStackarrTools(
  server: McpServer,
  profile: McpProfile = resolveMcpProfile(),
  options: { groups?: ToolCategory[]; caller?: `mcp-remote:${string}` | 'mcp-local' | `mcp-local:${string}` } = {}
) {
  const enabledServices = getEnabledMcpServiceNames();
  const enabledCatalog = getMcpToolCatalog({ profile, enabledServices, groups: options.groups });
  const enabledTools = new Map(enabledCatalog.map((entry) => [entry.name, entry]));

  for (const tool of tools) {
    const meta = enabledTools.get(tool.name);
    if (!meta || (tool.localOnly && options.caller?.startsWith('mcp-remote:'))) continue;

    server.registerTool(
      tool.name,
      {
        title: toolTitle(tool.name),
        description: tool.description,
        inputSchema: tool.strictInput ?? tool.shape,
        annotations: toolAnnotations(meta),
        _meta: {
          'stackarr/category': meta.category,
          'stackarr/risk': meta.risk,
          'stackarr/profile': profile
        }
      },
      async (input: Record<string, unknown>) => {
        const draftOperation = instanceOperations.find((entry) => entry.mcp === tool.name)?.operation;
        if (
          draftOperation === 'create' ||
          draftOperation === 'rename' ||
          draftOperation === 'remove' ||
          draftOperation === 'connect' ||
          draftOperation === 'disconnect'
        ) {
          try {
            const authorization = await authorizeToolCall(server, profile, meta, input);
            if (!authorization.approved) {
              try {
                const activity = await auditStarted({
                  caller: options.caller ?? 'mcp-local',
                  toolName: tool.name,
                  category: meta.category,
                  scopes: meta.scopes,
                  risk: meta.risk,
                  inputSummary: instanceAuditEvidence(
                    draftOperation,
                    input.sourceId ?? input.id,
                    'denied',
                    input.targetId
                  )
                });
                await auditFinished(activity.id, {
                  status: 'denied',
                  resultSummary: instanceAuditEvidence(
                    draftOperation,
                    input.sourceId ?? input.id,
                    'denied',
                    input.targetId
                  ),
                  error: 'Approval required.'
                });
              } catch {
                return {
                  ...jsonContent({ error: { code: 'store_unavailable', message: 'Instance store unavailable.' } }),
                  isError: true
                };
              }
              return jsonContent(authorization.result);
            }
            return jsonContent(
              await executeAuditedInstanceMutation(draftOperation, input, options.caller ?? 'mcp-local')
            );
          } catch (error) {
            const safe =
              error instanceof InstanceActionError
                ? error
                : new InstanceActionError('store_unavailable', 'Instance store unavailable.');
            return { ...jsonContent({ error: { code: safe.code, message: safe.message } }), isError: true };
          }
        }
        const started = Date.now();
        const draftEvidence = (outcome: 'started' | 'success' | 'error' | 'denied', id?: string) =>
          draftOperation
            ? instanceAuditEvidence(
                draftOperation,
                id ??
                  (typeof input.instanceId === 'string'
                    ? input.instanceId
                    : typeof input.id === 'string'
                      ? input.id
                      : undefined),
                outcome
              )
            : undefined;
        let activity: Awaited<ReturnType<typeof auditStarted>>;
        try {
          activity = await auditStarted({
            caller: options.caller ?? 'mcp-local',
            toolName: tool.name,
            category: meta.category,
            scopes: meta.scopes,
            risk: meta.risk,
            inputSummary: draftOperation ? draftEvidence('started') : input
          });
        } catch (error) {
          if (draftOperation)
            return {
              ...jsonContent({ error: { code: 'store_unavailable', message: 'Instance store unavailable.' } }),
              isError: true
            };
          throw error;
        }
        try {
          const authorization = await authorizeToolCall(server, profile, meta, input);
          if (!authorization.approved) {
            await auditFinished(activity.id, {
              status: 'denied',
              durationMs: Date.now() - started,
              resultSummary: draftOperation ? draftEvidence('denied') : summarize(authorization.result),
              error: denialReason(authorization.result)
            });
            return jsonContent(authorization.result);
          }

          const result = await tool.handler(
            draftOperation
              ? input
              : {
                  ...authorization.input,
                  __stackarrCallerProfile: profile,
                  __stackarrGroups: options.groups
                }
          );
          await auditFinished(activity.id, {
            status: 'success',
            durationMs: Date.now() - started,
            resultSummary: draftOperation
              ? draftEvidence(
                  'success',
                  result && typeof result === 'object' && 'id' in result && typeof result.id === 'string'
                    ? result.id
                    : undefined
                )
              : summarize(result)
          });
          return jsonContent(result);
        } catch (error) {
          const status = error instanceof DangerousActionError ? 'denied' : 'error';
          if (draftOperation) {
            const safe =
              error instanceof InstanceActionError
                ? error
                : new InstanceActionError('store_unavailable', 'Instance store unavailable.');
            try {
              await auditFinished(activity.id, {
                status: 'error',
                durationMs: Date.now() - started,
                resultSummary: draftEvidence('error'),
                error: safe.message
              });
            } catch {
              /* Audit failure must never replace the sanitized action error. */
            }
            return { ...jsonContent({ error: { code: safe.code, message: safe.message } }), isError: true };
          }
          await auditFinished(activity.id, {
            status,
            durationMs: Date.now() - started,
            error: serializeError(error).message
          });
          throw error;
        }
      }
    );
  }
}

async function authorizeToolCall(
  server: McpServer,
  profile: McpProfile,
  meta: ToolCatalogEntry,
  input: Record<string, unknown>
): Promise<{ approved: true; input: Record<string, unknown> } | { approved: false; result: Record<string, unknown> }> {
  const blockedCredentialKeys = credentialKeysInConfigurationCall(meta.name, input);
  if (blockedCredentialKeys.length > 0) {
    return {
      approved: false,
      result: {
        accepted: false,
        tool: meta.name,
        blockedCredentialKeys,
        error: 'Credentials and account identities must be changed through an authenticated settings surface, not MCP.'
      }
    };
  }

  if (!requiresInteractiveApproval(meta, input)) {
    return { approved: true, input };
  }

  if (profile === 'unrestricted') {
    return { approved: true, input: withInternalApproval(input) };
  }

  if (!server.server.getClientCapabilities()?.elicitation) {
    return {
      approved: false,
      result: {
        accepted: false,
        approvalRequired: true,
        tool: meta.name,
        error: 'This MCP client does not declare support for interactive elicitation.',
        nextStep:
          'Use a client with MCP form elicitation support, or deliberately launch Stackarr with STACKARR_MCP_PROFILE=unrestricted.'
      }
    };
  }

  const result = await server.server.elicitInput({
    mode: 'form',
    _meta: { codex_approval_kind: 'mcp_tool_call' },
    message: approvalMessage(meta, input),
    requestedSchema: {
      type: 'object',
      properties: {
        approve: {
          type: 'boolean',
          title: 'Approve this action',
          description: 'Enable only after reviewing the exact action and arguments above.',
          default: false
        }
      },
      required: ['approve']
    }
  });

  if (result.action !== 'accept' || result.content?.approve !== true) {
    return {
      approved: false,
      result: {
        accepted: false,
        approvalRequired: true,
        tool: meta.name,
        decision: result.action,
        message: 'The action was not approved by the user.'
      }
    };
  }

  return { approved: true, input: withInternalApproval(input) };
}

export function credentialKeysInConfigurationCall(toolName: string, input: Record<string, unknown>) {
  if (
    toolName !== 'stackarr_update_service_config' &&
    toolName !== 'stackarr_update_stack_config' &&
    toolName !== 'stackarr_update_streamrip_config'
  ) {
    return [];
  }

  const blocked: string[] = [];
  const credentialKey =
    /(password|passwd|token|secret|credential|username|email|claim|api[_-]?key|apikey|(^|[._-])arl$|app[_-]?id|client[_-]?id)/i;
  const visit = (value: unknown, path: string, depth: number) => {
    if (depth > 8 || blocked.length >= 30) return;
    if (typeof value === 'string') {
      // Reject userinfo even when the containing field has an innocuous name.
      if (/(?:[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+:[^\s/@]+@/i.test(value)) blocked.push(path);
    } else if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        const next = path ? `${path}.${key}` : key;
        if (credentialKey.test(key)) blocked.push(next);
        else visit(child, next, depth + 1);
      }
    }
  };
  visit(toolName === 'stackarr_update_stack_config' ? input : input.values, '', 0);
  return blocked;
}

function requiresInteractiveApproval(meta: ToolCatalogEntry, input: Record<string, unknown>) {
  if (meta.risk !== 'dangerous') return false;

  if (meta.name === 'stackarr_setup_media_server') return input.dryRun === false;
  if (meta.name === 'stackarr_restore_backup' || meta.name === 'stackarr_migrate_current_stack') {
    return input.dryRun === false;
  }

  return true;
}

function withInternalApproval(input: Record<string, unknown>) {
  return {
    ...input,
    confirmDangerous: true,
    confirmSetup: true,
    confirmTelemetry: true,
    confirmDeleteData: true,
    trustedControlPlaneApproval: true,
    reason:
      typeof input.reason === 'string' && input.reason.trim()
        ? input.reason
        : 'Approved interactively through the Stackarr MCP control plane.'
  };
}

function approvalMessage(meta: ToolCatalogEntry, input: Record<string, unknown>) {
  const summary = JSON.stringify(redactSecrets(input), null, 2);
  const boundedSummary = summary.length > 3000 ? `${summary.slice(0, 3000)}\n…` : summary;
  return `Stackarr wants to run a destructive action.\n\nTool: ${meta.name}\nCategory: ${meta.category}\n\nArguments:\n${boundedSummary}`;
}

function toolAnnotations(meta: ToolCatalogEntry) {
  return {
    title: toolTitle(meta.name),
    readOnlyHint: meta.risk === 'read',
    destructiveHint: meta.risk === 'dangerous',
    idempotentHint: meta.risk === 'read',
    openWorldHint: ['services', 'apps', 'arr', 'releases', 'downloads', 'plex', 'seerr'].includes(meta.category)
  };
}

function toolTitle(name: string) {
  return name
    .replace(/^stackarr_/, '')
    .split('_')
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join(' ');
}

export function getRegisteredControlPlaneSummary(
  profile: McpProfile = resolveMcpProfile(),
  options: { groups?: ToolCategory[] } = {}
) {
  const selection = getMcpServiceSelection();
  const enabledServices = selection.enabledServices;
  const catalog = getMcpToolCatalog({ profile, enabledServices, groups: options.groups });
  return {
    profile,
    description: getMcpProfileDescription(profile),
    approvalMode: profile === 'unrestricted' ? 'unrestricted' : 'client-elicitation',
    selectedGroups: options.groups ?? resolveMcpGroups() ?? 'all-relevant',
    catalogMode: selection.catalogMode,
    onboardingComplete: selection.onboardingComplete,
    nextStep: selection.onboardingComplete
      ? 'Ask Stackarr to inspect, manage, or troubleshoot the configured services.'
      : 'Complete setup from chat or the dashboard; reconnect MCP afterward to load tools for the selected apps.',
    enabledServices,
    toolCount: catalog.length,
    groups: Object.fromEntries(
      [...new Set(catalog.map((tool) => tool.category))].map((category) => [
        category,
        catalog.filter((tool) => tool.category === category).map((tool) => tool.name)
      ])
    )
  };
}

function normalizeMcpMediaServerMode(value: 'disabled' | 'existing' | 'docker' | undefined) {
  return value === 'existing' ? ('native' as const) : value;
}

function summarize(result: unknown) {
  if (Array.isArray(result)) return { type: 'array', count: result.length };
  if (result && typeof result === 'object') return { type: 'object', keys: Object.keys(result).slice(0, 12) };
  return result;
}

function denialReason(result: Record<string, unknown>) {
  if (typeof result.error === 'string') return result.error;
  if (typeof result.message === 'string') return result.message;
  return 'The MCP action was not approved.';
}
