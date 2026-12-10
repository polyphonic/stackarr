import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { omitHostManagedWarpConfig, warpConfigurationStatus } from '@stackarr/core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

test('retained-device status reveals only configured indicators, not the host path or credentials', () => {
  const env = {
    ENABLE_WARP: 'true',
    WARP_MDM_FILE: '/private/enrollment/secret.xml',
    WARP_ENROLLMENT_TOKEN: 'private-token',
    TIMEZONE: 'Etc/UTC'
  };
  const status = warpConfigurationStatus(env);
  assert.deepEqual(status, {
    enabled: true,
    privateMdmFileConfigured: true,
    retainedDeviceState: 'operator-managed',
    routedClients: false
  });
  assert.doesNotMatch(JSON.stringify(status), /secret|private-token/);
  assert.deepEqual(omitHostManagedWarpConfig(env), { TIMEZONE: 'Etc/UTC' });
  assert.equal(warpConfigurationStatus({}).enabled, null);
  assert.equal(warpConfigurationStatus({ ENABLE_WARP: 'false' }).enabled, false);
  assert.equal(warpConfigurationStatus({}).privateMdmFileConfigured, false);
});

test('generic config route omits host WARP keys both on read and before write', () => {
  const route = readFileSync(path.join(root, 'apps/frontend/src/app/api/v1/config/stackarr/route.ts'), 'utf8');
  assert.match(route, /config: omitHostManagedWarpConfig\(redactEnv\(env\)\)/);
  assert.match(route, /const requested = omitHostManagedWarpConfig\(config as StackarrEnv\)/);
  assert.match(route, /writeEnvConfig\(withGeneratedOptionalSecrets\(requested\)\)/);
});

test('WARP is discoverable in existing Cloudflare settings without a save or enrollment action', () => {
  const section = readFileSync(path.join(root, 'apps/frontend/src/app/settings/[section]/page.tsx'), 'utf8');
  const panel = readFileSync(path.join(root, 'apps/frontend/src/components/WarpVpnStatus.tsx'), 'utf8');
  assert.match(
    section,
    /section === 'connect'[\s\S]*?Panel title="Cloudflare and Public Access"[\s\S]*?<WarpVpnStatus/
  );
  assert.match(panel, /WARP VPN \(retained device\)/);
  assert.match(panel, /does not route/);
  assert.match(panel, /does not hide P2P traffic/);
  assert.doesNotMatch(panel, /<input|<button|fetch\(/);
});
