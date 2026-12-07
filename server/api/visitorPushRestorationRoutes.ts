import express, { type Request, type Response } from 'express';
import { sha256Hex } from '../services/securityService.ts';
import { VisitorPushRestorationRepositoryError } from '../repositories/visitorPushRestorationRepository.ts';
import { VisitorRestorationError } from '../services/visitorPushRestorationService.ts';
import type { RateLimitCheckInput, RateLimitFailureMessage } from './rateLimitResponses.ts';

export interface VisitorPushRestorationRouteService {
  exchange(input: { eventReference: unknown; subscription: unknown }): Promise<{
    grant: string;
    expiresAt: number;
  }>;
  getHistory(input: { grant: unknown; cursor?: string; limit?: unknown }): Promise<unknown>;
}

export interface VisitorPushRestorationRouteDependencies {
  createService(): VisitorPushRestorationRouteService;
  enforceRateLimits(
    res: Response,
    checks: RateLimitCheckInput[],
    message: RateLimitFailureMessage,
  ): Promise<boolean>;
}

function isExactObject(value: unknown, keys: string[]): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const actual = Object.keys(value);
  return actual.length === keys.length && actual.every((key) => keys.includes(key));
}

function respondUnavailable(res: Response): void {
  res.status(404).json({
    error: 'This CarPing notification link is unavailable. Open a recent notification or return to the QR conversation.',
  });
}

function respondWithRestorationError(res: Response, error: unknown): void {
  if (error instanceof VisitorRestorationError && error.code === 'INVALID_REQUEST') {
    res.status(400).json({ error: 'Invalid notification restoration request.' });
    return;
  }
  if (error instanceof VisitorRestorationError && error.code === 'UNAVAILABLE') {
    res.status(503).json({ error: 'Conversation restoration is temporarily unavailable.' });
    return;
  }
  if (error instanceof VisitorPushRestorationRepositoryError && error.code === 'STORAGE_UNAVAILABLE') {
    res.status(503).json({ error: 'Conversation restoration is temporarily unavailable.' });
    return;
  }
  if (error instanceof VisitorRestorationError || error instanceof VisitorPushRestorationRepositoryError) {
    respondUnavailable(res);
    return;
  }
  res.status(503).json({ error: 'Conversation restoration is temporarily unavailable.' });
}

export function createVisitorPushRestorationRouter(
  dependencies: VisitorPushRestorationRouteDependencies,
) {
  const router = express.Router();

  router.post('/visitor-push/restoration/exchange', async (req: Request, res: Response) => {
    const clientIp = req.ip || 'unknown';
    if (!(await dependencies.enforceRateLimits(res, [{
      key: `visitor_restore_exchange_ip:${clientIp}`,
      maxRequests: 30,
      windowMs: 5 * 60 * 1000,
    }], 'Notification restoration is temporarily limited.'))) return;
    if (!isExactObject(req.body, ['eventReference', 'subscription']) ||
      typeof req.body.eventReference !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(req.body.eventReference)) {
      res.status(400).json({ error: 'Invalid notification restoration request.' });
      return;
    }
    const eventKey = sha256Hex(`carping:visitor-push:restoration-rate:v1\0${req.body.eventReference}`);
    if (!(await dependencies.enforceRateLimits(res, [{
      key: `visitor_restore_exchange_event:${eventKey}`,
      maxRequests: 8,
      windowMs: 5 * 60 * 1000,
    }], 'Notification restoration is temporarily limited.'))) return;
    try {
      const result = await dependencies.createService().exchange({
        eventReference: req.body.eventReference,
        subscription: req.body.subscription,
      });
      res.json(result);
    } catch (error) {
      respondWithRestorationError(res, error);
    }
  });

  router.get('/visitor-push/restoration/history', async (req: Request, res: Response) => {
    const clientIp = req.ip || 'unknown';
    if (!(await dependencies.enforceRateLimits(res, [{
      key: `visitor_restore_history_ip:${clientIp}`,
      maxRequests: 120,
      windowMs: 5 * 60 * 1000,
    }], 'Conversation restoration is temporarily limited.'))) return;
    const authorization = req.get('Authorization') || '';
    const match = /^CarPing-Restoration ([A-Za-z0-9_-]{1,2048}\.[A-Za-z0-9_-]{1,128})$/.exec(authorization);
    if (!match) {
      respondUnavailable(res);
      return;
    }
    const grantHash = sha256Hex(`carping:visitor-push:restoration-rate:v1\0${match[1]}`);
    if (!(await dependencies.enforceRateLimits(res, [{
      key: `visitor_restore_history_grant:${grantHash}`,
      maxRequests: 60,
      windowMs: 5 * 60 * 1000,
    }], 'Conversation restoration is temporarily limited.'))) return;
    try {
      const result = await dependencies.createService().getHistory({
        grant: match[1],
        cursor: typeof req.query.cursor === 'string' ? req.query.cursor : undefined,
        limit: req.query.limit,
      });
      res.json(result);
    } catch (error) {
      respondWithRestorationError(res, error);
    }
  });

  return router;
}
