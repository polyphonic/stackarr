import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { readEnv, type StackarrEnv } from './env';
import { composeProjectName, stackRoot } from './paths';
import { cloudflareTokenSaved, privacyPermissions } from './privacyConfig';

const execute = promisify(execFile);
// Health is absent on services without a Docker healthcheck. Missing labels
// can render as "<no value>", so explicitly emit empty strings instead.
const inspect = [
  '{{json .Id}} {{json .HostConfig.NetworkMode}} {{json .State.Status}}',
  '{{with index .State "Health"}}{{.Status}}{{else}}none{{end}}',
  '{{index .Config.Labels "com.docker.compose.service"}}',
  '{{with index .Config.Labels "io.stackarr.privacy.provider"}}{{.}}{{end}}|{{with index .Config.Labels "io.stackarr.privacy.gateway"}}{{.}}{{end}}'
].join(' ');

export type PrivacyContainer = {
  id: string;
  mode: string;
  status: string;
  health: string;
  service: string;
  owner: string;
  gateway: string;
};

async function containers(): Promise<PrivacyContainer[]> {
  const { stdout } = await execute(
    'docker',
    [
      'ps',
      '-aq',
      '--no-trunc',
      '--filter',
      `label=com.docker.compose.project=${composeProjectName}`,
      '--filter',
      'label=com.docker.compose.oneoff=False'
    ],
    { timeout: 4000 }
  );
  const ids = stdout
    .trim()
    .split(/\s+/)
    .filter((id) => /^[0-9a-f]{64}$/.test(id));
  if (!ids.length) return [];
  const result = await execute('docker', ['inspect', '--type', 'container', '--format', inspect, ...ids], {
    timeout: 4000
  });
  return result.stdout
    .trim()
    .split('\n')
    .map((line) => {
      const [id, mode, status, health, service, labels] = line.split(' ');
      const [owner, gateway] = labels.split('|');
      return {
        id: JSON.parse(id),
        mode: JSON.parse(mode),
        status: JSON.parse(status),
        health,
        service,
        owner,
        gateway
      };
    });
}

export async function privacyStatus(env: StackarrEnv = readEnv(), lookup = containers) {
  const provider = env.PRIVACY_PROVIDER ?? 'off';
  const services = [env.PREFERRED_TORRENT_CLIENT === 'qbittorrent' ? 'qbittorrent' : 'transmission', 'prowlarr'];
  if (env.ENABLE_FLARESOLVERR === 'true') services.push('flaresolverr');
  const rows = provider === 'off' ? [] : await lookup().catch(() => null);
  const owners = rows?.filter((row) => row.owner === provider && row.status === 'running') ?? [];
  const gateways =
    rows?.filter((row) => row.gateway === provider && row.status === 'running' && row.health === 'healthy') ?? [];
  const owner = owners.length === 1 ? owners[0] : undefined;
  const gateway = gateways.length === 1 ? gateways[0] : undefined;
  function state(name: string) {
    if (provider === 'off') return 'off';
    if (!rows) return 'unavailable';
    const matches = rows.filter((row) => row.service === name);
    if (matches.length !== 1) return 'pending';
    const app = matches[0];
    if (app.status !== 'running') return 'stopped';
    if (!owner || !gateway || app.health === 'unhealthy') return 'pending';
    const namespace = `container:${owner.id}`;
    if (gateway.id !== owner.id && gateway.mode !== namespace) return 'pending';
    return app.mode === namespace ? 'attached' : 'pending';
  }
  return {
    provider,
    cloudflareTokenSaved: cloudflareTokenSaved(env),
    cloudflareAccountId: env.CLOUDFLARE_ACCOUNT_ID || '',
    wireguardSaved: Boolean(env.GLUETUN_WIREGUARD_CONFIG),
    permissions: privacyPermissions,
    apps: services.map((name) => ({ name, state: state(name) }))
  };
}

export async function checkPrivacyAccount(env: StackarrEnv = readEnv()) {
  const failure = { ok: false, message: 'Could not check Cloudflare. Check the saved account, token and permissions.' };
  if (!cloudflareTokenSaved(env) || !/^[a-f0-9]{32}$/i.test(env.CLOUDFLARE_ACCOUNT_ID ?? '')) return failure;
  try {
    const result = await execute('python3', ['-IB', path.join(stackRoot, 'scripts/privacy_cloudflare.py'), 'check'], {
      env: {
        NODE_ENV: process.env.NODE_ENV,
        PATH: process.env.PATH,
        STATE_ROOT: env.STATE_ROOT,
        COMPOSE_PROJECT_NAME: composeProjectName,
        CLOUDFLARE_API_TOKEN: env.CLOUDFLARE_API_TOKEN,
        CLOUDFLARE_ACCOUNT_ID: env.CLOUDFLARE_ACCOUNT_ID
      },
      timeout: 30000,
      maxBuffer: 4096
    });
    return JSON.parse(result.stdout).ok === true
      ? { ok: true, message: 'Cloudflare account read checks passed. Write permissions are checked during setup.' }
      : failure;
  } catch {
    // Never forward command errors, child output or request details to the browser.
    return failure;
  }
}
