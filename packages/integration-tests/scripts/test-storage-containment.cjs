const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { contain, recover } = require('../../../stackarr/scripts/storage-containment.cjs');

const project = 'storage-fixture';
const root = {
  path: '/fixtures/library-link',
  realPath: '/volumes/library/media',
  mountPoint: '/volumes/library',
  uuid: 'fixture-volume',
  filesystem: 'apfs'
};
const id = (n) => n.toString(16).padStart(64, '0');
const at = '2030-01-01T00:00:00.000000001Z';
const after = '2030-01-01T00:01:00.000000002Z';
const unset = '0001-01-01T00:00:00Z';

function row(n, service, source, options = {}) {
  const { owner = project, status = 'running', depends = '', network = 'default', restart = 'no' } = options;
  return {
    id: id(n),
    owner,
    service,
    status,
    running: status === 'running',
    started: at,
    finished: status === 'exited' ? after : unset,
    code: 0,
    oom: false,
    health: '',
    name: `/${owner}-${service}-${n}`,
    depends,
    oneoff: 'False',
    network,
    ipc: 'private',
    pid: '',
    volumesFrom: null,
    restart,
    mounts: source ? [{ Type: 'bind', Source: source }] : []
  };
}

function fixture(rows, before) {
  const writes = [];
  function run(args, input) {
    before?.(args, rows, input);
    const [cmd, ...rest] = args;
    if (cmd === 'ps') {
      assert.deepEqual(rest, ['-aq', '--no-trunc', '--filter', `label=com.docker.compose.project=${project}`]);
      return rows
        .filter((r) => r.owner === project)
        .map((r) => r.id)
        .join('\n');
    }
    if (cmd === 'inspect') {
      assert.deepEqual(rest.slice(0, 2), ['--type', 'container']);
      assert.equal(rest[2], '--format');
      return rest
        .slice(4)
        .map((cid) => {
          const r = rows.find((item) => item.id === cid);
          assert.ok(r);
          return JSON.stringify([
            r.id,
            r.owner,
            r.service,
            r.oneoff,
            r.depends,
            r.name,
            r.status,
            r.running,
            r.started,
            r.finished,
            r.code,
            r.oom,
            r.health,
            r.restart,
            r.network,
            r.ipc,
            r.pid,
            r.volumesFrom,
            r.mounts
          ]);
        })
        .join('\n');
    }
    if (cmd === 'system') {
      assert.deepEqual(rest, ['dial-stdio']);
      const match = input.match(/^POST \/containers\/([a-f0-9]{64})\/stop\?t=30 HTTP\/1\.1\r\n/);
      assert.ok(match);
      const affected = rows.find((item) => item.id === match[1]);
      assert.ok(affected);
      if (!affected.running) return 'HTTP/1.1 304 Not Modified\r\nConnection: close\r\n\r\n';
      writes.push(['stop', '--time', '30', affected.id]);
      Object.assign(affected, { status: 'exited', running: false, finished: after });
      return 'HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n';
    }
    writes.push(args);
    const r = rows.find((item) => item.id === rest.at(-1));
    assert.ok(r);
    if (cmd === 'update') r.restart = 'no';
    else if (cmd === 'stop') Object.assign(r, { status: 'exited', running: false, finished: after });
    else if (cmd === 'start') Object.assign(r, { status: 'running', running: true, started: after });
    else assert.fail(`Unexpected synthetic command: ${cmd}`);
    return `${r.id}\n`;
  }
  return { run, writes };
}

test('contains just live direct consumers and transitive dependants, by full Docker ID', () => {
  const rows = [
    row(1, 'media', '/volumes/library/downloads', { restart: 'unless-stopped' }),
    row(2, 'index', null, { depends: 'media:service_started:false' }),
    row(3, 'dashboard', null, { depends: 'index:service_started:false,db:service_healthy:false' }),
    row(4, 'namespace', null, { network: `container:${id(1)}` }),
    row(5, 'stopped', '/fixtures/library-link/video', { status: 'exited', restart: 'always' }),
    row(6, 'prefix-neighbor', '/volumes/library-extra'),
    row(7, 'other', '/volumes/other/photos'),
    row(8, 'other-project', '/volumes/library', { owner: 'not-the-project' }),
    row(9, 'db', null)
  ];
  const { run, writes } = fixture(rows);
  assert.deepEqual(contain(project, [root], { run }), ['dashboard', 'index', 'namespace', 'media']);
  assert.deepEqual(writes, [
    ['stop', '--time', '30', id(3)],
    ['stop', '--time', '30', id(2)],
    ['stop', '--time', '30', id(4)],
    ['update', '--restart=no', id(1)],
    ['stop', '--time', '30', id(1)]
  ]);
  assert.equal(rows[4].restart, 'always');
  assert.equal(rows[7].status, 'running');
  const previous = writes.length;
  assert.deepEqual(contain(project, [root], { run }), []);
  assert.equal(writes.length, previous);
});

test('covers lexical, canonical and ancestor binds but not another volume', () => {
  const rows = [
    row(1, 'alias', '/fixtures/library-link/video'),
    row(2, 'canonical', '/volumes/library/media/video'),
    row(3, 'ancestor', '/volumes'),
    row(4, 'other', '/volumes/elsewhere'),
    row(5, 'outside', '/fixtures/library-link-other')
  ];
  const { run, writes } = fixture(rows);
  assert.deepEqual(contain(project, [root], { run }), ['alias', 'canonical', 'ancestor']);
  assert.deepEqual(
    writes.map((args) => args.at(-1)),
    [id(1), id(2), id(3)]
  );
});

