'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const projectName = /^[a-z0-9][a-z0-9_-]*$/;
const serviceName = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
const fullId = /^[a-f0-9]{64}$/;
const timestamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/;
const conditions = new Set(['service_started', 'service_healthy', 'service_completed_successfully']);
const states = new Set(['created', 'running', 'paused', 'restarting', 'exited', 'dead', 'removing']);
const oneShots = new Set(['app-updater', 'image-cleanup', 'warp-resolver-init', 'database-init', 'warp-client-init']);
const privacyServices = new Set(['transmission', 'qbittorrent', 'prowlarr', 'flaresolverr']);
const dataPrefix = '/System/Volumes/Data';

function requireKnown(ok, message) {
  if (!ok) throw new Error(`Storage containment: ${message}`);
}

function docker(args, input) {
  try {
    return execFileSync(process.env.STACKARR_STORAGE_DOCKER || 'docker', args, {
      encoding: 'utf8',
      timeout: 60000,
      maxBuffer: 4 * 1024 * 1024,
      input,
      stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe']
    });
  } catch {
    // Docker errors can include host paths and do not prove the write succeeded.
    throw new Error(`Storage containment: Docker ${args[0]} could not be confirmed`);
  }
}

const label = (suffix) => `{{json (index .Config.Labels "com.docker.compose.${suffix}")}}`;
const inspectFormat = `[${[
  '{{json .Id}}',
  ...['project', 'service', 'oneoff', 'depends_on'].map(label),
  ...[
    'Name',
    'State.Status',
    'State.Running',
    'State.StartedAt',
    'State.FinishedAt',
    'State.ExitCode',
    'State.OOMKilled'
  ].map((field) => `{{json .${field}}}`),
  '{{with index .State "Health"}}{{json .Status}}{{else}}""{{end}}',
  ...['RestartPolicy.Name', 'NetworkMode', 'IpcMode', 'PidMode', 'VolumesFrom'].map(
    (field) => `{{json .HostConfig.${field}}}`
  ),
  '{{json .Mounts}}'
].join(',')}]`;

function canonical(value) {
  return (
    typeof value === 'string' &&
    value.startsWith('/') &&
    !value.startsWith('//') &&
    !/[\0\r\n]/.test(value) &&
    path.posix.resolve(value) === value
  );
}
const within = (child, parent) => child === parent || child.startsWith(parent === '/' ? '/' : `${parent}/`);
const overlaps = (a, b) => within(a, b) || within(b, a);
const active = (item) => item.running || item.status === 'restarting';

function parseRow(line, expected, project) {
  const tuple = JSON.parse(line);
  requireKnown(Array.isArray(tuple) && tuple.length === 19, 'invalid Docker inspection');
  const [
    id,
    owner,
    service,
    oneoff,
    depends,
    name,
    status,
    running,
    started,
    finished,
    code,
    oom,
    health,
    restart,
    network,
    ipc,
    pid,
    volumesFrom,
    mounts
  ] = tuple;
  requireKnown(
    id === expected &&
      owner === project &&
      typeof service === 'string' &&
      serviceName.test(service) &&
      ['False', 'True', 'false', 'true'].includes(oneoff) &&
      typeof name === 'string' &&
      /^\/[a-zA-Z0-9_.-]+$/.test(name),
    'unexpected Compose identity'
  );
  requireKnown(
    states.has(status) &&
      typeof running === 'boolean' &&
      (status === 'restarting' || running === ['running', 'paused'].includes(status)) &&
      typeof started === 'string' &&
      timestamp.test(started) &&
      typeof finished === 'string' &&
      timestamp.test(finished) &&
      Number.isInteger(code) &&
      typeof oom === 'boolean' &&
      ['', 'none', 'starting', 'healthy', 'unhealthy'].includes(health) &&
      ['', 'no', 'always', 'on-failure', 'unless-stopped'].includes(restart),
    'invalid Docker lifecycle state'
  );
  requireKnown(
    typeof depends === 'string' &&
      [network, ipc, pid].every((mode) => typeof mode === 'string') &&
      (volumesFrom === null || Array.isArray(volumesFrom)) &&
      Array.isArray(mounts),
    'missing Docker topology'
  );
  const binds = [];
  for (const mount of mounts) {
    requireKnown(
      ['bind', 'volume', 'tmpfs', 'image', 'npipe', 'cluster'].includes(mount?.Type),
      'unknown Docker mount type'
    );
    if (mount.Type === 'bind') {
      requireKnown(canonical(mount.Source), 'unusable Docker bind source');
      binds.push(mount.Source);
    }
  }
  return {
    id,
    service,
    oneoff: oneoff.toLowerCase() === 'true',
    depends,
    name,
    status,
    running,
    started,
    finished,
    code,
    oom,
    health,
    restart,
    network,
    ipc,
    pid,
    volumesFrom,
    binds
  };
}

