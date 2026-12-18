import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { StackarrEnv } from './env';
import { requestHostCapacityReport, type VerifiedCapacityReport, validateCapacityReport } from './hostCapacityReport';

const policyLimit = 512 * 1024;
const snapshotLimit = 512 * 1024;
const cacheName = 'capacity-cache.json';
const freshnessMs = 35_000;

export type StorageConnectionStatus = 'connected' | 'unverified' | 'disconnected';
type VolumeStatus = { mountPoint: string; paths: string[]; status: StorageConnectionStatus; services: string[] };
type StatusSnapshot = { status: StorageConnectionStatus; volumes: VolumeStatus[] };

export async function storagePolicyFile(env: StackarrEnv): Promise<string | null> {
  const explicit = process.env.STACKARR_STORAGE_POLICY || env.STACKARR_STORAGE_POLICY;
  if (explicit) return explicit;
  if (!env.STATE_ROOT) return null;
  const policyFile = path.join(env.STATE_ROOT, 'storage-policy.json');
  // Match the host guard: damaged or partially migrated enrollment cannot fall back to discovery/probes.
  for (const file of [
    policyFile,
    ...['storage-enrollment.json', 'storage-migration.json'].map((name) => path.join(env.STATE_ROOT, name))
  ]) {
    try {
      await fs.lstat(file);
      return policyFile;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return policyFile;
    }
  }
  return null;
}

async function readFile(file: string, limit: number) {
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit) throw new Error('Invalid storage snapshot');
    const bytes = Buffer.allocUnsafe(stat.size + 1);
    const { bytesRead } = await handle.read(bytes);
    if (bytesRead !== stat.size) throw new Error('Storage snapshot changed');
    return bytes.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse((await readFile(file, snapshotLimit)).toString('utf8'));
  } catch {
    return null;
  }
}

const policyDigest = async (file: string) =>
  createHash('sha256')
    .update(await readFile(file, policyLimit))
    .digest('hex');

const absolute = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 4096 &&
  path.isAbsolute(value) &&
  !/[\0\r\n]/.test(value) &&
  !value.split('/').some((part) => part === '.' || part === '..');
const connection = (value: unknown): value is StorageConnectionStatus =>
  value === 'connected' || value === 'unverified' || value === 'disconnected';
const timestamp = (value: unknown, now: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= now;

function parseStatus(value: unknown, digest: string, now: number): StatusSnapshot | null {
  if (!value || typeof value !== 'object') return null;
  const data = value as StatusSnapshot & { version: number; digest: string; updatedAt: number };
  if (
    data.version !== 1 ||
    data.digest !== digest ||
    !timestamp(data.updatedAt, now) ||
    !connection(data.status) ||
    !Array.isArray(data.volumes) ||
    data.volumes.length > 128
  )
    return null;
  const fresh = now - data.updatedAt <= freshnessMs;
  const volumes = new Map<string, VolumeStatus>();
  for (const v of data.volumes) {
    if (
      !v ||
      !absolute(v.mountPoint) ||
      !connection(v.status) ||
      !Array.isArray(v.paths) ||
      v.paths.length > 1024 ||
      !v.paths.every(absolute) ||
      !Array.isArray(v.services) ||
      v.services.length > 256 ||
      v.services.some((service) => typeof service !== 'string' || !service || service.length > 100)
    )
      return null;
    const previous = volumes.get(v.mountPoint);
    // Unavailable policy roots can share a mount point. Preserve the most cautious observation.
    const status = !fresh
      ? 'unverified'
      : previous?.status === 'disconnected' || v.status === 'disconnected'
        ? 'disconnected'
        : previous?.status === 'unverified'
          ? 'unverified'
          : v.status;
    volumes.set(v.mountPoint, {
      mountPoint: v.mountPoint,
      paths: [...new Set([...(previous?.paths ?? []), ...v.paths])],
      services: [...new Set([...(previous?.services ?? []), ...v.services])],
      status
    });
  }
  return { status: fresh ? data.status : 'unverified', volumes: [...volumes.values()] };
}

function parseCache(value: unknown, digest: string, now: number): VerifiedCapacityReport | null {
  if (!value || typeof value !== 'object') return null;
  const data = value as VerifiedCapacityReport & { version: number };
  return data.version === 1 &&
    data.digest === digest &&
    timestamp(data.updatedAt, now) &&
    validateCapacityReport(data.report)
    ? data
    : null;
}

async function bridgeFor(policyFile: string) {
  const bridge = path.join(path.dirname(policyFile), 'storage-bridge');
  if (!(await fs.lstat(bridge)).isDirectory()) throw new Error('Storage bridge unavailable');
  return bridge;
}

// These are display metadata only. Only an explicit refresh may use the proof protocol.
export async function readStorageSnapshot(policyFile: string) {
  try {
    const [bridge, digest] = await Promise.all([bridgeFor(policyFile), policyDigest(policyFile)]);
    const [status, capacity] = await Promise.all([
      readJson(path.join(bridge, 'storage-status.json')),
      readJson(path.join(bridge, cacheName))
    ]);
    const now = Date.now();
    return { status: parseStatus(status, digest, now), capacity: parseCache(capacity, digest, now) };
  } catch {
    return { status: null, capacity: null };
  }
}

const refreshes = new Map<string, Promise<boolean>>();
export function refreshStorageCapacity(policyFile: string): Promise<boolean> {
  const pending = refreshes.get(policyFile);
  if (pending) return pending;
  const operation = writeCapacityCache(policyFile).finally(() => refreshes.delete(policyFile));
  refreshes.set(policyFile, operation);
  return operation;
}

async function writeCapacityCache(policyFile: string) {
  let temporary: string | undefined;
  try {
    const bridge = await bridgeFor(policyFile);
    // Do not attempt a proof unless we can read a bounded, regular policy file.
    const digest = await policyDigest(policyFile);
    const proof = await requestHostCapacityReport(policyFile);
    if (!proof || proof.digest !== digest || (await policyDigest(policyFile)) !== digest) return false;
    temporary = path.join(bridge, `${cacheName}.${randomUUID()}.tmp`);
    const contents = JSON.stringify({ version: 1, ...proof });
    if (Buffer.byteLength(contents) > snapshotLimit) return false;
    await fs.writeFile(temporary, contents, { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, path.join(bridge, cacheName));
    return true;
  } catch {
    return false;
  } finally {
    if (temporary) await fs.rm(temporary, { force: true }).catch(() => {});
  }
}
