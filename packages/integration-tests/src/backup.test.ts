import assert from 'node:assert/strict';
import { execFile as execFileCallback, spawn } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFile = promisify(execFileCallback);
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const backupScript = path.join(repoRoot, 'stackarr/scripts/backup-run.sh');
const restoreScript = path.join(repoRoot, 'stackarr/scripts/restore.sh');
const backupCrypto = path.join(repoRoot, 'stackarr/scripts/backup-crypto.cjs');
const runtimeSnapshotScript = path.join(repoRoot, 'stackarr/scripts/runtime-config-snapshot.cjs');
const tsxLoader = path.join(repoRoot, 'packages/integration-tests/node_modules/tsx/dist/loader.mjs');

test('backup and restore scripts preserve the Youtarr MariaDB database explicitly', async () => {
  const [backupSource, restoreSource] = await Promise.all([
    readFile(backupScript, 'utf8'),
    readFile(restoreScript, 'utf8')
  ]);

  assert.match(backupSource, /dump_youtarr_database/);
  assert.match(backupSource, /Youtarr database dump is required, but Docker is unavailable/);
  assert.match(backupSource, /Youtarr database dump is required, but youtarr-db is not running/);
  assert.match(backupSource, /youtarr-db mariadb-dump/);
  assert.match(backupSource, /database\/youtarr/);
  assert.match(restoreSource, /--restore-youtarr/);
  assert.match(restoreSource, /restore_youtarr_database/);
  assert.match(restoreSource, /youtarr-db mariadb --user=root/);
  assert.match(restoreSource, /restore_youtarr_database\nif \[\[ "\$RESTORE_PLEX_BACKUP_MODE"/);
});

function writeRuntimeConfigDatabase(filePath: string, config: Record<string, string>) {
  const db = new DatabaseSync(filePath);
  try {
    db.exec(`
      create table app_settings (
        key text primary key,
        value text not null,
        updated_at text not null default (datetime('now'))
      );
    `);
    db.prepare('insert into app_settings (key, value) values (?, ?)').run(
      'stackarr.runtimeConfig',
      JSON.stringify(config)
    );
  } finally {
    db.close();
  }
}

async function commandExists(command: string) {
  try {
    await execFile('bash', ['-lc', `command -v ${command}`]);
    return true;
  } catch {
    return false;
  }
}

async function writeDatabaseFixture(filePath: string, fallbackContent: string) {
  if (await commandExists('sqlite3')) {
    await execFile('sqlite3', [
      filePath,
      "CREATE TABLE fixture (id INTEGER PRIMARY KEY, value TEXT); INSERT INTO fixture (value) VALUES ('backup fixture');"
    ]);
    return;
  }

  await writeFile(filePath, fallbackContent);
}

async function runFixtureBackup(mode: 'full' | 'lite', envOverrides: NodeJS.ProcessEnv = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'stackarr-backup-test-'));
  const appRoot = path.join(root, 'app');
  const configRoot = path.join(appRoot, 'config');
  const stateRoot = path.join(appRoot, 'state');
  const logRoot = path.join(appRoot, 'logs');
  const backupRoot = path.join(appRoot, 'backups');
  const plexConfigPath = path.join(root, 'plex');
  const plexPrefsPath = path.join(root, 'plex.plist');
  const jellyfinConfigPath = path.join(root, 'jellyfin');

  await mkdir(path.join(configRoot, 'lidarr/MediaCover/Albums/123'), { recursive: true });
  await mkdir(path.join(configRoot, 'lidarr/Backups/scheduled'), { recursive: true });
  await mkdir(path.join(configRoot, 'lidarr/logs'), { recursive: true });
  await mkdir(path.join(configRoot, 'lidarr/Sentry'), { recursive: true });
  await mkdir(path.join(configRoot, 'tinymediamanager/data'), { recursive: true });
  await mkdir(path.join(configRoot, 'tinymediamanager/addons'), { recursive: true });
  await mkdir(path.join(configRoot, 'tinymediamanager/cache/image'), { recursive: true });
  await mkdir(path.join(configRoot, 'tinymediamanager/backup'), { recursive: true });
  await mkdir(path.join(configRoot, 'bookorbit/postgres/pg_wal'), { recursive: true });
  await mkdir(path.join(configRoot, 'transmission/blocklists'), { recursive: true });
  await mkdir(path.join(configRoot, 'recyclarr/resources/trash-guides'), { recursive: true });
  await mkdir(path.join(configRoot, 'prowlarr/repair-20260522-zeroed-live'), { recursive: true });
  await mkdir(path.join(configRoot, 'prowlarr/Definitions/Custom'), { recursive: true });
  await mkdir(path.join(configRoot, 'questarr'), { recursive: true });
  await mkdir(path.join(configRoot, 'fileflows/data'), { recursive: true });
  await mkdir(path.join(configRoot, 'fileflows/logs'), { recursive: true });
  await mkdir(path.join(configRoot, 'fileflows/common'), { recursive: true });
  await mkdir(path.join(appRoot, 'cache/fileflows'), { recursive: true });
  await mkdir(path.join(configRoot, 'romm/config'), { recursive: true });
  await mkdir(path.join(configRoot, 'romm/assets/covers'), { recursive: true });
  await mkdir(path.join(configRoot, 'cleanuparr'), { recursive: true });
  await mkdir(path.join(configRoot, 'mosquitto/data'), { recursive: true });
  await mkdir(path.join(configRoot, 'sonarr/repair-backups'), { recursive: true });
  await mkdir(path.join(configRoot, 'sonarr4k/restore-safety-20260513-024349'), { recursive: true });
  await mkdir(path.join(stateRoot, 'torrent-archive'), { recursive: true });
  await mkdir(path.join(stateRoot, 'compose'), { recursive: true });
  await mkdir(path.join(plexConfigPath, 'Metadata/library'), { recursive: true });
  await mkdir(path.join(plexConfigPath, 'Metadata/Collections/a/collection.bundle/Contents/_combined/posters'), {
    recursive: true
  });
  await mkdir(path.join(plexConfigPath, 'Metadata/Collections/a/collection.bundle/Uploads/posters'), {
    recursive: true
  });
  await mkdir(path.join(plexConfigPath, 'Plug-in Support/Databases'), { recursive: true });
  await mkdir(path.join(jellyfinConfigPath, 'config'), { recursive: true });
  await mkdir(path.join(jellyfinConfigPath, 'data'), { recursive: true });
  await mkdir(path.join(jellyfinConfigPath, 'cache'), { recursive: true });

  await writeFile(path.join(configRoot, 'lidarr/config.xml'), '<Config />');
  await writeDatabaseFixture(path.join(configRoot, 'lidarr/lidarr.db'), 'fixture db');
  await writeFile(path.join(configRoot, 'lidarr/lidarr.db.bak.20260611123002'), 'redundant service backup');
  await writeFile(path.join(configRoot, 'lidarr/lidarr.db-wal'), 'fixture wal');
  await writeFile(path.join(configRoot, 'lidarr/lidarr.pid'), '123');
  await writeDatabaseFixture(path.join(configRoot, 'lidarr/logs.db'), 'fixture logs db');
  await writeFile(path.join(configRoot, 'lidarr/logs/lidarr.log'), 'log');
  await writeFile(path.join(configRoot, 'lidarr/Sentry/envelope'), 'crash telemetry');
  await writeFile(path.join(configRoot, 'lidarr/MediaCover/Albums/123/cover.jpg'), 'regenerated cover');
  await writeFile(path.join(configRoot, 'lidarr/Backups/scheduled/lidarr.db.zip'), 'redundant service backup');
  await writeFile(path.join(configRoot, 'tinymediamanager/data/movies.db'), 'H:2,block:11a,blockSize:1000');
  await writeFile(path.join(configRoot, 'tinymediamanager/addons/ffmpeg'), 'downloaded binary addon');
  await writeFile(path.join(configRoot, 'tinymediamanager/cache/imdb_ratings.db'), 'downloaded rating cache');
  await writeFile(path.join(configRoot, 'tinymediamanager/cache/image/poster.jpg'), 'cached image');
  await writeFile(path.join(configRoot, 'tinymediamanager/backup/tmm-backup.zip'), 'redundant service backup');
  await writeFile(
    path.join(configRoot, 'bookorbit/postgres/pg_wal/000000010000000000000001'),
    'old embedded postgres wal'
  );
  await writeFile(path.join(configRoot, 'transmission/blocklists/list.bin'), 'downloaded blocklist');
  await writeFile(path.join(configRoot, 'recyclarr/resources/trash-guides/cache.yml'), 'downloaded guide');
  await writeFile(path.join(configRoot, 'prowlarr/repair-20260522-zeroed-live/prowlarr.db'), 'stale repair copy');
  await writeFile(
    path.join(configRoot, 'prowlarr/Definitions/Custom/internetarchive-stackarr.yml'),
    'id: internetarchive-stackarr\n'
  );
  await writeDatabaseFixture(path.join(configRoot, 'questarr/sqlite.db'), 'questarr fixture db');
  await writeDatabaseFixture(path.join(configRoot, 'fileflows/data/FileFlows.sqlite'), 'fileflows fixture db');
  await writeFile(path.join(configRoot, 'fileflows/data/server.config'), 'fileflows fixture config');
  await writeDatabaseFixture(path.join(configRoot, 'fileflows/common/rebuildable.sqlite'), 'docker mod cache');
  await writeFile(path.join(configRoot, 'fileflows/logs/processing.log'), 'processing logs');
  await writeFile(path.join(appRoot, 'cache/fileflows/working.tmp'), 'in-flight scratch');
  await writeFile(path.join(configRoot, 'romm/config/config.yml'), 'filesystem: romm-library\n');
  await writeFile(path.join(configRoot, 'romm/assets/covers/custom.png'), 'custom RomM cover');
  await writeDatabaseFixture(path.join(configRoot, 'cleanuparr/cleanuparr.db'), 'cleanuparr fixture db');
  await writeFile(path.join(configRoot, 'cleanuparr/events.db'), 'malformed rebuildable event log');
  await writeFile(
    path.join(configRoot, 'mosquitto/data/mosquitto.db'),
    Buffer.from([0x00, 0x01, 0x02, 0x7f, 0x4d, 0x51, 0x54, 0x54])
  );
  await writeDatabaseFixture(path.join(configRoot, 'sonarr/repair-backups/sonarr.db'), 'manual repair backup');
  await writeDatabaseFixture(
    path.join(configRoot, 'sonarr4k/restore-safety-20260513-024349/sonarr.db'),
    'restore safety backup'
  );
  await writeFile(path.join(stateRoot, 'torrent-archive/state.txt'), 'state');
  await writeFile(path.join(stateRoot, 'questarr-romm-import.json'), '{"version":1,"games":[],"imports":{}}');
  await writeFile(
    path.join(stateRoot, 'compose/.env'),
    'ROMM_STEAMGRIDDB_API_KEY="compose-only-test-key"\nSTACKARR_VERSION="transient-version"\n'
  );
  await writeFile(path.join(plexConfigPath, 'Metadata/library/item.bundle'), 'regenerated plex metadata');
  await writeFile(
    path.join(plexConfigPath, 'Metadata/Collections/a/collection.bundle/Contents/_combined/posters/poster-hash'),
    'collection poster'
  );
  await writeFile(
    path.join(plexConfigPath, 'Metadata/Collections/a/collection.bundle/Uploads/posters/custom-poster-hash'),
    'custom collection poster'
  );
  await writeDatabaseFixture(
    path.join(plexConfigPath, 'Plug-in Support/Databases/com.plexapp.plugins.library.db'),
    'plex db'
  );
  await writeFile(
    path.join(plexConfigPath, 'Plug-in Support/Databases/com.plexapp.plugins.library.db-2026-06-21'),
    'plex internal backup'
  );
  await mkdir(path.join(plexConfigPath, 'Scanners/Credits Detection'), { recursive: true });
  await writeFile(path.join(plexConfigPath, 'Scanners/Credits Detection/model_v1.pb'), 'downloaded plex model');
  await writeFile(plexPrefsPath, 'plist');
  await writeFile(path.join(jellyfinConfigPath, 'config/system.xml'), '<ApiKey>jellyfin-fixture</ApiKey>');
  await writeDatabaseFixture(path.join(jellyfinConfigPath, 'data/jellyfin.db'), 'jellyfin db');
  await writeFile(path.join(jellyfinConfigPath, 'cache/poster.jpg'), 'regenerated jellyfin cache');
  const stackarrDatabaseFile = path.join(configRoot, 'stackarr.db');
  writeRuntimeConfigDatabase(stackarrDatabaseFile, {
    ROMM_STEAMGRIDDB_API_KEY: '',
    ENABLE_FILEFLOWS: 'true',
    FILEFLOWS_API_TOKEN: 'fileflows-token-fixture',
    STACKARR_SESSION_SECRET: 'session-secret-fixture'
  });

  const { stdout } = await execFile('bash', [backupScript], {
    cwd: repoRoot,
    env: {
      ...process.env,
      APP_ROOT: appRoot,
      CONFIG_ROOT: configRoot,
      STATE_ROOT: stateRoot,
      LOG_ROOT: logRoot,
      BACKUP_ROOT: backupRoot,
      MEDIA_ROOT: path.join(appRoot, 'media'),
      DOWNLOADS_ROOT: path.join(appRoot, 'downloads'),
      PLEX_CONFIG_PATH: plexConfigPath,
      PLEX_PREFS_PATH: plexPrefsPath,
      JELLYFIN_INSTALL_MODE: 'native',
      JELLYFIN_CONFIG_PATH: jellyfinConfigPath,
      PLEX_BACKUP_MODE: mode,
      ENABLE_BACKUP: 'true',
      BACKUP_PROGRESS_INTERVAL: '1',
      BACKUP_RETENTION_COUNT: '5',
      BACKUP_ENCRYPTION: 'none',
      STACKARR_DATABASE_FILE: stackarrDatabaseFile,
      ...envOverrides
    }
  });

  const backups = (await readdir(backupRoot)).filter(
    (name) => name.endsWith('.tar.gz') || name.endsWith('.tar.gz.enc')
  );
  assert.equal(backups.length, 1);

  const archivePath = path.join(backupRoot, backups[0]);
  const encrypted = archivePath.endsWith('.enc');
  const { stdout: listing } = encrypted
    ? await execFile('bash', [
        '-c',
        'node "$1" decrypt --key-file "$2" --input "$3" | tar -tzf -',
        'bash',
        backupCrypto,
        path.join(stateRoot, 'backup-encryption.key'),
        archivePath
      ])
    : await execFile('tar', ['-tzf', archivePath]);
  const manifestPath = listing.split('\n').find((line) => line.endsWith('/manifest.txt'));
  assert.ok(manifestPath);
  const { stdout: manifest } = encrypted
    ? await execFile('bash', [
        '-c',
        'node "$1" decrypt --key-file "$2" --input "$3" | tar -xzOf - "$4"',
        'bash',
        backupCrypto,
        path.join(stateRoot, 'backup-encryption.key'),
        archivePath,
        manifestPath
      ])
    : await execFile('tar', ['-xOf', archivePath, manifestPath]);

  async function readArchiveEntry(suffix: string) {
    const entry = listing.split('\n').find((line) => line.endsWith(suffix));
    assert.ok(entry, `Expected backup entry ending with ${suffix}`);
    const result = encrypted
      ? await execFile('bash', [
          '-c',
          'node "$1" decrypt --key-file "$2" --input "$3" | tar -xzOf - "$4"',
          'bash',
          backupCrypto,
          path.join(stateRoot, 'backup-encryption.key'),
          archivePath,
          entry
        ])
      : await execFile('tar', ['-xOf', archivePath, entry]);
    return result.stdout;
  }

  return { root, listing, manifest, stdout, archivePath, stateRoot, readArchiveEntry };
}

