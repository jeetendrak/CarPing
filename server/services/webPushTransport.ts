import { BlockList, isIP, type LookupFunction } from 'node:net';
import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import type { NormalizedPushSubscription } from './visitorPushService.ts';
import type { VapidDetails } from 'web-push';

export type PushProviderOutcome =
  | { kind: 'accepted'; statusCode: number }
  | { kind: 'gone'; statusCode: 404 | 410 }
  | { kind: 'retry'; statusCode?: number; retryAfterMs?: number }
  | { kind: 'permanent'; statusCode?: number; category: 'unsafe_endpoint' | 'invalid_request' | 'provider_rejected' };

export interface WebPushRequestDetails {
  endpoint: string;
  method: string;
  headers: Record<string, string | number>;
  body: Buffer | null;
}

export interface WebPushGenerator {
  generateRequestDetails(
    subscription: NormalizedPushSubscription,
    payload: string,
    options: {
      vapidDetails: VapidDetails;
      TTL: number;
      urgency: 'normal';
      contentEncoding: 'aes128gcm';
    },
  ): WebPushRequestDetails;
}

export interface ResolvedPushAddress {
  address: string;
  family: 4 | 6;
}

export interface PushHttpResponse {
  statusCode: number;
  retryAfter?: string;
}

export interface PushHttpPort {
  request(
    input: {
      hostname: string;
      path: string;
      headers: Record<string, string | number>;
      body: Buffer | null;
      address: ResolvedPushAddress;
    },
  ): Promise<PushHttpResponse>;
}

const ALLOWED_PUSH_HOSTS = new Set([
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'web.push.apple.com',
]);
const CONNECT_TIMEOUT_MS = 3_000;
const REQUEST_TIMEOUT_MS = 8_000;
const MAX_RESPONSE_BYTES = 8 * 1024;
const MAX_REQUEST_BYTES = 8 * 1024;
const MAX_RETRY_AFTER_MS = 6 * 60 * 60 * 1000;

function createBlockedIpv4Addresses(): BlockList {
  const blocked = new BlockList();
  for (const [subnet, prefix] of [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
    ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
    ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
    ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
  ] as const) blocked.addSubnet(subnet, prefix, 'ipv4');
  return blocked;
}

function createBlockedIpv6Addresses(): BlockList {
  const blocked = new BlockList();
  for (const [subnet, prefix] of [
    ['::', 128], ['::1', 128], ['::ffff:0:0', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48],
    ['100::', 64], ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7],
    ['fe80::', 10], ['ff00::', 8],
  ] as const) blocked.addSubnet(subnet, prefix, 'ipv6');
  return blocked;
}

const BLOCKED_IPV4_ADDRESSES = createBlockedIpv4Addresses();
const BLOCKED_IPV6_ADDRESSES = createBlockedIpv6Addresses();

export function isPublicPushAddress(address: string, family: number): boolean {
  if (family === 4) return isIP(address) === 4 && !BLOCKED_IPV4_ADDRESSES.check(address, 'ipv4');
  if (family !== 6 || isIP(address) !== 6 || BLOCKED_IPV6_ADDRESSES.check(address, 'ipv6')) return false;
  // Only globally routable IPv6 unicast is eligible; this rejects future special-use ranges by default.
  const first = Number.parseInt(address.split(':')[0] || '0', 16);
  return first >= 0x2000 && first <= 0x3fff;
}

function parseSafeEndpoint(value: string): URL | null {
  let endpoint: URL;
  try {
    endpoint = new URL(value);
  } catch {
    return null;
  }
  const hostname = endpoint.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (endpoint.protocol !== 'https:' || !ALLOWED_PUSH_HOSTS.has(hostname) ||
    endpoint.username || endpoint.password || endpoint.hash ||
    (endpoint.port && endpoint.port !== '443') || isIP(hostname) !== 0) return null;
  return endpoint;
}

function parseRetryAfter(value: string | undefined, nowMs: number): number | undefined {
  if (!value || value.length > 128) return undefined;
  if (/^\d{1,8}$/.test(value)) {
    return Math.min(MAX_RETRY_AFTER_MS, Number(value) * 1000);
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return undefined;
  return Math.max(0, Math.min(MAX_RETRY_AFTER_MS, parsed - nowMs));
}

function withDeadline<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('deadline')), timeoutMs);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      () => { clearTimeout(timer); reject(new Error('request_failed')); },
    );
  });
}

async function resolveAllowedAddresses(hostname: string): Promise<ResolvedPushAddress[]> {
  let records: Array<{ address: string; family: number }>;
  try {
    records = await withDeadline(dnsLookup(hostname, { all: true, verbatim: true }), CONNECT_TIMEOUT_MS);
  } catch {
    throw new Error('dns_failure');
  }
  if (records.length < 1 || records.length > 16 ||
    records.some(({ address, family }) => !isPublicPushAddress(address, family))) {
    throw new Error('unsafe_address');
  }
  return records.map(({ address, family }) => ({ address, family: family as 4 | 6 }));
}

