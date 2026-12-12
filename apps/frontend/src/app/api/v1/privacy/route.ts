import { readEnv } from '@stackarr/core';
import { checkPrivacyAccount, privacyStatus } from '@stackarr/core/privacy';
import { cloudflareTokenSaved, privacyPermissions } from '@stackarr/core/privacyConfig';
import type { NextRequest } from 'next/server';
import { json, requireApiKey } from '../../../../lib/api';

const headers = { 'Cache-Control': 'private, no-store' };

export async function GET(request: NextRequest) {
  const env = readEnv();
  if (!env.STACKARR_API_KEY?.trim()) {
    return json(
      {
        provider: 'off',
        cloudflareTokenSaved: cloudflareTokenSaved(env),
        cloudflareAccountId: '',
        wireguardSaved: Boolean(env.GLUETUN_WIREGUARD_CONFIG),
        permissions: privacyPermissions,
        apps: []
      },
      { headers }
    );
  }
  const auth = requireApiKey(request);
  if (auth) return auth;
  return json(await privacyStatus(env), { headers });
}

export async function POST(request: NextRequest) {
  const auth = requireApiKey(request);
  if (auth) return auth;
  const result = await checkPrivacyAccount();
  return json(result, { status: result.ok ? 200 : 422, headers });
}
