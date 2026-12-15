import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  controlPlaneBoundaryEnvConfigChanged,
  credentialEnvConfigChanged,
  mergeEditableEnv,
  redactEnv
} from '@stackarr/core/env';
import { type PrivacyContainer, privacyStatus } from '@stackarr/core/privacy';
import { validatePrivacyConfig } from '@stackarr/core/privacyConfig';
import { redactSecrets } from '@stackarr/core/safety/redaction';

const key = randomBytes(32).toString('base64');
const profile = `[Interface]
PrivateKey = ${key}
Address = 10.7.0.2/32
DNS = 10.7.0.1
[Peer]
PublicKey = ${randomBytes(32).toString('base64')}
Endpoint = 1.1.1.1:51820
AllowedIPs = 0.0.0.0/0, ::/0`;
const root = path.resolve(import.meta.dirname, '../../..');
const config = { PRIVACY_PROVIDER: 'gluetun', GLUETUN_WIREGUARD_CONFIG: profile };

test('CLI managed WARP checks and external app setting retention', () => {
  execFileSync('python3', ['-B', 'packages/integration-tests/scripts/test-runtime-guard-settings.py'], {
    cwd: root,
    timeout: 45_000
  });
});

test('provider and credentials are protected and masked fields survive settings round trips', () => {
  assert.equal(controlPlaneBoundaryEnvConfigChanged({ PRIVACY_PROVIDER: 'off' }, config), true);
  assert.equal(credentialEnvConfigChanged(config, {}), true);
  const hidden = redactEnv(config);
  assert.equal(hidden.GLUETUN_WIREGUARD_CONFIG, '********');
  assert.equal(mergeEditableEnv(config, hidden).GLUETUN_WIREGUARD_CONFIG, profile);
  assert.ok(!JSON.stringify(redactSecrets({ config, text: profile })).includes(key));
  assert.throws(() => validatePrivacyConfig({ PRIVACY_PROVIDER: 'typo' }));
  assert.throws(() => validatePrivacyConfig({ PRIVACY_PROVIDER: 'warp' }));
  const shared = { CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32), CLOUDFLARE_API_TOKEN: randomBytes(32).toString('hex') };
  const warp = mergeEditableEnv(shared, { PRIVACY_PROVIDER: 'warp' });
  validatePrivacyConfig(warp);
  assert.equal(warp.CLOUDFLARE_API_TOKEN, shared.CLOUDFLARE_API_TOKEN);
  assert.ok(redactEnv(warp).CLOUDFLARE_API_TOKEN === '********');
  assert.ok(mergeEditableEnv(warp, redactEnv(warp)).CLOUDFLARE_API_TOKEN === shared.CLOUDFLARE_API_TOKEN);
});

test('reject invalid WireGuard data and never echo uploaded secrets', () => {
  validatePrivacyConfig(config);
  for (const invalid of [
    '',
    profile.replace('0.0.0.0/0', '10.0.0.0/8'),
    profile.replace('1.1.1.1', '127.0.0.1'),
    profile + '\nPostUp = no',
    profile + '\n[Peer]',
    profile.replace(key, '********')
  ]) {
    assert.throws(
      () => validatePrivacyConfig({ ...config, GLUETUN_WIREGUARD_CONFIG: invalid }),
      (error) => !String(error).includes(key)
    );
  }
});