export function createBoundedHttpsRequestPort(
  requestFactory: typeof httpsRequest = httpsRequest,
  limits: { connectTimeoutMs?: number; requestTimeoutMs?: number; maxResponseBytes?: number } = {},
): PushHttpPort {
  const connectTimeoutMs = limits.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
  const requestTimeoutMs = limits.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  const maxResponseBytes = limits.maxResponseBytes ?? MAX_RESPONSE_BYTES;
  return {
    request(input) {
      return new Promise((resolve, reject) => {
        let settled = false;
        let responseBytes = 0;
        const finishReject = () => {
          if (settled) return;
          settled = true;
          reject(new Error('request_failed'));
        };
        const lookup: LookupFunction = (_hostname, options, callback) => {
          const address = input.address;
          if (options && 'all' in options && options.all) {
            callback(null, [{ address: address.address, family: address.family }]);
          } else {
            callback(null, address.address, address.family);
          }
        };
        const request = requestFactory({
          protocol: 'https:',
          hostname: input.hostname,
          port: 443,
          path: input.path,
          method: 'POST',
          headers: input.headers,
          lookup,
          servername: input.hostname,
          rejectUnauthorized: true,
          agent: false,
          maxHeaderSize: 16 * 1024,
          timeout: connectTimeoutMs,
        }, (response) => {
          response.on('data', (chunk: Buffer) => {
            responseBytes += chunk.length;
            if (responseBytes > maxResponseBytes) response.destroy(new Error('response_too_large'));
          });
          response.on('end', () => {
            if (settled) return;
            settled = true;
            resolve({
              statusCode: response.statusCode || 0,
              retryAfter: typeof response.headers['retry-after'] === 'string'
                ? response.headers['retry-after']
                : undefined,
            });
          });
          response.on('error', finishReject);
        });
        const totalTimer = setTimeout(() => request.destroy(new Error('deadline')), requestTimeoutMs);
        request.on('close', () => clearTimeout(totalTimer));
        request.on('timeout', () => request.destroy(new Error('connect_timeout')));
        request.on('error', finishReject);
        if (input.body) request.write(input.body);
        request.end();
      });
    },
  };
}

function defaultHttpPort(): PushHttpPort {
  return createBoundedHttpsRequestPort();
}

export function createWebPushTransport(input: {
  generator: WebPushGenerator;
  http?: PushHttpPort;
  resolve?: (hostname: string) => Promise<ResolvedPushAddress[]>;
  now?: () => number;
}) {
  const http = input.http ?? defaultHttpPort();
  const resolve = input.resolve ?? resolveAllowedAddresses;
  const now = input.now ?? Date.now;

  return {
    async send(
      subscription: NormalizedPushSubscription,
      payload: { version: 1; type: 'owner_reply'; eventId: string },
      vapidDetails: VapidDetails,
    ): Promise<PushProviderOutcome> {
      const endpoint = parseSafeEndpoint(subscription.endpoint);
      if (!endpoint || !/^[A-Za-z0-9_-]{43}$/.test(payload.eventId)) {
        return { kind: 'permanent', category: 'unsafe_endpoint' };
      }
      let details: WebPushRequestDetails;
      try {
        details = input.generator.generateRequestDetails(subscription, JSON.stringify(payload), {
          vapidDetails,
          TTL: 24 * 60 * 60,
          urgency: 'normal',
          contentEncoding: 'aes128gcm',
        });
      } catch {
        return { kind: 'permanent', category: 'invalid_request' };
      }
      if (details.endpoint !== subscription.endpoint || details.method !== 'POST' ||
        !(details.body instanceof Buffer) || details.body.length > MAX_REQUEST_BYTES ||
        !details.headers || typeof details.headers.Authorization !== 'string') {
        return { kind: 'permanent', category: 'invalid_request' };
      }
      let addresses: ResolvedPushAddress[];
      try {
        addresses = await resolve(endpoint.hostname);
      } catch (error) {
        return error instanceof Error && error.message === 'unsafe_address'
          ? { kind: 'permanent', category: 'unsafe_endpoint' }
          : { kind: 'retry' };
      }
      if (!Array.isArray(addresses) || addresses.length < 1 || addresses.length > 16 ||
        addresses.some(({ address, family }) => !isPublicPushAddress(address, family))) {
        return { kind: 'permanent', category: 'unsafe_endpoint' };
      }
      const response = await http.request({
        hostname: endpoint.hostname,
        path: endpoint.pathname + endpoint.search,
        headers: details.headers,
        body: details.body,
        address: addresses[0],
      }).catch(() => null);
      if (!response) return { kind: 'retry' };
      const statusCode = response.statusCode;
      if (statusCode >= 200 && statusCode <= 299) return { kind: 'accepted', statusCode };
      if (statusCode === 404 || statusCode === 410) return { kind: 'gone', statusCode };
      if (statusCode === 429) return {
        kind: 'retry', statusCode,
        retryAfterMs: parseRetryAfter(response.retryAfter, now()),
      };
      if (statusCode >= 500 && statusCode <= 599) return { kind: 'retry', statusCode };
      return { kind: 'permanent', statusCode, category: 'provider_rejected' };
    },
  };
}

export async function loadWebPushGenerator(): Promise<WebPushGenerator> {
  const module = await import('web-push');
  return { generateRequestDetails: module.generateRequestDetails };
}