function inspect(ids, project, run) {
  if (!ids.length) return [];
  const lines = run(['inspect', '--type', 'container', '--format', inspectFormat, ...ids])
    .trim()
    .split('\n');
  requireKnown(lines.length === ids.length, 'incomplete Docker inspection');
  return lines.map((line, i) => parseRow(line, ids[i], project));
}

function inventory(project, run) {
  requireKnown(typeof project === 'string' && projectName.test(project), 'invalid Compose project');
  const ids = run(['ps', '-aq', '--no-trunc', '--filter', `label=com.docker.compose.project=${project}`])
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  requireKnown(ids.every((id) => fullId.test(id)) && new Set(ids).size === ids.length, 'invalid Docker inventory');
  return inspect(ids, project, run);
}

function topology(rows) {
  const byService = new Map();
  for (const item of rows) {
    if (item.oneoff) continue; // A Compose run is not a provider of its service.
    if (!byService.has(item.service)) byService.set(item.service, []);
    byService.get(item.service).push(item);
  }
  function reference(ref) {
    const found = rows.filter(
      ({ id, name }) => ref === name.slice(1) || ref === name || (/^[a-f0-9]{12,64}$/.test(ref) && id.startsWith(ref))
    );
    requireKnown(found.length === 1, 'unverifiable shared Docker namespace or volumes');
    return found;
  }
  return new Map(
    rows.map((item) => {
      const dependencies = [];
      for (const dep of item.depends ? item.depends.split(',') : []) {
        const [service, condition, restart, ...extra] = dep.split(':');
        requireKnown(
          serviceName.test(service) &&
            conditions.has(condition) &&
            (restart === undefined || ['true', 'false'].includes(restart)) &&
            !extra.length,
          'invalid Compose dependency'
        );
        dependencies.push({ condition, providers: byService.get(service) || [] });
      }
      for (const mode of [item.network, item.ipc, item.pid]) {
        if (mode.startsWith('container:'))
          dependencies.push({ condition: 'service_started', providers: reference(mode.slice('container:'.length)) });
        else requireKnown(!mode.startsWith('service:'), 'unresolved Compose namespace');
      }
      for (const entry of item.volumesFrom || []) {
        requireKnown(
          typeof entry === 'string' && /^[-a-zA-Z0-9_./]+(?::(?:ro|rw))?$/.test(entry),
          'invalid Docker volumes-from'
        );
        dependencies.push({ condition: 'service_started', providers: reference(entry.split(':')[0]) });
      }
      return [item.id, dependencies];
    })
  );
}

function mountPaths(roots) {
  requireKnown(Array.isArray(roots), 'invalid affected roots');
  const candidates = new Set();
  for (const root of roots) {
    requireKnown(
      root &&
        [root.path, root.realPath, root.mountPoint].every(canonical) &&
        within(root.realPath, root.mountPoint) &&
        typeof root.uuid === 'string' &&
        root.uuid &&
        typeof root.filesystem === 'string' &&
        root.filesystem,
      'invalid affected root identity'
    );
    for (const value of [root.path, root.realPath, root.mountPoint]) candidates.add(value);
    // macOS's physical Data-volume path and its logical firmlink spelling are
    // equivalent for already-enrolled roots; do not resolve external paths here.
    if (root.mountPoint === dataPrefix && root.realPath.startsWith(`${dataPrefix}/`))
      candidates.add(root.realPath.slice(dataPrefix.length));
  }
  return [...candidates];
}

function impacted(rows, graph, paths) {
  const consumers = new Map(rows.map((item) => [item.id, new Set()]));
  for (const item of rows)
    for (const { providers } of graph.get(item.id))
      for (const provider of providers) consumers.get(provider.id).add(item);
  const visited = new Set();
  const visiting = new Set();
  const order = [];
  function visit(item) {
    if (visited.has(item.id)) return;
    requireKnown(!visiting.has(item.id), 'cycle in affected Compose dependencies');
    visiting.add(item.id);
    for (const consumer of consumers.get(item.id)) visit(consumer);
    visiting.delete(item.id);
    visited.add(item.id);
    order.push(item); // Stop consumers before their providers.
  }
  for (const item of rows) if (item.binds.some((source) => paths.some((root) => overlaps(source, root)))) visit(item);
  return order;
}

