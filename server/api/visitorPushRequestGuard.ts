import express, { type NextFunction, type Request, type Response } from 'express';
import type { RateLimitCheckInput, RateLimitFailureMessage } from './rateLimitResponses.ts';

const PUSH_SUBSCRIPTION_PATH = /^\/api\/visitor-push\/subscription(?:\/(?:status|device))?\/?$/;
const RESTORATION_EXCHANGE_PATH = /^\/api\/visitor-push\/restoration\/exchange\/?$/;
const MAX_PUSH_REQUEST_BYTES = 8 * 1024;

export interface VisitorPushRequestGuardDependencies {
  enforceRateLimits(
    res: Response,
    checks: RateLimitCheckInput[],
    message: RateLimitFailureMessage,
  ): Promise<boolean>;
}

function requestPolicy(req: Request): { name: string; maxRequests: number } | null {
  if (req.method === 'POST' && RESTORATION_EXCHANGE_PATH.test(req.path)) {
    return { name: 'restoration_exchange', maxRequests: 30 };
  }
  if (!PUSH_SUBSCRIPTION_PATH.test(req.path)) return null;
  if (req.method === 'POST' && req.path.endsWith('/status')) {
    return { name: 'status', maxRequests: 60 };
  }
  if (req.method === 'POST') return { name: 'register', maxRequests: 30 };
  if (req.method === 'DELETE' && req.path.endsWith('/device')) {
    return { name: 'device_revoke', maxRequests: 20 };
  }
  if (req.method === 'DELETE') return { name: 'revoke', maxRequests: 30 };
  return null;
}

/** Apply IP limits and a small bounded JSON parser before the shared 1 MiB parser. */
export function createVisitorPushRequestGuard(
  dependencies: VisitorPushRequestGuardDependencies,
) {
  const parseBoundedJson = express.raw({
    limit: MAX_PUSH_REQUEST_BYTES,
    type: () => true,
  });

  return (req: Request, res: Response, next: NextFunction): void => {
    const policy = requestPolicy(req);
    if (!policy) {
      next();
      return;
    }

    void (async () => {
      const allowed = await dependencies.enforceRateLimits(res, [{
        key: `visitor_push_${policy.name}_ip:${req.ip || 'unknown'}`,
        maxRequests: policy.maxRequests,
        windowMs: 300_000,
      }], 'Visitor notification requests are temporarily limited.');
      if (!allowed) return;

      parseBoundedJson(req, res, (error?: unknown) => {
        if (error) {
          next(error);
          return;
        }
        if (!Buffer.isBuffer(req.body)) {
          res.status(400).json({ error: 'Invalid notification request.' });
          return;
        }
        try {
          req.body = JSON.parse(req.body.toString('utf8')) as unknown;
        } catch {
          res.status(400).json({ error: 'Invalid notification request.' });
          return;
        }
        next();
      });
    })().catch(next);
  };
}
