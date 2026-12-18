// Mount events drive identity checks. Only internal control files and the
// request mailbox are inspected on a timer (guest bind events can be lost).
const fs = require('node:fs');
const path = require('node:path');
const policy = require('./storage-policy.cjs');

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
    contain = require('./storage-containment.cjs').contain,
    stopProject = control.stopNamedProject,
    log = console.error,
    now = Date.now
  } = adapters;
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

  function groupFor(mountPoint) {
    const group = { mountPoint, entries: [], services: [], status: 'unverified', retryAt: 0 };
    group.tick = control.createWatchGuard(project, {
      log,
      now,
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

  function inspect(group, table, force) {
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
      for (const { root, required } of entries) {
        try {
          if (required && row.readOnly) throw new Error('volume is read-only');
          verify(root, { allowReadOnly: !required });
        } catch (error) {
          group.status = 'unverified';
          if (required && (!group.failure || control.unsafeHostFailure(error))) group.failure = error;
        }
      }
    }
    const result = group.tick();
    if (result === 'ready') group.services = [];
    group.retryAt = result === 'grace' || result === 'stop-unconfirmed' ? now() + 5000 : 0;
  }

  // Global containment is reserved for failures where the trusted set of
  // mounts itself is unavailable, not a single unplugged volume.
  const guard = control.createWatchGuard(project, {
    log,
    now,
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
          for (const root of roots) {
            if (!groups.has(root.mountPoint)) groups.set(root.mountPoint, groupFor(root.mountPoint));
            groups.get(root.mountPoint).entries.push({ root, required });
          }
        }
        fingerprint = hash;
      }
      const due = (g) => g.retryAt && now() >= g.retryAt;
      if (changed || !healthy || lastEvent || Array.from(groups.values()).some(due)) {
        const table = mountTable();
        if (!Array.isArray(table) || !table.length) throw new Error('Mount table unavailable');
        for (const group of groups.values())
          inspect(group, table, changed || !healthy || due(group) || lastEvent === 'verify');
        lastEvent = undefined;
        lastPublished = -Infinity;
      }
    }
  });

  function evaluate(event) {
    if (event) lastEvent = event;
    const before = healthy;
    healthy = guard() === 'ready';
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
        try {
          control.checkHost(target);
        } catch (error) {
          evaluate('verify');
          throw error;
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