test('uncertain mounted topology, ownership or bind never makes a selective write', () => {
  for (const invalid of [
    { depends: 'not-an-edge' },
    { network: `container:${id(900)}` },
    { mounts: [{ Type: 'bind', Source: 'relative/path' }] },
    { volumesFrom: [null] }
  ]) {
    const { run, writes } = fixture([row(1, 'media', root.path), { ...row(2, 'invalid', null), ...invalid }]);
    assert.throws(() => contain(project, [root], { run }), /Storage containment:/);
    assert.deepEqual(writes, []);
  }
  const { run, writes } = fixture([row(1, 'other', root.path, { owner: 'unrelated' })]);
  const wrongOwner = (args) => (args[0] === 'ps' ? id(1) : run(args));
  assert.throws(() => contain(project, [root], { run: wrongOwner }), /unexpected Compose identity/);
  assert.deepEqual(writes, []);
});

test('an affected container recreated during containment makes it uncertain', () => {
  let listed = 0;
  const { run, writes } = fixture([row(1, 'media', root.path)], (args, rows) => {
    if (args[0] === 'ps' && ++listed === 2) rows.splice(0, 1, row(2, 'media', root.path));
  });
  assert.throws(() => contain(project, [root], { run }), /still active/);
  assert.deepEqual(writes, [['stop', '--time', '30', id(1)]]);
});

function recoveryFixture(t, rows, before) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-containment-'));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const policyFile = path.join(dir, 'storage-policy.json');
  fs.writeFileSync(policyFile, JSON.stringify({ version: 1, project, roots: [root] }));
  const trace = [];
  const { run, writes } = fixture(rows, (args, ...rest) => {
    if (args[0] === 'start') trace.push(`start:${args[1]}`);
    before?.(args, ...rest);
  });
  const control = {
    projectName: () => project,
    checkHost: () => {
      trace.push('host');
    },
    checkGuest: async () => {
      trace.push('guest');
    }
  };
  return { trace, run, writes, control, policyFile };
}

test('passing proofs alone do not restart; an explicit request starts only selected proven IDs', async (t) => {
  const rows = [
    row(1, 'media', root.path),
    row(2, 'reader', root.path),
    row(3, 'keep-stopped', root.path, { status: 'exited' })
  ];
  const { trace, run, writes, control, policyFile } = recoveryFixture(t, rows);
  assert.deepEqual(contain(project, [root], { run, policyFile }), ['media', 'reader']);
  assert.deepEqual(contain(project, [root], { run, policyFile }), []);
  assert.equal(writes.filter(([command]) => command === 'start').length, 0);
  await assert.rejects(recover(policyFile, [id(2), id(3)], { run, control }), /no trusted guard stop receipt/);
  assert.deepEqual(await recover(policyFile, [id(2)], { run, control }), ['reader']);
  assert.deepEqual(trace, ['host', 'guest', 'host', `start:${id(2)}`]);
  assert.equal(rows[0].status, 'exited');
  assert.equal(rows[2].status, 'exited');
  await assert.rejects(recover(policyFile, [id(2)], { run, control }), /no trusted guard stop receipt/);
});

test('a manual stop racing the guard is not a recoverable guard stop', async (t) => {
  const rows = [row(1, 'media', root.path)];
  const { run, writes, control, policyFile } = recoveryFixture(t, rows, (args) => {
    if (args[0] === 'system') Object.assign(rows[0], { running: false, status: 'exited', finished: after });
  });
  assert.deepEqual(contain(project, [root], { run, policyFile }), []);
  await assert.rejects(recover(policyFile, [id(1)], { run, control }));
  assert.deepEqual(writes, []);
});

test('requires fresh host and guest proof and exact recorded exit under the same policy', async (t) => {
  const rows = [row(1, 'media', root.path)];
  const { run, writes, control, policyFile } = recoveryFixture(t, rows);
  contain(project, [root], { run, policyFile });
  await assert.rejects(
    recover(policyFile, [id(1)], {
      run,
      control: {
        ...control,
        checkHost: () => {
          throw Error('host denied');
        }
      }
    }),
    /host denied/
  );
  await assert.rejects(
    recover(policyFile, [id(1)], {
      run,
      control: {
        ...control,
        checkGuest: async () => {
          throw Error('guest denied');
        }
      }
    }),
    /guest denied/
  );
  const reprobe = {
    ...control,
    checkGuest: async () => {
      rows[0].finished = '2030-01-01T00:02:00Z';
    }
  };
  await assert.rejects(recover(policyFile, [id(1)], { run, control: reprobe }), /stop has changed/);
  rows[0].id = id(2);
  await assert.rejects(recover(policyFile, [id(1)], { run, control }), /stop has changed/);
  rows[0].id = id(1);
  fs.appendFileSync(policyFile, '\n');
  await assert.rejects(recover(policyFile, [id(1)], { run, control }), /current policy/);
  assert.equal(writes.filter(([command]) => command === 'start').length, 0);
});

test('does not start dependencies implicitly; starts explicitly selected providers first', async (t) => {
  const rows = [row(1, 'media', root.path), row(2, 'reader', null, { depends: 'media:service_started:false' })];
  const { run, writes, control, policyFile } = recoveryFixture(t, rows);
  contain(project, [root], { run, policyFile });
  await assert.rejects(recover(policyFile, [id(2)], { run, control }), /no implicit start/);
  assert.deepEqual(await recover(policyFile, [id(2), id(1)], { run, control }), ['media', 'reader']);
  assert.deepEqual(
    writes.filter(([command]) => command === 'start'),
    [
      ['start', id(1)],
      ['start', id(2)]
    ]
  );
});
