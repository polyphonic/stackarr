// Mount events drive identity checks. Only internal control files and the
// request mailbox are inspected on a timer (guest bind events can be lost).
const fs = require('node:fs');
const path = require('node:path');
const policy = require('./storage-policy.cjs');

const BUSY_GRACE_MS = 120000;
const RETRY_MS = 5000;
const MAX_RETRY_MS = 30000;
const RECHECK_MS = 20 * 60000;

function schedule(pulse) {
  const timer = setInterval(pulse, 1000);
  return () => clearInterval(timer);
}

function watch(file, adapters = {}) {
  const control = require('./storage-control.cjs');
  const project = control.projectName(file);
  const {
    subscribe = require('./storage-events.cjs').subscribe,
    mountTable = require('./storage-events.cjs').mountTable,
    verify = policy.verifyRoot,
    checkProof = control.checkHost,
    contain = require('./storage-containment.cjs').contain,
    stopProject = control.stopNamedProject,
    log = console.error,
    now = Date.now
  } = adapters;
  const clock = adapters.now || (() => performance.now());
  const bridge = control.bridgeDir(file);
  const groups = new Map();
  let armed = false;
  let healthy = false;
  let generation = 0;
  let unsubscribe;
  let retryAt = 0;
  let readyBy = 0;
  let lastPublished = -Infinity;
  let fingerprint;
  let closed = false;
  let lastEvent;

  function publish() {
    const volumes = Array.from(groups.values(), (group) => ({
      mountPoint: group.mountPoint,
      paths: group.entries.map(({ root }) => root.path),
      status: healthy ? group.status : 'unverified',
      ...(healthy && group.busy ? { busy: true } : {}),
      services: group.services
    }));
    let status = 'connected';
    if (!healthy || volumes.some((v) => v.status === 'unverified')) status = 'unverified';
    if (volumes.some((v) => v.status === 'disconnected')) status = 'disconnected';
    try {
      if (!fs.lstatSync(bridge).isDirectory()) throw new Error('Invalid bridge');
      control.atomic(path.join(bridge, 'storage-status.json'), {
        version: 1,
        digest: fingerprint,
        updatedAt: now(),
        status,
        volumes
      });
      lastPublished = now();
    } catch {
      // Status is advisory. A failed publication never grants a storage proof.
      log('Storage status publication unavailable.');
    }
  }

  function graceFor(group) {
    return group.busy ? BUSY_GRACE_MS : control.TRANSIENT_GRACE_MS;
  }

  function groupFor(mountPoint) {
    const group = { mountPoint, entries: [], services: [], status: 'unverified', retryAt: 0 };
    group.tick = control.createWatchGuard(project, {
      log,
      now: clock,
      graceMs: () => graceFor(group),
      check() {
        if (group.failure) throw group.failure;
      },
      stop() {
        const roots = group.entries.filter((e) => e.required).map((e) => e.root);
        if (!roots.length) return 0;
        try {
          group.services = contain(project, roots, { policyFile: file });
          return group.services.length;
        } catch {
          // A missing Docker inventory is not evidence of zero affected writers.
          log('Cannot establish affected writers. Applying project safety stop.');
          return stopProject(project);
        }
      }
    });
    return group;
  }

  function inspect(group, table, force, failedProof) {
    const { mountPoint, entries } = group;
    const related = table.filter(
      (row) =>
        row.mountPoint === mountPoint ||
        entries.some(
          ({ root }) =>
            row.mountPoint !== '/' &&
            (root.realPath.startsWith(`${row.mountPoint}/`) || row.mountPoint === root.realPath)
        )
    );
    const signature = JSON.stringify(related);
    if (!force && signature === group.signature) return;
    const sameMount = signature === group.signature;
    group.signature = signature;
    group.failure = undefined;
    group.status = 'connected';
    const row = related.find((item) => item.mountPoint === mountPoint);
    if (!row) {
      group.status = 'disconnected';
      group.failure = Object.assign(new Error('storage root volume identity changed or mount unavailable'), {
        storageFailureKind: 'unsafe'
      });
    } else {
      for (const { root, required, index } of entries) {
        try {
          if (required && row.readOnly) throw new Error('volume is read-only');
          if (required && index === failedProof?.storageRootIndex) throw failedProof;
          verify(root, { allowReadOnly: !required });
        } catch (error) {
          group.status = 'unverified';
          if (!required) continue;
          // A timeout cannot hide an unsafe or non-timeout failure on a sibling path.
          if (
            !group.failure ||
            control.unsafeHostFailure(error) ||
            (!control.unsafeHostFailure(group.failure) && group.failure.code === 'ETIMEDOUT')
          ) {
            group.failure = error;
          }
        }
      }
    }
    updateGuard(group, sameMount && Boolean(row?.device) && row.readOnly === false);
  }

  function updateGuard(group, unchanged) {
    const timedOut = group.failure?.code === 'ETIMEDOUT' && !control.unsafeHostFailure(group.failure);
    // Only a successful probe can earn the longer window. A new device,
    // cold start, listener gap or a mixed failure streak cannot earn it.
    group.busy = timedOut && unchanged && group.verified === true;
    if (!group.busy) group.verified = !group.failure;
    const at = clock();
    const result = group.tick();
    group.retryAt = 0;
    if (result === 'ready') {
      group.services = [];
      group.firstFailure = undefined;
      group.recheckUntil = undefined;
      group.delay = 0;
      return;
    }
    group.firstFailure ??= at;
    if (result === 'grace') {
      group.delay = group.busy && group.delay ? Math.min(MAX_RETRY_MS, group.delay * 2) : RETRY_MS;
      group.retryAt = Math.min(at + group.delay, group.firstFailure + graceFor(group));
    } else if (result === 'stop-unconfirmed') {
      group.retryAt = at + RETRY_MS;
    } else if (timedOut) {
      // There may never be a remount event. Rearm the guard on fresh proof,
      // but don't poll a failed drive forever or restart an operator stop.
      group.recheckUntil ??= at + RECHECK_MS;
      if (at < group.recheckUntil) group.retryAt = at + MAX_RETRY_MS;
    }
    if (result !== 'grace') group.busy = false;
  }

  // Global containment is reserved for failures where the trusted set of
  // mounts itself is unavailable, not a single unplugged volume.
  const guard = control.createWatchGuard(project, {
    log,
    now: clock,
    stop: stopProject,
    check() {
      control.checkHost(file, () => {}); // Internal enrollment and migration state only.
      if (control.projectName(file) !== project || fs.lstatSync(file).isSymbolicLink())
        throw new Error('invalid storage policy');
      if (!armed) throw new Error('Mount events unavailable');
      const hash = control.digest(file);
      const changed = hash !== fingerprint;
      if (changed) {
        const current = policy.readPolicy(file);
        if (current.project && current.project !== project) throw new Error('invalid storage policy');
        groups.clear();
        for (const [roots, required] of [
          [current.roots, true],
          [current.observations || [], false]
        ]) {
          for (const [index, root] of roots.entries()) {
            if (!groups.has(root.mountPoint)) groups.set(root.mountPoint, groupFor(root.mountPoint));
            groups.get(root.mountPoint).entries.push({ root, required, index });
          }
        }
        fingerprint = hash;
      }
      const due = (g) => g.retryAt && clock() >= g.retryAt;
      if (changed || !healthy || lastEvent || Array.from(groups.values()).some(due)) {
        const table = mountTable();
        if (!Array.isArray(table) || !table.length) throw new Error('Mount table unavailable');
        const failed = lastEvent?.failedProof;
        for (const group of groups.values()) {
          const affected = failed && group.entries.some((e) => e.required && e.index === failed.storageRootIndex);
          inspect(group, table, changed || !healthy || due(group) || lastEvent === 'verify' || affected, failed);
        }
        lastEvent = undefined;
        lastPublished = -Infinity;
      }
    }
  });

  function evaluate(event) {
    if (event) lastEvent = event;
    const before = healthy;
    healthy = guard() === 'ready';
    if (!healthy) for (const group of groups.values()) group.verified = false;
    if (before !== healthy || now() - lastPublished >= 10000) publish();
  }
  function lost() {
    generation++;
    armed = false;
    retryAt = now() + 5000;
    const close = unsubscribe;
    unsubscribe = undefined;
    close?.();
    evaluate();
  }
  function arm() {
    const id = ++generation;
    readyBy = now() + 10000;
    try {
      const close = subscribe({
        onReady() {
          if (closed || generation !== id) return;
          armed = true;
          evaluate('verify');
        },
        onChange() {
          if (!closed && generation === id && armed) evaluate('mount');
        },
        onError() {
          if (!closed && generation === id) lost();
        }
      });
      if (generation === id) unsubscribe = close;
      else close?.();
    } catch {
      if (generation === id) lost();
    }
  }
  function pulse() {
    if (closed) return;
    if (!unsubscribe && now() >= retryAt) arm();
    if (!armed && unsubscribe && now() >= readyBy) lost();
    if (!armed && unsubscribe && !fingerprint) return;
    evaluate();
    if (!healthy) return;
    try {
      control.respond(file, (target) => {
        // No new proof while waiting. Clients cannot bypass retry backoff or
        // keep pushing the deadline out with more requests.
        if (!healthy || [...groups.values()].some((g) => g.retryAt && g.failure?.code === 'ETIMEDOUT'))
          throw new Error('Storage verification pending');
        try {
          checkProof(target);
        } catch (error) {
          evaluate(Number.isInteger(error?.storageRootIndex) ? { failedProof: error } : 'verify');
          throw error;
        }
        const failed = () => [...groups.values()].some((g) => g.failure && g.entries.some((e) => e.required));
        if (failed()) {
          evaluate('verify');
          if (!healthy || failed()) throw new Error('Storage remains unverified');
        }
      });
      require('./storage-move.cjs').consume(file);
    } catch {
      log('Storage request responder unavailable.');
    }
  }
  arm();
  const cancel = (adapters.schedule || schedule)(pulse);
  return {
    pulse,
    close() {
      closed = true;
      cancel();
      unsubscribe?.();
    }
  };
}
// Verify the installed event backend before replacing a working supervisor.
// This must not load a live policy, call Docker or probe any enrolled roots.
async function preflight(events = require('./storage-events.cjs'), timeout = 8000) {
  let close;
  let timer;
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Mount listener did not arm')), timeout);
      close = events.subscribe({ onReady: resolve, onError: reject, onChange() {} });
    });
    const rows = events.mountTable();
    if (!Array.isArray(rows) || !rows.some((row) => row.mountPoint === '/')) throw new Error('No root mount');
  } finally {
    clearTimeout(timer);
    close?.();
  }
}
module.exports = { watch, preflight };
if (require.main === module && process.argv[2] === '--preflight') {
  preflight().catch(() => {
    console.error('Native storage events unavailable. Monitor installation cancelled.');
    process.exitCode = 1;
  });
}
