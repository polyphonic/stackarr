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
  assert.match(route, /writeEnvConfig\(withGeneratedOptionalSecrets\(requested, currentEnv\)\)/);
});

test('Connect exposes managed privacy independently of retained-device configuration', () => {
  const section = readFileSync(path.join(root, 'apps/frontend/src/app/settings/[section]/page.tsx'), 'utf8');
  const editor = readFileSync(path.join(root, 'apps/frontend/src/components/SettingsEditor.tsx'), 'utf8');
  const wizard = readFileSync(path.join(root, 'apps/frontend/src/components/SetupWizard.tsx'), 'utf8');
  const panel = readFileSync(path.join(root, 'apps/frontend/src/components/WarpVpnStatus.tsx'), 'utf8');
  assert.match(section, /section === 'connect'[\s\S]*?<SettingsEditor/);
  assert.match(editor, /section === 'connect'[\s\S]*?<PrivacyControls/);
  assert.match(wizard, /current === 'Privacy'[\s\S]*?<PrivacyControls/);
  assert.match(section, /env.ENABLE_WARP === 'true' \|\| env.WARP_MDM_FILE[\s\S]*?<WarpVpnStatus/);
  assert.match(panel, /WARP VPN \(retained device\)/);
  assert.match(panel, /does not route/);
  assert.match(panel, /does not hide P2P traffic/);
  assert.doesNotMatch(panel, /<input|<button|fetch\(/);
});
