import { initializeProtectedApiClient } from './environmentProtection.ts';

declare const __CARPING_VERCEL_BUILD__: boolean;
declare const __CARPING_VERCEL_ENV__: string;

const VERCEL_BUILD =
  typeof __CARPING_VERCEL_BUILD__ !== 'undefined' && __CARPING_VERCEL_BUILD__;
const VERCEL_ENV = typeof __CARPING_VERCEL_ENV__ !== 'undefined' ? __CARPING_VERCEL_ENV__ : '';
const CARPING_ENV =
  typeof import.meta !== 'undefined' ? String(import.meta.env?.VITE_CARPING_ENV || '') : '';
const RAW_CONFIGURED_API_BASE =
  typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE_URL
    ? String(import.meta.env.VITE_API_BASE_URL)
    : '';

const IS_PRODUCTION =
  typeof import.meta !== 'undefined' && Boolean(import.meta.env?.PROD);

export function normalizeApiBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  const withoutTrailingSlash = trimmed.replace(/\/+$/, '');
  const withoutTrailingApi = withoutTrailingSlash.replace(/\/api$/i, '');
  if (!/^https?:\/\//i.test(withoutTrailingApi)) {
    return '';
  }
  return withoutTrailingApi;
}

const IS_STAGING =
  typeof import.meta !== 'undefined' &&
  (
    import.meta.env?.MODE === 'staging' ||
    String(import.meta.env?.VITE_CARPING_ENV || '').trim().toLowerCase() === 'staging'
  );

const RESOLVED_API_ORIGIN = normalizeApiBaseUrl(RAW_CONFIGURED_API_BASE);

const DEFAULT_PRODUCTION_API_ORIGIN = 'https://api.carping.learncraft.in';

initializeProtectedApiClient(
  {
    vercelBuild: VERCEL_BUILD,
    vercelEnv: VERCEL_ENV,
    carpingEnv: CARPING_ENV,
    apiBaseUrl: RAW_CONFIGURED_API_BASE,
  },
  () => undefined
);

if (IS_STAGING) {
  if (!RESOLVED_API_ORIGIN) {
    throw new Error(
      '[CarPing Security] Staging requires VITE_API_BASE_URL to point to the staging backend. API requests are blocked.'
    );
  }

  if (new URL(RESOLVED_API_ORIGIN).hostname.toLowerCase() === 'api.carping.learncraft.in') {
    throw new Error(
      '[CarPing Security] Staging must not use the production CarPing API hostname.'
    );
  }
}

function inferRuntimeApiOrigin(): string {
  if (IS_STAGING) {
    return RESOLVED_API_ORIGIN;
  }
  if (RESOLVED_API_ORIGIN) {
    return RESOLVED_API_ORIGIN;
  }
  if (typeof window !== 'undefined' && window.location) {
    const host = window.location.hostname.toLowerCase();
    if (host === 'carping.learncraft.in' || host === 'www.carping.learncraft.in') {
      return DEFAULT_PRODUCTION_API_ORIGIN;
    }
    if (window.location.origin) {
      return window.location.origin;
    }
  }
  if (IS_PRODUCTION) {
    return DEFAULT_PRODUCTION_API_ORIGIN;
  }
  return '';
}

export function normalizeApiPath(path: string): string {
  const trimmed = path.trim();
  if (!trimmed) return '/api';
  const withLeadingSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  if (withLeadingSlash === '/api' || withLeadingSlash.startsWith('/api/')) {
    return withLeadingSlash.replace(/^\/api\/api(\/|$)/, '/api$1');
  }
  return `/api${withLeadingSlash}`;
}

export function getApiOrigin(): string {
  const inferred = inferRuntimeApiOrigin();
  if (IS_STAGING && !inferred) {
    throw new Error(
      '[CarPing Security] Staging API origin is not configured. API requests are blocked.'
    );
  }
  return inferred || 'http://localhost:3000';
}

