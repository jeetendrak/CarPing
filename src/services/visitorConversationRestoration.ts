import { apiFetch, isJsonResponse, parseJsonResponse } from './apiClient.ts';
import type { VisitorPushSubscriptionLike } from './visitorPush.ts';

const EVENT_REFERENCE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const RESTORATION_GRANT_PATTERN = /^(?=.{80,2048}$)[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/;

export interface RestorationMessage {
  messageId: string;
  conversationId: string;
  senderType: 'visitor' | 'owner' | 'system';
  text: string;
  channel: 'web' | 'whatsapp';
  createdAt: unknown;
  legacyIdentityVerified?: false;
}

export interface RestorationHistory {
  conversation: {
    conversationId: string;
    status: string;
    vehicleLabel?: string;
    issueCategory?: string;
  };
  messages: RestorationMessage[];
  nextCursor?: string;
}

export interface RestorationTransport {
  request(path: string, init?: RequestInit): Promise<Response>;
}

const apiTransport: RestorationTransport = { request: (path, init) => apiFetch(path, init) };

/** Consumes the one-time fragment before any asynchronous work and strips it from the visible URL. */
export function consumeRestorationEventReference(input: {
  hash: string;
  pathname: string;
  search: string;
  history: Pick<History, 'state' | 'replaceState'>;
}): { eventReference: string | null; error: 'missing' | 'invalid' | null } {
  const match = /^#event=([A-Za-z0-9_-]{43})$/.exec(input.hash);
  input.history.replaceState(input.history.state, '', `${input.pathname}${input.search}`);
  if (!input.hash) return { eventReference: null, error: 'missing' };
  if (!match || !EVENT_REFERENCE_PATTERN.test(match[1])) {
    return { eventReference: null, error: 'invalid' };
  }
  return { eventReference: match[1], error: null };
}

async function parseResponse<T>(response: Response): Promise<T> {
  if (!isJsonResponse(response)) throw new Error('Restoration service unavailable.');
  const body = await parseJsonResponse<T & { error?: string }>(response);
  if (!response.ok) throw new Error(body.error || 'Restoration service unavailable.');
  return body;
}

export function createVisitorConversationRestorationClient(
  transport: RestorationTransport = apiTransport,
) {
  return {
    async exchange(eventReference: string, subscription: VisitorPushSubscriptionLike): Promise<{
      grant: string;
      expiresAt: number;
    }> {
      if (!EVENT_REFERENCE_PATTERN.test(eventReference)) throw new Error('Invalid restoration reference.');
      const response = await transport.request('/api/visitor-push/restoration/exchange', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventReference, subscription: subscription.toJSON() }),
        signal: AbortSignal.timeout(10_000),
      });
      const result = await parseResponse<{ grant: string; expiresAt: number }>(response);
      if (typeof result.grant !== 'string' || !RESTORATION_GRANT_PATTERN.test(result.grant) ||
        !Number.isSafeInteger(result.expiresAt)) throw new Error('Invalid restoration response.');
      return result;
    },

    async history(grant: string, cursor?: string): Promise<RestorationHistory> {
      if (typeof grant !== 'string' || !RESTORATION_GRANT_PATTERN.test(grant)) {
        throw new Error('Restoration authorization is unavailable.');
      }
      const query = new URLSearchParams({ limit: '50' });
      if (cursor) query.set('cursor', cursor);
      const response = await transport.request(
        `/api/visitor-push/restoration/history?${query.toString()}`,
        {
          headers: { Authorization: `CarPing-Restoration ${grant}` },
          signal: AbortSignal.timeout(10_000),
        },
      );
      return parseResponse<RestorationHistory>(response);
    },
  };
}

const client = createVisitorConversationRestorationClient();
export const exchangeVisitorRestoration = client.exchange;
export const fetchVisitorRestorationHistory = client.history;
