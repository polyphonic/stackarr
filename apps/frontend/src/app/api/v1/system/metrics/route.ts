import { getConfiguredStackMetrics, getHomeMetrics } from '@stackarr/core';
import { withDashboardSettings } from '@stackarr/core/database';
import type { NextRequest } from 'next/server';
import { json, requireApiKey } from '../../../../../lib/api';

export async function GET(request: NextRequest) {
  return withDashboardSettings(async () => {
    const auth = requireApiKey(request);
    if (auth) return auth;
    return json(
      request.nextUrl.searchParams.get('view') === 'home' ? await getHomeMetrics() : await getConfiguredStackMetrics(),
      {
        headers: { 'cache-control': 'no-store' }
      }
    );
  });
}