function policyDigest(file) {
  requireKnown(canonical(file) && fs.lstatSync(file).isFile(), 'invalid containment policy file');
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function incidentDigest(file, project, roots) {
  requireKnown(canonical(file) && fs.lstatSync(file).isFile(), 'invalid containment policy file');
  const data = fs.readFileSync(file);
  const policy = JSON.parse(data);
  requireKnown(
    policy?.version === 1 &&
      (policy.project === undefined || policy.project === project) &&
      Array.isArray(policy.roots) &&
      roots.every((root) =>
        policy.roots.some(
          (enrolled) =>
            enrolled &&
            ['path', 'realPath', 'mountPoint', 'uuid', 'filesystem'].every((key) => enrolled[key] === root[key])
        )
      ),
    'affected roots do not match the enrolled lifecycle policy'
  );
  return createHash('sha256').update(data).digest('hex');
}

function receiptPath(file, id, create = false) {
  const dir = path.join(path.dirname(file), 'storage-containment');
  if (create && !fs.existsSync(dir)) {
    try {
      fs.mkdirSync(dir, { mode: 0o700 });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  const stat = fs.lstatSync(dir);
  requireKnown(stat.isDirectory() && (stat.mode & 0o077) === 0, 'untrusted containment receipt directory');
  return path.join(dir, `${id}.json`);
}

function recordStop(file, digest, project, item) {
  const target = receiptPath(file, item.id, true);
  const tmp = `${target}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(
      tmp,
      JSON.stringify({
        version: 1,
        project,
        digest,
        id: item.id,
        service: item.service,
        started: item.started,
        finished: item.finished
      }),
      { flag: 'wx', mode: 0o600, flush: true }
    );
    fs.renameSync(tmp, target);
    const dir = fs.openSync(path.dirname(target), 'r');
    try {
      fs.fsyncSync(dir);
    } finally {
      fs.closeSync(dir);
    }
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function stop(item, run, needsReceipt) {
  if (!needsReceipt) {
    run(['stop', '--time', '30', item.id]);
    return true;
  }
  // The CLI reports success both for stopping a container (204) and for one
  // already stopped (304). Keep the raw status before assigning stop intent.
  const response = run(
    ['system', 'dial-stdio'],
    `POST /containers/${item.id}/stop?t=30 HTTP/1.1\r\nHost: docker\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`
  );
  const status = /^HTTP\/1\.[01] (204|304) [^\r\n]*\r\n[\s\S]*\r\n\r\n/.exec(response)?.[1];
  requireKnown(status, 'Docker stop response could not be confirmed');
  return status === '204';
}

// `roots` are the confirmed unsafe lifecycle records, never observations. The
// host monitor may pass its internal policy file to enable explicit recovery.
function contain(project, roots, { run = docker, policyFile } = {}) {
  const paths = mountPaths(roots);
  if (!paths.length) return [];
  const rows = inventory(project, run);
  const affected = impacted(rows, topology(rows), paths).filter(active);
  const digest = affected.length && policyFile ? incidentDigest(policyFile, project, roots) : null;
  const stopped = new Set();
  for (const item of affected) {
    let [live] = inspect([item.id], project, run);
    if (!active(live)) continue; // A concurrent operator stop does not earn a receipt.
    if (live.restart !== 'no') {
      run(['update', '--restart=no', live.id]);
      [live] = inspect([live.id], project, run);
      requireKnown(live.restart === 'no', 'restart disable not confirmed');
      if (!active(live)) continue;
    }
    const recoverable = Boolean(digest) && live.status === 'running' && !live.oneoff && !oneShots.has(live.service);
    const acted = stop(live, run, recoverable);
    const [after] = inspect([live.id], project, run);
    requireKnown(!active(after) && after.restart === 'no', 'Docker stop not confirmed');
    if (!acted) continue;
    stopped.add(after.service);
    if (
      recoverable &&
      after.status === 'exited' &&
      !after.oom &&
      after.started === live.started &&
      after.finished !== live.finished &&
      Date.parse(after.finished) >= Date.parse(after.started) &&
      policyDigest(policyFile) === digest
    ) {
      recordStop(policyFile, digest, project, after);
    }
  }
  // Detect recreation or a race with a manual start, even if no target was
  // running in the initial snapshot. Never silently claim containment in that case.
  const final = inventory(project, run);
  requireKnown(!impacted(final, topology(final), paths).some(active), 'affected Docker containers are still active');
  return [...stopped];
}

function readReceipt(file, id, project, digest) {
  const target = receiptPath(file, id);
  const stat = fs.lstatSync(target, { throwIfNoEntry: false });
  requireKnown(stat?.isFile() && stat.size < 4096 && (stat.mode & 0o077) === 0, 'no trusted guard stop receipt');
  const receipt = JSON.parse(fs.readFileSync(target, 'utf8'));
  requireKnown(
    receipt?.version === 1 && receipt.id === id && receipt.project === project && receipt.digest === digest,
    'guard stop receipt does not match current policy and project'
  );
  return receipt;
}

function verifyStop(item, receipt) {
  requireKnown(
    item &&
      item.id === receipt.id &&
      item.service === receipt.service &&
      item.status === 'exited' &&
      !item.running &&
      item.restart === 'no' &&
      !item.oneoff &&
      !oneShots.has(item.service) &&
      !item.oom &&
      item.started === receipt.started &&
      item.finished === receipt.finished,
    'recorded Docker stop has changed'
  );
}

// This is never called by the watcher. The operator selects exact receipt IDs,
// excluding any service they want to keep stopped. Docker does not record a new
// stop transition when an operator repeats `docker stop` on an exited container.
async function recover(policyFile, ids, { run = docker, control = require('./storage-control.cjs') } = {}) {
  requireKnown(
    Array.isArray(ids) &&
      ids.length &&
      ids.every((id) => typeof id === 'string' && fullId.test(id)) &&
      new Set(ids).size === ids.length,
    'select exact guard-stopped IDs to recover'
  );
  const digest = policyDigest(policyFile);
  const project = control.projectName(policyFile);
  const receipts = ids.map((id) => readReceipt(policyFile, id, project, digest));
  const selected = new Set(ids);
  const verified = [];
  function snapshot() {
    const rows = inventory(project, run);
    requireKnown(
      control.projectName(policyFile) === project && policyDigest(policyFile) === digest,
      'policy or project changed during recovery'
    );
    return [new Map(rows.map((item) => [item.id, item])), topology(rows)];
  }
  function satisfied(condition, provider) {
    if (condition === 'service_completed_successfully')
      return provider.status === 'exited' && provider.code === 0 && !provider.oom;
    return provider.status === 'running' && (condition !== 'service_healthy' || provider.health === 'healthy');
  }
  function verifyPrivacy(item, rows) {
    // Exact-ID startup does not reapply or verify host VPN rules. Leave
    // privacy-routed workloads to their existing guarded operator workflow.
    if (privacyServices.has(item.service)) {
      requireKnown(
        !item.network.startsWith('container:') &&
          ![...rows.values()].some((r) => ['warp', 'gluetun'].includes(r.service)) &&
          !fs.lstatSync(path.join(path.dirname(policyFile), 'warp-routing-active'), { throwIfNoEntry: false }),
        'privacy-routed service needs managed recovery'
      );
    }
  }
  const [original, graph] = snapshot();
  const plan = [];
  const visiting = new Set();
  const visited = new Set();
  const byId = new Map(receipts.map((receipt) => [receipt.id, receipt]));
  function planStart(receipt) {
    if (visited.has(receipt.id)) return;
    requireKnown(!visiting.has(receipt.id), 'cycle in recovery dependencies');
    visiting.add(receipt.id);
    const item = original.get(receipt.id);
    verifyStop(item, receipt);
    verifyPrivacy(item, original);
    for (const { condition, providers } of graph.get(receipt.id)) {
      requireKnown(providers.length, 'missing recovery dependency');
      for (const provider of providers) {
        if (satisfied(condition, provider)) continue;
        requireKnown(
          condition !== 'service_completed_successfully' && selected.has(provider.id),
          'dependency is stopped or not ready; no implicit start'
        );
        planStart(byId.get(provider.id));
      }
    }
    visiting.delete(receipt.id);
    visited.add(receipt.id);
    plan.push(receipt);
  }
  receipts.forEach(planStart); // Validate every selection before the first start.
  for (const receipt of plan) {
    control.checkHost(policyFile);
    await control.checkGuest(policyFile);
    const provedAt = performance.now();
    const [rows, currentDeps] = snapshot();
    const item = rows.get(receipt.id);
    verifyStop(item, receipt);
    verifyPrivacy(item, rows);
    for (const { condition, providers } of currentDeps.get(receipt.id))
      requireKnown(
        providers.length && providers.every((provider) => satisfied(condition, provider)),
        'recovery dependency not ready'
      );
    control.checkHost(policyFile);
    requireKnown(
      policyDigest(policyFile) === digest && performance.now() - provedAt < 5000,
      'policy or proof changed before recovery'
    );
    run(['start', item.id]);
    const [started] = inspect([item.id], project, run);
    requireKnown(
      started.status === 'running' && started.restart === 'no' && started.started !== item.started,
      'explicit recovery start not confirmed'
    );
    fs.unlinkSync(receiptPath(policyFile, item.id));
    verified.push(item.service);
  }
  return verified;
}

module.exports = { contain, recover };

if (require.main === module) {
  const [action, file, approval, ...ids] = process.argv.slice(2);
  if (action !== 'recover' || approval !== '--yes' || !ids.length) {
    console.error('Usage: storage-containment.cjs recover /absolute/policy.json --yes GUARD_STOPPED_ID [...]');
    process.exitCode = 1;
  } else {
    recover(file, ids)
      .then((names) => console.log(`Recovered: ${names.join(', ')}`))
      .catch(() => {
        console.error('Storage recovery denied or unconfirmed. Check storage proof, receipts, and dependency state.');
        process.exitCode = 1;
      });
  }
}