test('only provider choice is in generated topology, profile is private and idempotent', () => {
  const base = mkdtempSync(path.join(tmpdir(), 'privacy-install-'));
  try {
    const env = {
      PATH: process.env.PATH,
      HOME: base,
      APP_ROOT: base,
      STATE_ROOT: path.join(base, 'state'),
      STACKARR_COMPOSE_PROJECT_DIR: path.join(base, 'compose'),
      STACKARR_DATABASE_FILE: path.join(base, 'empty.db'),
      STACKARR_COMPOSE_PROJECT_NAME: 'privacy-fixture',
      ...config
    };
    const apply = () =>
      execFileSync('python3', ['-IB', 'stackarr/scripts/privacy_wireguard.py', 'install'], { env, cwd: root });
    apply();
    const target = path.join(env.STATE_ROOT, 'privacy/gluetun/wg0.conf');
    const initial = statSync(target);
    assert.equal(initial.mode & 0o777, 0o600);
    assert.ok(readFileSync(target, 'utf8').includes(key));
    apply();
    assert.equal(statSync(target).ino, initial.ino);
    const generate = (input: NodeJS.ProcessEnv) =>
      execFileSync('bash', ['-c', 'source stackarr/lib/common.sh; load_env; write_compose_env_file'], {
        env: input,
        cwd: root
      });
    generate(env);
    generate({ ...env, PRIVACY_PROVIDER: undefined, GLUETUN_WIREGUARD_CONFIG: undefined });
    const snapshot = readFileSync(path.join(base, 'compose/.env'), 'utf8');
    assert.match(snapshot, /^PRIVACY_PROVIDER="gluetun"$/m);
    assert.ok(!snapshot.includes(key));
    assert.ok(!snapshot.includes('GLUETUN_WIREGUARD_CONFIG'));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('one managed WARP container can be both namespace owner and healthy gateway', async () => {
  const warp: PrivacyContainer = {
    service: 'warp',
    id: 'a'.repeat(64),
    mode: 'example_default',
    owner: 'warp',
    gateway: 'warp',
    health: 'healthy',
    status: 'running'
  };
  const tx: PrivacyContainer = {
    service: 'transmission',
    id: 'b'.repeat(64),
    mode: `container:${warp.id}`,
    owner: '',
    gateway: '',
    health: 'none',
    status: 'running'
  };
  const check = async (...rows: PrivacyContainer[]) => {
    const { apps } = await privacyStatus({ PRIVACY_PROVIDER: 'warp' }, async () => rows);
    return apps.find((app) => app.name === 'transmission')?.state;
  };
  assert.equal(await check(warp, tx), 'attached');
  assert.equal(await check({ ...warp, health: 'unhealthy' }, tx), 'pending');
  const replacement = { ...warp, id: 'c'.repeat(64) };
  assert.equal(await check(replacement, tx), 'pending');
  assert.equal(await check(warp, replacement, tx), 'pending');
  assert.equal(await check(replacement, { ...tx, mode: `container:${replacement.id}` }), 'attached');
});

test('status requires the current owner, healthy gateway and exact app attachment', async () => {
  const vpn: PrivacyContainer = {
    service: 'vpn',
    id: 'current',
    mode: 'bridge',
    owner: 'warp',
    gateway: '',
    health: 'healthy',
    status: 'running'
  };
  const worker = { ...vpn, id: 'worker', service: 'vpn-node', owner: '', gateway: 'warp', mode: 'container:current' };
  const tx = { ...worker, id: 'tx', service: 'transmission', gateway: '' };
  const env = { PRIVACY_PROVIDER: 'warp', ENABLE_FLARESOLVERR: 'true' };
  const check = async (rows: PrivacyContainer[]) =>
    (await privacyStatus(env, async () => rows)).apps.map((app) => app.state);
  assert.deepEqual(
    await check([
      vpn,
      worker,
      tx,
      { ...tx, service: 'prowlarr', mode: 'bridge' },
      { ...tx, service: 'flaresolverr', status: 'exited' }
    ]),
    ['attached', 'pending', 'stopped']
  );
  for (const bad of [
    { ...worker, health: 'unhealthy' },
    { ...worker, mode: 'container:old' },
    { ...worker, gateway: 'gluetun' }
  ])
    assert.equal((await check([vpn, bad, tx]))[0], 'pending');
  const unavailable = await privacyStatus(env, async () => {
    throw new Error('no docker');
  });
  assert.equal(unavailable.apps[0].state, 'unavailable');
  const off = await privacyStatus({}, async () => assert.fail('off does not inspect Docker'));
  assert.equal(off.apps[0].state, 'off');
});
