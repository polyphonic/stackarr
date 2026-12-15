import { createHmac, randomUUID } from 'node:crypto';
import { ServiceApiError } from '../clients/http';
import { serviceBaseUrl } from '../clients/serviceConfig';
import { readEnv } from '../env';

export async function getFileFlowsStatusAction() {
  const env = readEnv();
  if (!['1', 'true', 'yes', 'on'].includes(env.ENABLE_FILEFLOWS?.trim().toLowerCase() ?? '')) {
    throw new ServiceApiError('FileFlows is disabled. Enable it in Apps first.');
  }
  const token = env.FILEFLOWS_API_TOKEN?.trim();
  if (!token) throw new ServiceApiError('FileFlows licensed API token is not configured.');

  // FileFlows 26.10+ uses a signed request, not a bearer token. Never follow
  // redirects or forward the token or response body to a caller.
  const path = '/api/status';
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomUUID().replaceAll('-', '');
  const signature = createHmac('sha256', token).update(`GET:${path}:${timestamp}:${nonce}:`).digest('hex');
  const response = await fetch(`${serviceBaseUrl('fileflows')}${path}`, {
    headers: {
      accept: 'application/json',
      'X-Timestamp': timestamp,
      'X-Nonce': nonce,
      'X-Signature': signature
    },
    redirect: 'error',
    signal: AbortSignal.timeout(5000)
  }).catch(() => {
    throw new ServiceApiError('FileFlows API request could not reach the server.');
  });
  if (!response.ok) {
    await response.body?.cancel();
    const message =
      response.status === 404
        ? 'FileFlows API is unavailable. Verify the app license and enable Config → API in FileFlows.'
        : `FileFlows API returned HTTP ${response.status}.`;
    throw new ServiceApiError(message, response.status);
  }
  const data: unknown = await response.json().catch(() => null);
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new ServiceApiError('FileFlows API did not return a status object.');
  }
  return { service: 'fileflows', reachable: true, authentication: 'verified' } as const;
}
