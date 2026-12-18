import { readConfiguredStorageCache, readEnv, refreshConfiguredDiskUsages } from '@stackarr/core';
import { withDashboardSettings } from '@stackarr/core/database';
import type { NextRequest } from 'next/server';
import { json, requireApiKey } from '../../../../../lib/api';

const headers = { 'cache-control': 'no-store' };
const notEnrolled = () => json({ message: 'Host storage protection is not enrolled.' }, { status: 409, headers });

export async function GET(request: NextRequest) {
  return withDashboardSettings(async () => {
    const auth = requireApiKey(request);
    if (auth) return auth;
    const disks = await readConfiguredStorageCache(readEnv());
    return disks ? json({ disks }, { headers }) : notEnrolled();
  });
}

export async function POST(request: NextRequest) {
  // Do not let a cross-site form submit a browser-session refresh.
  if (request.headers.get('sec-fetch-site') === 'cross-site') {
    return json({ message: 'Cross-site storage refresh is not allowed.' }, { status: 403, headers });
  }
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return json({ message: 'Storage refresh requires application/json.' }, { status: 415, headers });
  }

  return withDashboardSettings(async () => {
    const auth = requireApiKey(request, { requireCredentials: true });
    if (auth) return auth;
    const result = await refreshConfiguredDiskUsages(readEnv());
    if (result.status === 'not-enrolled') return notEnrolled();
    if (result.status === 'unavailable') {
      return json(
        { ...result, message: 'The host did not provide a usable capacity report. The cache was not refreshed.' },
        { status: 503, headers }
      );
    }
    return json(result, { headers });
  });
}