export function getConfiguredApiOriginOrEmpty(): string {
  if (IS_STAGING) return RESOLVED_API_ORIGIN;
  if (RESOLVED_API_ORIGIN) return RESOLVED_API_ORIGIN;
  if (typeof window !== 'undefined' && window.location) {
    const host = window.location.hostname.toLowerCase();
    if (host === 'carping.learncraft.in' || host === 'www.carping.learncraft.in') {
      return DEFAULT_PRODUCTION_API_ORIGIN;
    }
    if (window.location.origin) {
      return window.location.origin;
    }
  }
  return '';
}

export function buildApiUrl(path: string): string {
  const normalizedPath = normalizeApiPath(path);
  if (IS_STAGING && !RESOLVED_API_ORIGIN) {
    throw new Error(
      '[CarPing Security] Staging API origin is not configured. API requests are blocked.'
    );
  }
  if (RESOLVED_API_ORIGIN) {
    return `${RESOLVED_API_ORIGIN}${normalizedPath}`;
  }
  if (typeof window !== 'undefined' && window.location) {
    const host = window.location.hostname.toLowerCase();
    if (host === 'carping.learncraft.in' || host === 'www.carping.learncraft.in') {
      return `${DEFAULT_PRODUCTION_API_ORIGIN}${normalizedPath}`;
    }
  }
  if (IS_PRODUCTION && typeof window === 'undefined') {
    return `${DEFAULT_PRODUCTION_API_ORIGIN}${normalizedPath}`;
  }
  return normalizedPath;
}

export function buildBackendEndpointUrl(path: string): string {
  const normalizedPath = normalizeApiPath(path);
  const origin = getConfiguredApiOriginOrEmpty();
  if (IS_STAGING && !origin) {
    throw new Error(
      '[CarPing Security] Staging API origin is not configured. Backend requests are blocked.'
    );
  }
  return origin ? `${origin}${normalizedPath}` : normalizedPath;
}

export function isJsonResponse(res: Response): boolean {
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  return ct.includes('application/json') || ct.includes('+json');
}

export class NonJsonApiResponseError extends Error {
  status: number;
  contentType: string;

  constructor(status: number, contentType: string, message?: string) {
    super(
      message ||
        `Expected JSON from CarPing API (HTTP ${status}, content-type: ${contentType || 'unknown'}).`
    );
    this.name = 'NonJsonApiResponseError';
    this.status = status;
    this.contentType = contentType;
  }
}

export async function parseJsonResponse<T = Record<string, unknown>>(
  res: Response
): Promise<T> {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const rawText = await res.text();

  if (!rawText.trim()) {
    if (!res.ok) {
      throw new Error(`API request failed with HTTP ${res.status} and an empty response body.`);
    }
    return {} as T;
  }

  const trimmed = rawText.trim();
  const looksLikeHtml =
    trimmed.startsWith('<!DOCTYPE') ||
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<html') ||
    contentType.includes('text/html');

  if (looksLikeHtml || !isJsonResponse(res)) {
    try {
      return JSON.parse(trimmed) as T;
    } catch {
      throw new NonJsonApiResponseError(
        res.status,
        contentType,
        looksLikeHtml
          ? `Received an HTML page instead of API JSON (HTTP ${res.status}). Check that VITE_API_BASE_URL points to the CarPing Express backend.`
          : `Unexpected non-JSON response from API (HTTP ${res.status}).`
      );
    }
  }

  try {
    return JSON.parse(trimmed) as T;
  } catch {
    throw new Error(`Malformed JSON received from CarPing API (HTTP ${res.status}).`);
  }
}

export async function apiFetch(
  path: string,
  init?: RequestInit
): Promise<Response> {
  const url = buildApiUrl(path);
  return fetch(url, init);
}

export async function apiJson<T = Record<string, unknown>>(
  path: string,
  init?: RequestInit
): Promise<{ res: Response; data: T }> {
  const res = await apiFetch(path, init);
  const data = await parseJsonResponse<T>(res);
  return { res, data };
}
