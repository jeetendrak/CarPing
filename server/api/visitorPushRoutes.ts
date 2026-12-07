import express, { type Request, type Response } from 'express';
import { sha256Hex } from '../services/securityService.ts';
import {
  assertConversationSendAllowed,
  ConversationAuthorizationError,
  type VisitorConversationCapabilityAuthorization,
} from '../services/conversationAuthorization.ts';
import {
  VisitorPushServiceError,
  type PublicVisitorPushConfiguration,
} from '../services/visitorPushService.ts';
import { VisitorPushRepositoryError } from '../repositories/visitorPushRepository.ts';
import { MessageRepositoryError } from '../repositories/messageRepository.ts';
import type { RateLimitCheckInput, RateLimitFailureMessage } from './rateLimitResponses.ts';

export interface VisitorPushServiceRoutePort {
  getPublicConfiguration(): PublicVisitorPushConfiguration;
  getBindingStatus(input: {
    endpoint: unknown;
    conversationId: string;
    visitorTokenHash: string;
    now?: Date;
  }): Promise<{ active: boolean }>;
  register(input: {
    consent: unknown;
    subscription: unknown;
    conversationId: string;
    visitorTokenHash: string;
  }): Promise<{ enabled: true }>;
  revokeConversationBinding(input: {
    endpoint: unknown;
    conversationId: string;
    visitorTokenHash: string;
  }): Promise<{ revoked: true }>;
  revokeSubscription(input: {
    endpoint: unknown;
    conversationId: string;
    visitorTokenHash: string;
  }): Promise<{ revoked: true }>;
}

export interface VisitorPushRouteDependencies {
  authorizeVisitorCapability(
    rawSecureToken: unknown,
  ): Promise<VisitorConversationCapabilityAuthorization>;
  createService(): VisitorPushServiceRoutePort;
  getPublicConfiguration(): PublicVisitorPushConfiguration;
  enforceRateLimits(
    res: Response,
    checks: RateLimitCheckInput[],
    message: RateLimitFailureMessage,
  ): Promise<boolean>;
}

function isExactObject(value: unknown, keys: string[]): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const actualKeys = Object.keys(value);
  return actualKeys.length === keys.length && actualKeys.every((key) => keys.includes(key));
}

function respondWithVisitorPushError(res: Response, error: unknown): void {
  if (error instanceof ConversationAuthorizationError) {
    res.status(error.code === 'TERMINAL_CONVERSATION' ? 409 : 404)
      .json({ error: error.code === 'TERMINAL_CONVERSATION'
        ? 'This conversation cannot enable notifications.'
        : 'Conversation unavailable.' });
    return;
  }
  if (error instanceof VisitorPushServiceError && error.code === 'INVALID_REQUEST') {
    res.status(400).json({ error: 'Invalid notification request.' });
    return;
  }
  if (
    error instanceof VisitorPushServiceError ||
    error instanceof VisitorPushRepositoryError ||
    error instanceof MessageRepositoryError
  ) {
    res.status(503).json({ error: 'Visitor notifications are temporarily unavailable.' });
    return;
  }
  res.status(500).json({ error: 'Visitor notifications request failed.' });
}

function rateKeyToken(rawToken: unknown): string {
  const token = typeof rawToken === 'string' ? rawToken : '';
  const normalizedToken = /^[a-fA-F0-9]{48}$/.test(token) ? token.toLowerCase() : token;
  return sha256Hex(normalizedToken);
}

