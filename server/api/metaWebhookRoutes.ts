import express, { type Express, type Request, type Response } from 'express';
import {
  normalizeMetaStatus,
  hasMetaInboundMessages,
  sanitizeMetaText,
  verifyMetaWebhookSignature,
  verifyMetaWebhookToken,
} from '../providers/metaWebhookAdapter.ts';
import { applyMetaProviderStatus } from '../repositories/metaNotificationRepository.ts';
import { enforceRateLimits } from './rateLimitResponses.ts';

export const META_WEBHOOK_MOUNT_PATH = '/api/webhooks/notifications/meta';

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

export function createMetaWebhookRouter(): express.Router {
  const router = express.Router();

  router.get('/', (req: Request, res: Response) => {
    const verifyToken = process.env.META_WHATSAPP_WEBHOOK_VERIFY_TOKEN || '';
    if (
      !verifyToken ||
      req.query['hub.mode'] !== 'subscribe' ||
      !verifyMetaWebhookToken(req.query['hub.verify_token'], verifyToken)
    ) {
      res.sendStatus(403);
      return;
    }

    const challenge = req.query['hub.challenge'];
    if (typeof challenge !== 'string' || challenge.length === 0) {
      res.status(400).send('Invalid webhook challenge.');
      return;
    }
    res.type('text/plain').send(challenge);
  });

  router.post('/', async (req: RawBodyRequest, res: Response) => {
    if (!(await enforceRateLimits(res, [{
      key: `webhook:meta:${req.ip || 'unknown'}`,
      maxRequests: 300,
      windowMs: 60 * 1000,
    }], 'Webhook requests are temporarily limited.'))) return;
    const appSecret = process.env.META_WHATSAPP_APP_SECRET || '';
    if (
      !req.rawBody ||
      !verifyMetaWebhookSignature(
        req.rawBody,
        req.headers['x-hub-signature-256'],
        appSecret
      )
    ) {
      res.status(401).json({ error: 'Invalid notification callback authentication.' });
      return;
    }

    try {
      const payload = req.body;
      if (
        !payload ||
        typeof payload !== 'object' ||
        Array.isArray(payload) ||
        !Array.isArray(payload.entry)
      ) {
        res.status(400).json({ error: 'Malformed Meta callback payload.' });
        return;
      }

      const entries = payload.entry as Array<Record<string, unknown>>;
      if (
        entries.some(
          (entry) =>
            !entry ||
            typeof entry !== 'object' ||
            Array.isArray(entry) ||
            !Array.isArray(entry.changes)
        )
      ) {
        res.status(400).json({ error: 'Malformed Meta callback entry.' });
        return;
      }

      const outcomes: string[] = [];
      let unsupportedInboundMessages = false;
      for (const entry of entries) {
        const changes = entry.changes as unknown[];
        if (changes.some((change) => !change || typeof change !== 'object' || Array.isArray(change))) {
          res.status(400).json({ error: 'Malformed Meta callback change.' });
          return;
        }
        for (const change of changes) {
          const value = (change as Record<string, unknown>).value;
          if (!value || typeof value !== 'object' || Array.isArray(value)) {
            res.status(400).json({ error: 'Malformed Meta callback change value.' });
            return;
          }
          if (hasMetaInboundMessages(value)) {
            // This release does not support inbound WhatsApp chat. Acknowledge
            // receipt transparently to avoid provider retry storms, but report
            // zero processed messages and an explicit unsupported flag.
            unsupportedInboundMessages = true;
          }
          const rawStatuses = (value as Record<string, unknown>).statuses;
          if (rawStatuses === undefined) continue;
          if (
            !Array.isArray(rawStatuses) ||
            rawStatuses.some(
              (status) => !status || typeof status !== 'object' || Array.isArray(status)
            )
          ) {
            res.status(400).json({ error: 'Malformed Meta callback statuses.' });
            return;
          }

          for (const status of rawStatuses as Array<Record<string, unknown>>) {
            const providerId = sanitizeMetaText(status.id, 200);
            const normalizedStatus = normalizeMetaStatus(status.status);
            const timestamp = sanitizeMetaText(status.timestamp, 32);
            if (!providerId || !timestamp || normalizedStatus === 'unknown') continue;
            outcomes.push(await applyMetaProviderStatus({
              providerId,
              eventIdentity: `${providerId}:${normalizedStatus}:${timestamp}`,
              status: normalizedStatus,
              safeRawStatus: normalizedStatus,
            }));
          }
        }
      }

      res.json({
        received: true,
        processed: outcomes.length,
        ...(unsupportedInboundMessages ? { unsupportedInboundMessages: true } : {}),
      });
    } catch {
      res.status(500).json({ error: 'Notification callback processing failed.' });
    }
  });

  return router;
}

export function mountMetaWebhookRouter(app: Pick<Express, 'use'>): void {
  app.use(META_WEBHOOK_MOUNT_PATH, createMetaWebhookRouter());
}