test('lite backups exclude rebuildable service assets', async (t) => {
  if (!(await commandExists('rsync'))) {
    t.skip('rsync is required for backup exclusions');
    return;
  }

  const fixture = await runFixtureBackup('lite');
  try {
    assert.match(fixture.listing, /\/config\/lidarr\/config\.xml\n/);
    assert.match(fixture.listing, /\/stackarr\/runtime-config\.json\n/);
    assert.match(fixture.listing, /\/stackarr\/credential-audit\.json\n/);
    assert.doesNotMatch(fixture.listing, /\/state\/compose\/\.env\n/);
    assert.match(fixture.listing, /\/jellyfin-native\/config\/system\.xml\n/);
    assert.match(fixture.listing, /\/jellyfin-native\/data\/jellyfin\.db\n/);
    assert.doesNotMatch(fixture.listing, /\/jellyfin-native\/cache\//);
    const runtimeSnapshot = JSON.parse(await fixture.readArchiveEntry('/stackarr/runtime-config.json')) as {
      runtimeConfig: Record<string, string>;
    };
    const credentialAudit = JSON.parse(await fixture.readArchiveEntry('/stackarr/credential-audit.json')) as {
      reconciledFromCompose: string[];
      credentials: Array<{ key: string; configured: boolean }>;
    };
    assert.equal(runtimeSnapshot.runtimeConfig.ROMM_STEAMGRIDDB_API_KEY, 'compose-only-test-key');
    assert.equal(runtimeSnapshot.runtimeConfig.ENABLE_FILEFLOWS, 'true');
    assert.equal(runtimeSnapshot.runtimeConfig.FILEFLOWS_API_TOKEN, 'fileflows-token-fixture');
    assert.equal(runtimeSnapshot.runtimeConfig.STACKARR_VERSION, undefined);
    assert.deepEqual(credentialAudit.reconciledFromCompose, ['ROMM_STEAMGRIDDB_API_KEY']);
    assert.deepEqual(
      credentialAudit.credentials.find(({ key }) => key === 'ROMM_STEAMGRIDDB_API_KEY'),
      { key: 'ROMM_STEAMGRIDDB_API_KEY', configured: true }
    );
    assert.deepEqual(
      credentialAudit.credentials.find(({ key }) => key === 'ROMM_IGDB_CLIENT_SECRET'),
      { key: 'ROMM_IGDB_CLIENT_SECRET', configured: false }
    );
    assert.doesNotMatch(JSON.stringify(credentialAudit), /compose-only-test-key/);
    assert.doesNotMatch(JSON.stringify(credentialAudit), /fileflows-token-fixture/);
    assert.match(fixture.stdout, /PROGRESS 2 Preparing backup staging/);
    assert.match(fixture.stdout, /PROGRESS 100 Backup archive created:/);
    assert.match(fixture.listing, /\/config\/lidarr\/lidarr\.db\n/);
    assert.match(fixture.listing, /\/config\/tinymediamanager\/data\/movies\.db\n/);
    assert.match(fixture.listing, /\/config\/questarr\/sqlite\.db\n/);
    assert.match(fixture.listing, /\/config\/fileflows\/data\/FileFlows\.sqlite\n/);
    assert.match(fixture.listing, /\/config\/fileflows\/data\/server\.config\n/);
    assert.doesNotMatch(fixture.listing, /\/fileflows\/(?:common|logs)\/|\/cache\/fileflows\//);
    assert.match(fixture.listing, /\/config\/prowlarr\/Definitions\/Custom\/internetarchive-stackarr\.yml\n/);
    assert.match(fixture.listing, /\/config\/romm\/config\/config\.yml\n/);
    assert.match(fixture.listing, /\/config\/romm\/assets\/covers\/custom\.png\n/);
    assert.match(fixture.listing, /\/state\/questarr-romm-import\.json\n/);
    assert.match(fixture.listing, /\/config\/cleanuparr\/cleanuparr\.db\n/);
    assert.match(fixture.listing, /\/config\/mosquitto\/data\/mosquitto\.db\n/);
    assert.deepEqual(
      Buffer.from(await fixture.readArchiveEntry('/config/mosquitto/data/mosquitto.db'), 'binary'),
      Buffer.from([0x00, 0x01, 0x02, 0x7f, 0x4d, 0x51, 0x54, 0x54])
    );
    assert.doesNotMatch(fixture.listing, /\/config\/cleanuparr\/events\.db\n/);
    assert.doesNotMatch(fixture.listing, /\/config\/lidarr\/MediaCover\//);
    assert.doesNotMatch(fixture.listing, /\/config\/lidarr\/Backups\//);
    assert.doesNotMatch(fixture.listing, /\/config\/lidarr\/lidarr\.db\.bak\.20260611123002\n/);
    assert.doesNotMatch(fixture.listing, /\/config\/lidarr\/logs\//);
    assert.doesNotMatch(fixture.listing, /\/config\/lidarr\/logs\.db\n/);
    assert.doesNotMatch(fixture.listing, /\/config\/lidarr\/Sentry\//);
    assert.doesNotMatch(fixture.listing, /\/config\/lidarr\/lidarr\.db-wal\n/);
    assert.doesNotMatch(fixture.listing, /\/config\/lidarr\/lidarr\.pid\n/);
    assert.doesNotMatch(fixture.listing, /\/config\/tinymediamanager\/addons\//);
    assert.doesNotMatch(fixture.listing, /\/config\/tinymediamanager\/cache\//);
    assert.doesNotMatch(fixture.listing, /\/config\/tinymediamanager\/backup\//);
    assert.doesNotMatch(fixture.listing, /\/config\/bookorbit\/postgres\//);
    assert.doesNotMatch(fixture.listing, /\/config\/transmission\/blocklists\//);
    assert.doesNotMatch(fixture.listing, /\/config\/recyclarr\/resources\//);
    assert.doesNotMatch(fixture.listing, /\/config\/prowlarr\/repair-20260522-zeroed-live\//);
    assert.doesNotMatch(fixture.listing, /\/config\/sonarr\/repair-backups\//);
    assert.doesNotMatch(fixture.listing, /\/config\/sonarr4k\/restore-safety-20260513-024349\//);
    assert.doesNotMatch(fixture.listing, /\/plex-native\/Metadata\/library\//);
    assert.doesNotMatch(
      fixture.listing,
      /\/plex-native\/Metadata\/Collections\/a\/collection\.bundle\/Contents\/_combined\/posters\/poster-hash\n/
    );
    assert.match(
      fixture.listing,
      /\/plex-native\/Metadata\/Collections\/a\/collection\.bundle\/Uploads\/posters\/custom-poster-hash\n/
    );
    assert.match(fixture.listing, /\/plex-native\/Plug-in Support\/Databases\/com\.plexapp\.plugins\.library\.db\n/);
    assert.doesNotMatch(
      fixture.listing,
      /\/plex-native\/Plug-in Support\/Databases\/com\.plexapp\.plugins\.library\.db-2026-06-21\n/
    );
    assert.doesNotMatch(fixture.listing, /\/plex-native\/Scanners\/Credits Detection\/model_v1\.pb\n/);
    assert.match(fixture.manifest, /^plex_backup_mode=lite$/m);
    assert.match(fixture.manifest, /^plex_lite_included_metadata_paths=Metadata\/Collections\/\*\/Uploads$/m);
    assert.match(fixture.manifest, /^config_excluded_rebuildable_paths=.*MediaCover/m);
    assert.match(fixture.manifest, /^config_excluded_rebuildable_paths=.*repair-\*/m);
    assert.match(fixture.manifest, /^config_excluded_rebuildable_paths=.*logs\.db\*/m);
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('encrypted backups are authenticated, private, and keep the recovery key outside the archive', async () => {
  const fixture = await runFixtureBackup('lite', { BACKUP_ENCRYPTION: 'keyfile' });
  try {
    assert.match(fixture.archivePath, /\.tar\.gz\.enc$/);
    assert.equal((await stat(fixture.archivePath)).mode & 0o777, 0o600);
    assert.equal((await stat(path.join(fixture.stateRoot, 'backup-encryption.key'))).mode & 0o777, 0o600);
    assert.doesNotMatch(fixture.listing, /backup-encryption\.key/);
    assert.match(fixture.manifest, /^archive_encryption=keyfile$/m);
    assert.match(fixture.manifest, /^portable_runtime_config=stackarr\/runtime-config\.json$/m);
    assert.match(fixture.stdout, /Store a separate copy in a password manager/);

    const encryptedBytes = await readFile(fixture.archivePath);
    encryptedBytes[Math.floor(encryptedBytes.length / 2)] ^= 0x01;
    const damagedArchivePath = `${fixture.archivePath}.damaged`;
    await writeFile(damagedArchivePath, encryptedBytes, { mode: 0o600 });
    await assert.rejects(
      execFile(process.execPath, [
        backupCrypto,
        'decrypt',
        '--key-file',
        path.join(fixture.stateRoot, 'backup-encryption.key'),
        '--input',
        damagedArchivePath
      ]),
      /archive authentication failed/
    );
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('recovery key export is tracked by key id and resets after key rotation', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'stackarr-recovery-key-test-'));
  const stateRoot = path.join(root, 'state');
  const databaseFile = path.join(root, 'stackarr.db');
  const keyPath = path.join(stateRoot, 'backup-encryption.key');

  try {
    await mkdir(stateRoot, { recursive: true });
    await writeFile(keyPath, `${Buffer.alloc(32, 7).toString('base64')}\n`, { mode: 0o644 });
    writeRuntimeConfigDatabase(databaseFile, {
      APP_ROOT: root,
      STATE_ROOT: stateRoot,
      BACKUP_ROOT: path.join(root, 'backups'),
      BACKUP_ENCRYPTION: 'keyfile'
    });

    const { stdout } = await execFile(
      process.execPath,
      [
        '--import',
        tsxLoader,
        '--input-type=module',
        '-e',
        `
          const fs = await import('node:fs/promises');
          const crypto = await import('node:crypto');
          const {
            exportBackupRecoveryKeyAction,
            getBackupRecoveryKeyStatusAction
          } = await import('./packages/core/src/actions/backups.ts');

          const before = getBackupRecoveryKeyStatusAction();
          const exported = await exportBackupRecoveryKeyAction();
          const after = getBackupRecoveryKeyStatusAction();
          const mode = (await fs.stat(process.env.RECOVERY_KEY_PATH)).mode & 0o777;
          await fs.writeFile(
            process.env.RECOVERY_KEY_PATH,
            crypto.randomBytes(32).toString('base64') + '\\n',
            { mode: 0o600 }
          );
          const rotated = getBackupRecoveryKeyStatusAction();
          console.log(JSON.stringify({
            before,
            after,
            rotated,
            mode,
            exportedFileName: exported.fileName,
            exportedMatchesKey: exported.contents.trim().length > 0 && exported.keyId === after.keyId
          }));
        `
      ],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          STACKARR_DATABASE_FILE: databaseFile,
          RECOVERY_KEY_PATH: keyPath
        }
      }
    );
    const result = JSON.parse(stdout);

    assert.equal(result.before.exported, false);
    assert.equal(result.before.keyAvailable, true);
    assert.equal(result.before.keyValid, true);
    assert.equal(result.after.exported, true);
    assert.ok(result.after.exportedAt);
    assert.equal(result.rotated.exported, false);
    assert.notEqual(result.rotated.keyId, result.after.keyId);
    assert.equal(result.mode, 0o600);
    assert.equal(result.exportedMatchesKey, true);
    assert.match(result.exportedFileName, /^stackarr-backup-recovery-key-[a-f0-9]{16}\.txt$/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('recovery key download requires dashboard reauthentication and disables caching', async () => {
  const route = await readFile(
    path.join(repoRoot, 'apps/frontend/src/app/api/v1/backup/recovery-key/route.ts'),
    'utf8'
  );
  const component = await readFile(path.join(repoRoot, 'apps/frontend/src/components/BackupRecoveryKey.tsx'), 'utf8');

  assert.match(route, /hasValidStackarrSession/);
  assert.match(route, /validateStackarrLogin/);
  assert.match(route, /'cache-control': 'no-store, max-age=0'/);
  assert.match(route, /'content-disposition': `attachment;/);
  assert.match(component, /Without it, encrypted archives cannot be fully restored/);
  assert.match(component, /currentPassword/);
});

test('backup termination tracks archive children and removes incomplete encrypted output', async () => {
  const script = await readFile(backupScript, 'utf8');

  assert.match(script, /ACTIVE_BACKUP_PIDS=/);
  assert.match(script, /trap 'terminate_backup_children 143' TERM/);
  assert.match(script, /trap 'terminate_backup_children 130' INT/);
  assert.match(script, /signal_backup_pid TERM "\$pid"/);
  assert.match(script, /ACTIVE_BACKUP_PIDS="\$command_pid \$monitor_pid"/);
  assert.match(script, /rm -f "\$ARCHIVE_PATH" "\$ARCHIVE_PATH"\.tmp-\*/);
  assert.match(script, /tar_pid="\$\(jobs -p %%\)"/);
});

test('terminating an encrypted backup stops archive children and removes partial output', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'stackarr-backup-cancel-test-'));
  const appRoot = path.join(root, 'app');
  const configRoot = path.join(appRoot, 'config');
  const stateRoot = path.join(appRoot, 'state');
  const backupRoot = path.join(appRoot, 'backups');
  const fakeBin = path.join(root, 'bin');
  const fakeTar = path.join(fakeBin, 'tar');
  const databaseFile = path.join(configRoot, 'stackarr.db');
  let child: ReturnType<typeof spawn> | undefined;

  try {
    await Promise.all([
      mkdir(configRoot, { recursive: true }),
      mkdir(stateRoot, { recursive: true }),
      mkdir(backupRoot, { recursive: true }),
      mkdir(path.join(appRoot, 'logs'), { recursive: true }),
      mkdir(fakeBin, { recursive: true })
    ]);
    writeRuntimeConfigDatabase(databaseFile, {});
    await writeFile(fakeTar, "#!/bin/bash\ntrap 'exit 143' TERM INT\nwhile true; do printf 'fixture-data\\n'; done\n");
    await chmod(fakeTar, 0o755);

    child = spawn('bash', [backupScript], {
      cwd: repoRoot,
      env: {
        ...process.env,
        PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
        APP_ROOT: appRoot,
        CONFIG_ROOT: configRoot,
        STATE_ROOT: stateRoot,
        LOG_ROOT: path.join(appRoot, 'logs'),
        BACKUP_ROOT: backupRoot,
        MEDIA_ROOT: path.join(appRoot, 'media'),
        DOWNLOADS_ROOT: path.join(appRoot, 'downloads'),
        PLEX_CONFIG_PATH: path.join(root, 'missing-plex'),
        PLEX_PREFS_PATH: path.join(root, 'missing-plex.plist'),
        JELLYFIN_INSTALL_MODE: 'disabled',
        PLEX_BACKUP_MODE: 'lite',
        ENABLE_BACKUP: 'true',
        BACKUP_PROGRESS_INTERVAL: '1',
        BACKUP_RETENTION_COUNT: '5',
        BACKUP_ENCRYPTION: 'keyfile',
        STACKARR_DATABASE_FILE: databaseFile,
        DATABASE_MODE: 'app-default'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('backup did not reach archive compression')), 15_000);
      let output = '';
      child?.stdout?.on('data', (chunk) => {
        output += chunk.toString();
        if (output.includes('Compressing backup archive started')) {
          clearTimeout(timeout);
          resolve();
        }
      });
      child?.once('error', (error) => {
        clearTimeout(timeout);
        reject(error);
      });
    });

    assert.equal(child.kill('SIGTERM'), true);
    const exitCode = await new Promise<number | null>((resolve) => child?.once('close', resolve));
    assert.notEqual(exitCode, 0);
    assert.deepEqual(
      (await readdir(backupRoot)).filter((name) => name.endsWith('.tar.gz.enc') || name.includes('.tmp-')),
      []
    );
    assert.deepEqual(await readdir(path.join(backupRoot, '.stackarr-staging')), []);
  } finally {
    child?.kill('SIGKILL');
    await rm(root, { recursive: true, force: true });
  }
});

test('terminating a backup stops pre-archive copy processes and removes staging data', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'stackarr-backup-copy-cancel-test-'));
  const appRoot = path.join(root, 'app');
  const configRoot = path.join(appRoot, 'config');
  const stateRoot = path.join(appRoot, 'state');
  const backupRoot = path.join(appRoot, 'backups');
  const fakeBin = path.join(root, 'bin');
  const fakeRsync = path.join(fakeBin, 'rsync');
  const copyPidFile = path.join(root, 'copy.pid');
  const databaseFile = path.join(configRoot, 'stackarr.db');
  let child: ReturnType<typeof spawn> | undefined;

  try {
    await Promise.all([
      mkdir(configRoot, { recursive: true }),
      mkdir(stateRoot, { recursive: true }),
      mkdir(backupRoot, { recursive: true }),
      mkdir(path.join(appRoot, 'logs'), { recursive: true }),
      mkdir(fakeBin, { recursive: true })
    ]);
    writeRuntimeConfigDatabase(databaseFile, {});
    await writeFile(path.join(configRoot, 'config.xml'), '<Config />');
    await writeFile(
      fakeRsync,
      '#!/bin/bash\nprintf \'%s\\n\' "$$" > "\${BACKUP_CANCEL_PID_FILE:?}"\ntrap \'exit 143\' TERM INT\nwhile true; do sleep 1; done\n'
    );
    await chmod(fakeRsync, 0o755);

    child = spawn('bash', [backupScript], {
      cwd: repoRoot,
      env: {
        ...process.env,
        PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
        APP_ROOT: appRoot,
        CONFIG_ROOT: configRoot,
        STATE_ROOT: stateRoot,
        LOG_ROOT: path.join(appRoot, 'logs'),
        BACKUP_ROOT: backupRoot,
        MEDIA_ROOT: path.join(appRoot, 'media'),
        DOWNLOADS_ROOT: path.join(appRoot, 'downloads'),
        PLEX_CONFIG_PATH: path.join(root, 'missing-plex'),
        PLEX_PREFS_PATH: path.join(root, 'missing-plex.plist'),
        JELLYFIN_INSTALL_MODE: 'disabled',
        PLEX_BACKUP_MODE: 'lite',
        ENABLE_BACKUP: 'true',
        BACKUP_PROGRESS_INTERVAL: '1',
        BACKUP_RETENTION_COUNT: '5',
        BACKUP_ENCRYPTION: 'none',
        BACKUP_CANCEL_PID_FILE: copyPidFile,
        STACKARR_DATABASE_FILE: databaseFile,
        DATABASE_MODE: 'app-default'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    const copyPid = await new Promise<number>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('backup did not start its configuration copy')), 15_000);
      const poll = async () => {
        try {
          const value = Number((await readFile(copyPidFile, 'utf8')).trim());
          if (Number.isInteger(value) && value > 0) {
            clearTimeout(timeout);
            resolve(value);
            return;
          }
        } catch {
          // The fixture writes the PID after the copy starts.
        }
        setTimeout(poll, 25);
      };
      void poll();
    });

    assert.equal(child.kill('SIGTERM'), true);
    const exitCode = await new Promise<number | null>((resolve) => child?.once('close', resolve));
    assert.notEqual(exitCode, 0);
    assert.throws(() => process.kill(copyPid, 0), { code: 'ESRCH' });
    assert.deepEqual(await readdir(path.join(backupRoot, '.stackarr-staging')), []);
  } finally {
    child?.kill('SIGKILL');
    await rm(root, { recursive: true, force: true });
  }
});

test('full backups keep durable state and skip rebuildable service artifacts', async () => {
  const fixture = await runFixtureBackup('full');
  try {
    assert.match(fixture.listing, /\/config\/fileflows\/data\/FileFlows\.sqlite\n/);
    assert.match(fixture.listing, /\/config\/fileflows\/data\/server\.config\n/);
    assert.doesNotMatch(fixture.listing, /\/fileflows\/(?:common|logs)\/|\/cache\/fileflows\//);
    assert.match(fixture.listing, /\/config\/lidarr\/config\.xml\n/);
    assert.match(fixture.stdout, /PROGRESS 2 Preparing backup staging/);
    assert.match(fixture.stdout, /PROGRESS 100 Backup archive created:/);
    assert.match(fixture.listing, /\/config\/lidarr\/lidarr\.db\n/);
    assert.match(fixture.listing, /\/config\/tinymediamanager\/data\/movies\.db\n/);
    assert.doesNotMatch(fixture.listing, /\/config\/lidarr\/MediaCover\/Albums\/123\/cover\.jpg\n/);
    assert.doesNotMatch(fixture.listing, /\/config\/lidarr\/Backups\/scheduled\/lidarr\.db\.zip\n/);
    assert.doesNotMatch(fixture.listing, /\/config\/tinymediamanager\/cache\/imdb_ratings\.db\n/);
    assert.doesNotMatch(fixture.listing, /\/config\/tinymediamanager\/cache\/image\/poster\.jpg\n/);
    assert.doesNotMatch(fixture.listing, /\/config\/transmission\/blocklists\/list\.bin\n/);
    assert.doesNotMatch(fixture.listing, /\/config\/prowlarr\/repair-20260522-zeroed-live\/prowlarr\.db\n/);
    assert.match(fixture.listing, /\/plex-native\/Metadata\/library\/item\.bundle\n/);
    assert.doesNotMatch(
      fixture.listing,
      /\/plex-native\/Plug-in Support\/Databases\/com\.plexapp\.plugins\.library\.db-2026-06-21\n/
    );
    assert.match(fixture.manifest, /^plex_backup_mode=full$/m);
    assert.match(fixture.manifest, /^config_excluded_rebuildable_paths=.*MediaCover/m);
    assert.match(fixture.manifest, /^plex_excluded_rebuildable_paths=.*dated Plex database snapshots/m);
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('rsync partial transfer fails closed with its original status and diagnostics', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'stackarr-rsync-partial-test-'));
  const source = await readFile(backupScript, 'utf8');
  const functions = source.slice(
    source.indexOf('rsync_errors_are_transient() {'),
    source.indexOf('lite_config_path_excluded() {')
  );
  assert.match(functions, /rsync_copy_tree\(\)/);
  try {
    const rsync = path.join(root, 'rsync');
    await writeFile(rsync, '#!/bin/sh\necho "rsync: No file descriptors available (24)" >&2\nexit 23\n');
    await chmod(rsync, 0o755);
    const { stdout, stderr } = await execFile(
      'bash',
      [
        '-c',
        `
      set -Eeuo pipefail
      warn() { printf 'WARNING %s\\n' "$*"; }
      ${functions}
      if rsync_copy_tree "$1/" "$2/"; then
        printf 'UNEXPECTED_SUCCESS\\n'
        exit 99
      else
        status=$?
      fi
      printf 'STATUS=%s\\n' "$status"
    `,
        'bash',
        root,
        path.join(root, 'destination')
      ],
      { env: { ...process.env, PATH: `${root}:${process.env.PATH ?? ''}` } }
    );
    assert.match(stdout, /STATUS=23/);
    assert.doesNotMatch(stdout, /UNEXPECTED_SUCCESS|Backup copy skipped transient/);
    assert.match(stderr, /No file descriptors available/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Plex retries an interrupted openrsync stream only on a clean subsequent copy', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'stackarr-plex-eof-'));
  const source = await readFile(backupScript, 'utf8');
  const functions = source.slice(
    source.indexOf('rsync_errors_are_transient() {'),
    source.indexOf('lite_config_path_excluded() {')
  );
  try {
    const script = `set -Eeuo pipefail
      warn() { :; }
      sleep() { :; }
      ${functions}
      PLEX_CONFIG_PATH="$1"
      count=0
      rsync() {
        count=$((count + 1))
        [[ "$2" == --bwlimit=65536 && "$3" == --exclude && "$4" == 'Logs/' ]] || return 91
        if [[ "$count" -gt 1 && "$scenario" == recover ]]; then return 0; fi
        if [[ "$count" -gt 1 && "$scenario" == vanished ]]; then echo 'file has vanished: test' >&2; return 24; fi
        echo 'rsync(82057): error: unexpected end of file' >&2
        if [[ "$scenario" == mixed ]]; then echo 'Input/output error' >&2; fi
        return 1
      }
      scenario="$2"
      rc=0
      rsync_copy_tree "$1/" "$1/dst/" --exclude Logs/ || rc=$?
      echo "$rc:$count"`;
    for (const [scenario, expected] of [
      ['recover', '0:2'],
      ['persist', '1:3'],
      ['mixed', '1:1'],
      ['vanished', '24:2']
    ] as const) {
      const { stdout, stderr } = await execFile('bash', ['-c', script, 'bash', root, scenario]);
      assert.equal(stdout.trim(), expected);
      if (scenario === 'persist' || scenario === 'mixed') assert.match(stderr, /unexpected end of file/);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Plex critical copy retries transient ENOMEM but never accepts a persistent partial tree', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'stackarr-plex-partial-test-'));
  const source = await readFile(backupScript, 'utf8');
  const functions = source.slice(
    source.indexOf('rsync_errors_are_transient() {'),
    source.indexOf('lite_config_path_excluded() {')
  );
  const fakeRsync = path.join(root, 'rsync');
  const countFile = path.join(root, 'count');
  const script = `set -Eeuo pipefail
    warn() { :; }
    ${functions}
    PLEX_CONFIG_PATH="$1"
    if rsync_copy_tree "$1/" "$2/"; then echo SUCCESS; else echo "STATUS=$?"; fi
  `;
  try {
    await writeFile(
      fakeRsync,
      `#!/bin/sh
count=$(cat "$COUNT_FILE" 2>/dev/null || printf 0)
count=$((count + 1))
printf '%s' "$count" > "$COUNT_FILE"
case "$*" in *--bwlimit=65536*) ;; *) echo 'missing Plex rate limit' >&2; exit 91;; esac
if [ "$FAIL_ALWAYS" = 1 ] || [ "$count" -lt 3 ]; then
  echo 'rsync: read thumbnail: Out of memory (12)' >&2
  exit 23
fi
exit 0
`
    );
    await chmod(fakeRsync, 0o755);
    const env = { ...process.env, PATH: `${root}:${process.env.PATH ?? ''}`, COUNT_FILE: countFile };
    const recovered = await execFile('bash', ['-c', script, 'bash', root, path.join(root, 'dst')], {
      env: { ...env, FAIL_ALWAYS: '0' }
    });
    assert.match(recovered.stdout, /SUCCESS/);
    assert.equal(await readFile(countFile, 'utf8'), '3');
    await writeFile(countFile, '0');
    const failed = await execFile('bash', ['-c', script, 'bash', root, path.join(root, 'dst')], {
      env: { ...env, FAIL_ALWAYS: '1' }
    });
    assert.match(failed.stdout, /STATUS=23/);
    assert.match(failed.stderr, /Out of memory \(12\)/);
    assert.equal(await readFile(countFile, 'utf8'), '3');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('backup fails instead of archiving an unreadable SQLite database', async (t) => {
  if (!(await commandExists('sqlite3'))) {
    t.skip('sqlite3 is required for SQLite snapshot validation');
    return;
  }

  const root = await mkdtemp(path.join(tmpdir(), 'stackarr-backup-corrupt-test-'));
  const appRoot = path.join(root, 'app');
  const configRoot = path.join(appRoot, 'config');
  const stateRoot = path.join(appRoot, 'state');
  const logRoot = path.join(appRoot, 'logs');
  const backupRoot = path.join(appRoot, 'backups');

  await mkdir(path.join(configRoot, 'pulsarr/db'), { recursive: true });
  await writeFile(path.join(configRoot, 'pulsarr/db/pulsarr.db'), Buffer.from('SQLite format 3\0corrupt fixture'));
  const stackarrDatabaseFile = path.join(configRoot, 'stackarr.db');
  writeRuntimeConfigDatabase(stackarrDatabaseFile, { ENABLE_BACKUP: 'true' });

  try {
    let error: { stderr?: string } | undefined;
    try {
      await execFile('bash', [backupScript], {
        cwd: repoRoot,
        env: {
          ...process.env,
          APP_ROOT: appRoot,
          CONFIG_ROOT: configRoot,
          STATE_ROOT: stateRoot,
          LOG_ROOT: logRoot,
          BACKUP_ROOT: backupRoot,
          MEDIA_ROOT: path.join(appRoot, 'media'),
          DOWNLOADS_ROOT: path.join(appRoot, 'downloads'),
          PLEX_CONFIG_PATH: path.join(root, 'missing-plex'),
          PLEX_PREFS_PATH: path.join(root, 'missing-plex.plist'),
          PLEX_BACKUP_MODE: 'lite',
          ENABLE_BACKUP: 'true',
          BACKUP_PROGRESS_INTERVAL: '1',
          BACKUP_RETENTION_COUNT: '5',
          BACKUP_ENCRYPTION: 'none',
          STACKARR_DATABASE_FILE: stackarrDatabaseFile
        }
      });
    } catch (caught) {
      error = caught as { stderr?: string };
    }

    assert.ok(error);
    assert.match(error.stderr ?? '', /Could not create a consistent SQLite backup/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('portable runtime snapshot falls back to generated Compose state when PostgreSQL is host-inaccessible', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'stackarr-runtime-snapshot-fallback-test-'));
  const composeEnvFile = path.join(root, 'compose.env');
  const snapshotFile = path.join(root, 'runtime-config.json');
  const auditFile = path.join(root, 'credential-audit.json');

  try {
    await writeFile(
      composeEnvFile,
      [
        'ENABLE_ROMM="true"',
        'ROMM_STEAMGRIDDB_API_KEY="compose-fallback-key"',
        'ENABLE_YOUTARR="true"',
        'YOUTARR_ADMIN_PASSWORD="youtarr-fallback-password"',
        'STACKARR_VERSION="transient-version"',
        'STACKARR_STORAGE_POLICY="/old-host/state/storage-policy.json"',
        'STACKARR_STORAGE_DOCKER="/old-host/bin/docker"',
        ''
      ].join('\n')
    );

    const { stdout } = await execFile(
      process.execPath,
      [
        runtimeSnapshotScript,
        'create',
        '--output',
        snapshotFile,
        '--audit-output',
        auditFile,
        '--compose-env',
        composeEnvFile
      ],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          PATH: '/usr/bin:/bin',
          STACKARR_DATABASE_FILE: path.join(root, 'missing.db'),
          STACKARR_DATABASE_URL: 'postgresql://unavailable:unavailable@127.0.0.1:1/unavailable'
        }
      }
    );

    const snapshot = JSON.parse(await readFile(snapshotFile, 'utf8')) as {
      runtimeConfig: Record<string, string>;
    };
    const audit = JSON.parse(await readFile(auditFile, 'utf8')) as { source: string };
    assert.equal(snapshot.runtimeConfig.ROMM_STEAMGRIDDB_API_KEY, 'compose-fallback-key');
    assert.equal(snapshot.runtimeConfig.ENABLE_YOUTARR, 'true');
    assert.equal(snapshot.runtimeConfig.YOUTARR_ADMIN_PASSWORD, 'youtarr-fallback-password');
    assert.equal(snapshot.runtimeConfig.STACKARR_VERSION, undefined);
    assert.equal(snapshot.runtimeConfig.STACKARR_STORAGE_POLICY, undefined);
    assert.equal(snapshot.runtimeConfig.STACKARR_STORAGE_DOCKER, undefined);
    assert.equal(audit.source, 'compose-fallback');
    assert.match(stdout, /from compose-fallback/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
