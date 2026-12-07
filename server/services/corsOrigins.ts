import type { NextFunction, Request, Response } from 'express';

const PRODUCTION_FRONTEND_ORIGIN = 'https://carping.learncraft.in';
const PRODUCTION_ORIGINS = new Set([PRODUCTION_FRONTEND_ORIGIN]);
const LOCAL_DEVELOPMENT_ORIGINS = [
  'http://localhost:5173',
  'http://localhost:3000',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:3000',
];

export interface CorsEnvironment {
  CARPING_ENV?: string;
  NODE_ENV?: string;
  APP_URL?: string;
  CORS_ALLOWED_ORIGINS?: string;
}

function parseOrigin(rawValue: string, name: string, requireHttps: boolean): string {
  const raw = rawValue.trim();
  if (!raw || raw.includes('*')) throw new Error(`${name} must contain explicit origins.`);

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${name} contains an invalid origin.`);
  }

  if (
    !['http:', 'https:'].includes(parsed.protocol) ||
    (requireHttps && parsed.protocol !== 'https:') ||
    parsed.origin !== raw ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error(`${name} must contain valid ${requireHttps ? 'HTTPS ' : ''}origins without paths.`);
  }
  return parsed.origin;
}

function configuredOrigins(environment: CorsEnvironment, requireHttps: boolean): Set<string> {
  const raw = (environment.CORS_ALLOWED_ORIGINS || '').trim();
  if (!raw) return new Set();
  return new Set(raw.split(',').map((origin) => parseOrigin(origin, 'CORS_ALLOWED_ORIGINS', requireHttps)));
}

export function buildAllowedOrigins(environment: CorsEnvironment = process.env): Set<string> {
  const carpingEnvironment = environment.CARPING_ENV;
  if (carpingEnvironment && !['production', 'staging'].includes(carpingEnvironment)) {
    throw new Error('CARPING_ENV must be production or staging when set.');
  }

  if (carpingEnvironment === 'staging') {
    const appUrl = environment.APP_URL
      ? parseOrigin(environment.APP_URL, 'APP_URL', true)
      : '';
    const allowed = configuredOrigins(environment, true);
    if (!appUrl || allowed.size === 0 || !allowed.has(appUrl)) {
      throw new Error('Staging requires APP_URL and CORS_ALLOWED_ORIGINS to include the staging frontend origin.');
    }
    if ([...allowed].some((origin) => PRODUCTION_ORIGINS.has(origin))) {
      throw new Error('Staging CORS cannot include a production CarPing frontend origin.');
    }
    return allowed;
  }

  if (environment.NODE_ENV === 'production') {
    const allowed = new Set(PRODUCTION_ORIGINS);
    for (const origin of configuredOrigins(environment, true)) allowed.add(origin);
    return allowed;
  }

  const allowed = new Set([PRODUCTION_FRONTEND_ORIGIN, ...LOCAL_DEVELOPMENT_ORIGINS]);
  for (const origin of configuredOrigins(environment, false)) allowed.add(origin);
  if (environment.APP_URL) allowed.add(parseOrigin(environment.APP_URL, 'APP_URL', false));
  return allowed;
}

export function createCorsMiddleware(
  allowedOrigins: ReadonlySet<string>,
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    const requestOrigin = req.headers.origin;
    res.setHeader('Vary', 'Origin');

    if (typeof requestOrigin === 'string' && requestOrigin.length > 0) {
      if (!allowedOrigins.has(requestOrigin)) {
        if (req.method === 'OPTIONS') {
          res.status(403).json({ error: 'CORS origin not allowed.' });
          return;
        }
        if (req.path.startsWith('/api')) {
          res.status(403).json({ error: 'CORS origin not allowed.' });
          return;
        }
      } else {
        res.setHeader('Access-Control-Allow-Origin', requestOrigin);
        res.setHeader(
          'Access-Control-Allow-Methods',
          'GET, POST, PUT, PATCH, DELETE, OPTIONS'
        );
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Authorization, Content-Type, X-CarPing-Visitor-Capability'
        );
        res.setHeader('Access-Control-Max-Age', '86400');
      }
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    next();
  };
}
