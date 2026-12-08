import crypto from 'node:crypto';
import express, { type Express, type Request, type Response } from 'express';
import {
  normalizeMetaStatus,
  sanitizeMetaText,
  verifyMetaWebhookSignature,
  verifyMetaWebhookToken,
} from '../providers/metaWebhookAdapter.ts';
import { applyMetaProviderStatus } from '../repositories/metaNotificationRepository.ts';
import { enforceRateLimits } from './rateLimitResponses.ts';
import { resolveMetaWhatsAppReplyBinding } from '../repositories/metaNotificationRepository.ts';
import { createMessageService } from '../services/messageService.ts';
import { messageRepository } from '../repositories/messageRepository.ts';
import { normalizeContactNumber } from '../../src/services/contactNumber.ts';

const messaging = createMessageService(messageRepository);

export interface MetaWebhookDependencies {
  resolveReplyBinding: typeof resolveMetaWhatsAppReplyBinding;
  sendOwnerMessage: (
    conversationId: string,
    verifiedOwnerUid: string,
    input: { message: string; idempotencyKey: string },
  ) => Promise<{ duplicate?: boolean }>;
}

const productionDependencies: MetaWebhookDependencies = {
  resolveReplyBinding: resolveMetaWhatsAppReplyBinding,
  sendOwnerMessage: (conversationId, ownerUid, input) =>
    messaging.sendOwnerMessage(conversationId, ownerUid, input, 'whatsapp'),
};

export const META_WEBHOOK_MOUNT_PATH = '/api/webhooks/notifications/meta';

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

export function createMetaWebhookRouter(dependencies: MetaWebhookDependencies = productionDependencies): express.Router {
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
      let inboundProcessed = 0;
      let inboundRejected = 0;
      let duplicateInbound = 0;
      let sawInboundMessages = false;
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
          const rawMessages = (value as Record<string, unknown>).messages;
          if (rawMessages !== undefined && !Array.isArray(rawMessages)) {
            res.status(400).json({ error: 'Malformed Meta callback messages.' });
            return;
          }
          if (Array.isArray(rawMessages) && rawMessages.length > 0) sawInboundMessages = true;
          for (const rawMessage of (rawMessages || []) as unknown[]) {
            if (!rawMessage || typeof rawMessage !== 'object' || Array.isArray(rawMessage)) {
              res.status(400).json({ error: 'Malformed Meta callback message.' });
              return;
            }
            const message = rawMessage as Record<string, unknown>;
            const providerMessageId = sanitizeMetaText(message.id, 200);
            const rawFrom = sanitizeMetaText(message.from, 20);
            const senderPhone = /^\d{8,15}$/.test(rawFrom)
              ? normalizeContactNumber(`+${rawFrom}`)
              : normalizeContactNumber(rawFrom);
            const context = message.context && typeof message.context === 'object' && !Array.isArray(message.context)
              ? message.context as Record<string, unknown>
              : {};
            const contextProviderId = sanitizeMetaText(context.id, 200);
            const textObject = message.text && typeof message.text === 'object' && !Array.isArray(message.text)
              ? message.text as Record<string, unknown>
              : {};
            const text = sanitizeMetaText(textObject.body, 1000);
            if (!providerMessageId || !senderPhone || !contextProviderId || !text || message.type !== 'text') {
              inboundRejected += 1;
              continue;
            }
            try {
              const binding = await dependencies.resolveReplyBinding({
                providerId: contextProviderId,
                senderPhone,
              });
              if (!binding) {
                inboundRejected += 1;
                continue;
              }
              const result = await dependencies.sendOwnerMessage(
                binding.conversationId,
                binding.ownerUid,
                {
                  message: text,
                  idempotencyKey: crypto.createHash('sha256')
                    .update(`carping:meta-inbound:v1\0${providerMessageId}`).digest('hex'),
                },
              );
              inboundProcessed += 1;
              if (result.duplicate) duplicateInbound += 1;
            } catch {
              inboundRejected += 1;
            }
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
        processed: outcomes.length + inboundProcessed,
        ...(sawInboundMessages ? { inboundProcessed, inboundRejected, duplicateInbound } : {}),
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
