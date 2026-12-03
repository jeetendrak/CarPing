import type { Response } from 'express';
import { checkRateLimit, type RateLimitResult } from '../services/rateLimitStore.ts';

export interface RateLimitCheckInput {
  key: string;
  maxRequests: number;
  windowMs: number;
}

export type RateLimitFailureMessage = string | ((retryAfterSec: number) => string);

export async function enforceRateLimits(
  res: Response,
  checks: RateLimitCheckInput[],
  limitedMessage: RateLimitFailureMessage,
  check: typeof checkRateLimit = checkRateLimit,
): Promise<boolean> {
  let results: RateLimitResult[];
  try {
    results = await Promise.all(
      checks.map(({ key, maxRequests, windowMs }) => check(key, maxRequests, windowMs)),
    );
  } catch {
    res.status(503).json({ error: 'Rate limiting is temporarily unavailable.' });
    return false;
  }

  const denied = results.filter((result) => !result.allowed);
  if (denied.length > 0) {
    const retryAfterSec = Math.max(...denied.map((result) => result.retryAfterSec));
    const error = typeof limitedMessage === 'function'
      ? limitedMessage(retryAfterSec)
      : limitedMessage;
    res.status(429).json({ error });
    return false;
  }
  return true;
}
