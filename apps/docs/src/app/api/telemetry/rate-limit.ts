import { createHash, createHmac } from 'node:crypto';
import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';
import { ipAddress, waitUntil } from '@vercel/functions';
import type { NextRequest } from 'next/server';

export type TelemetryRateLimitPolicy = 'ingest' | 'registration';

type TelemetryRateLimitConfig = {
  ingestKey: string;
  rateLimit: {
    url: string;
    token: string;
  };
};

type CachedLimiters = {
  prefix: string;
  url: string;
  token: string;
  ingest: Ratelimit;
  registration: Ratelimit;
};

let cachedLimiters: CachedLimiters | undefined;

export async function checkTelemetryRateLimit(
  request: NextRequest,
  config: TelemetryRateLimitConfig,
  policy: TelemetryRateLimitPolicy
) {
  const address =
    (process.env.VERCEL !== '1' &&
      process.env.DEPLOYMENT_PLATFORM === 'cloudflare' &&
      request.headers.get('cf-connecting-ip')?.trim()) ||
    ipAddress(request) ||
    fallbackAddress(request);
  const identifier = telemetryRateLimitIdentifier(policy, address, config.ingestKey);
  const limiter = telemetryLimiters(config)[policy];
  const result = await limiter.limit(identifier);
  const pending = result.pending.catch(() => undefined);
  if (process.env.VERCEL === '1') waitUntil(pending);

  if (result.reason === 'timeout') {
    throw new Error('Telemetry rate limiting timed out.');
  }

  // Keep analytics alive after a Vercel response without delaying the rate-limit decision.
  if (process.env.VERCEL !== '1') await pending;

  const resetSeconds = Math.max(0, Math.ceil(result.reset / 1000));
  const retryAfter = Math.max(1, Math.ceil((result.reset - Date.now()) / 1000));
  const headers: Record<string, string> = {
    'RateLimit-Limit': String(result.limit),
    'RateLimit-Remaining': String(result.remaining),
    'RateLimit-Reset': String(resetSeconds)
  };

  if (!result.success) headers['Retry-After'] = String(retryAfter);

  return {
    allowed: result.success,
    headers
  };
}

export function telemetryRateLimitIdentifier(policy: TelemetryRateLimitPolicy, address: string, hashingKey: string) {
  return createHmac('sha256', hashingKey).update(`${policy}:${address}`).digest('hex');
}

function telemetryLimiters(config: TelemetryRateLimitConfig) {
  const stage = process.env.VERCEL === '1' ? process.env.VERCEL_ENV : process.env.DEPLOYMENT_ENV;
  // Keep existing production windows. Never infer production from NODE_ENV (also set on previews).
  const scope = createHash('sha256')
    .update(
      JSON.stringify([stage ?? 'local', process.env.VERCEL_GIT_COMMIT_REF || process.env.VERCEL_URL || 'default'])
    )
    .digest('hex');
  const prefix = stage === 'production' ? 'stackarr:telemetry' : `stackarr:telemetry:nonprod:${scope}`;
  if (
    cachedLimiters &&
    cachedLimiters.prefix === prefix &&
    cachedLimiters.url === config.rateLimit.url &&
    cachedLimiters.token === config.rateLimit.token
  ) {
    return cachedLimiters;
  }

  const redis = new Redis(config.rateLimit);
  cachedLimiters = {
    prefix,
    url: config.rateLimit.url,
    token: config.rateLimit.token,
    registration: new Ratelimit({
      redis,
      analytics: true,
      prefix: `${prefix}:registration`,
      limiter: Ratelimit.slidingWindow(10, '1 h')
    }),
    ingest: new Ratelimit({
      redis,
      analytics: true,
      prefix: `${prefix}:ingest`,
      limiter: Ratelimit.slidingWindow(60, '1 m')
    })
  };

  return cachedLimiters;
}

function fallbackAddress(request: NextRequest) {
  return (
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-real-ip')?.trim() ||
    'unknown'
  );
}
