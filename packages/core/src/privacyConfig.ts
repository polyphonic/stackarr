import { spawnSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import path from 'node:path';
import type { StackarrEnv } from './env';
import { stackRoot } from './paths';

export const privacyPermissions = [
  'Access: Apps and Policies — Edit',
  'Access: Service Tokens — Edit',
  'Zero Trust — Read'
];

export function cloudflareTokenSaved(env: StackarrEnv) {
  if (env.CLOUDFLARE_API_TOKEN?.trim()) return true;
  return [env.STATE_ROOT, '/stackarr-state'].some((root) => {
    if (!root || !path.isAbsolute(root)) return false;
    const file = lstatSync(path.join(/* turbopackIgnore: true */ root, 'cloudflare-api-token'), {
      throwIfNoEntry: false
    });
    return Boolean(file?.isFile() && (file.mode & 0o077) === 0 && file.size > 0);
  });
}

export function validatePrivacyConfig(env: StackarrEnv) {
  const provider = env.PRIVACY_PROVIDER ?? 'off';
  if (!['off', 'warp', 'gluetun'].includes(provider)) throw new Error('Unknown privacy provider.');
  if (provider === 'warp') {
    if (!/^[a-f0-9]{32}$/i.test(env.CLOUDFLARE_ACCOUNT_ID ?? '') || !cloudflareTokenSaved(env)) {
      throw new Error('WARP needs the Cloudflare account ID and a saved account API token.');
    }
  }
  const profile = env.GLUETUN_WIREGUARD_CONFIG || '';
  if (!profile && provider !== 'gluetun') return;
  if (
    profile.length > 16384 ||
    !profile ||
    spawnSync('python3', ['-IB', path.join(stackRoot, 'scripts/privacy_wireguard.py'), 'check'], {
      env: { NODE_ENV: process.env.NODE_ENV, PATH: process.env.PATH },
      input: profile,
      timeout: 5000,
      stdio: ['pipe', 'ignore', 'ignore']
    }).status !== 0
  ) {
    throw new Error('Use a full-tunnel WireGuard profile with one peer, a public IPv4 endpoint and no scripts.');
  }
}