export function createVisitorPushRouter(dependencies: VisitorPushRouteDependencies) {
  const router = express.Router();

  router.get('/visitor-push/config', (_req: Request, res: Response) => {
    res.json(dependencies.getPublicConfiguration());
  });

  router.post('/visitor-push/subscription/status', async (req: Request, res: Response) => {
    const secureToken = req.get('X-CarPing-Visitor-Capability');
    const tokenHash = rateKeyToken(secureToken);
    if (!(await dependencies.enforceRateLimits(res, [{
      key: 'visitor_push_status_capability:' + tokenHash,
      maxRequests: 60,
      windowMs: 300_000,
    }], 'Notification settings are temporarily limited.'))) return;
    if (!isExactObject(req.body, ['endpoint'])) {
      res.status(400).json({ error: 'Invalid notification request.' });
      return;
    }
    try {
      const authorization = await dependencies.authorizeVisitorCapability(secureToken);
      const result = await dependencies.createService().getBindingStatus({
        endpoint: req.body.endpoint,
        conversationId: authorization.conversationId,
        visitorTokenHash: authorization.visitorTokenHash,
      });
      res.json(result);
    } catch (error) {
      respondWithVisitorPushError(res, error);
    }
  });

  router.post(
    '/visitor-push/subscription',
    async (req: Request, res: Response) => {
      const secureToken = req.get('X-CarPing-Visitor-Capability');
      const tokenHash = rateKeyToken(secureToken);
      if (!(await dependencies.enforceRateLimits(res, [
        { key: 'visitor_push_register_capability:' + tokenHash, maxRequests: 8, windowMs: 300_000 },
      ], 'Notification setup is temporarily limited.'))) return;
      if (!isExactObject(req.body, ['consent', 'subscription'])) {
        res.status(400).json({ error: 'Invalid notification request.' });
        return;
      }
      if (!dependencies.getPublicConfiguration().enabled) {
        res.status(503).json({ error: 'Visitor notifications are temporarily unavailable.' });
        return;
      }
      try {
        const authorization = await dependencies.authorizeVisitorCapability(secureToken);
        assertConversationSendAllowed(authorization.status);
        const result = await dependencies.createService().register({
          consent: req.body.consent,
          subscription: req.body.subscription,
          conversationId: authorization.conversationId,
          visitorTokenHash: authorization.visitorTokenHash,
        });
        res.status(201).json(result);
      } catch (error) {
        respondWithVisitorPushError(res, error);
      }
    },
  );

  router.delete(
    '/visitor-push/subscription',
    async (req: Request, res: Response) => {
      const secureToken = req.get('X-CarPing-Visitor-Capability');
      const tokenHash = rateKeyToken(secureToken);
      if (!(await dependencies.enforceRateLimits(res, [
        { key: 'visitor_push_revoke_capability:' + tokenHash, maxRequests: 12, windowMs: 300_000 },
      ], 'Notification settings are temporarily limited.'))) return;
      if (!isExactObject(req.body, ['endpoint'])) {
        res.status(400).json({ error: 'Invalid notification request.' });
        return;
      }
      try {
        const authorization = await dependencies.authorizeVisitorCapability(secureToken);
        const result = await dependencies.createService().revokeConversationBinding({
          endpoint: req.body.endpoint,
          conversationId: authorization.conversationId,
          visitorTokenHash: authorization.visitorTokenHash,
        });
        res.json(result);
      } catch (error) {
        respondWithVisitorPushError(res, error);
      }
    },
  );

  router.delete(
    '/visitor-push/subscription/device',
    async (req: Request, res: Response) => {
      const secureToken = req.get('X-CarPing-Visitor-Capability');
      const tokenHash = rateKeyToken(secureToken);
      if (!(await dependencies.enforceRateLimits(res, [
        { key: 'visitor_push_device_revoke_capability:' + tokenHash, maxRequests: 8, windowMs: 300_000 },
      ], 'Notification settings are temporarily limited.'))) return;
      if (!isExactObject(req.body, ['endpoint'])) {
        res.status(400).json({ error: 'Invalid notification request.' });
        return;
      }
      try {
        const authorization = await dependencies.authorizeVisitorCapability(secureToken);
        const result = await dependencies.createService().revokeSubscription({
          endpoint: req.body.endpoint,
          conversationId: authorization.conversationId,
          visitorTokenHash: authorization.visitorTokenHash,
        });
        res.json(result);
      } catch (error) {
        respondWithVisitorPushError(res, error);
      }
    },
  );

  return router;
}
