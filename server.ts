import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createApiRouter } from './server/api/routes.ts';
import { createMetaWebhookRouter } from './server/api/metaWebhookRoutes.ts';
import {
  isUsingDefaultPinPepper,
  validateActivationPinPepperConfiguration,
} from './server/services/securityService.ts';

function normalizeOrigin(raw: string): string {
  try {
    const u = new URL(raw.trim());
    return u.origin;
  } catch {
    return raw.trim().replace(/\/+$/, '');
  }
}

function buildAllowedOrigins(isProd: boolean): Set<string> {
  const allowed = new Set<string>(['https://carping.learncraft.in']);

  const extraOrigins = (process.env.CORS_ALLOWED_ORIGINS || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  for (const origin of extraOrigins) {
    allowed.add(normalizeOrigin(origin));
  }

  if (!isProd) {
    allowed.add('http://localhost:5173');
    allowed.add('http://localhost:3000');
    allowed.add('http://127.0.0.1:5173');
    allowed.add('http://127.0.0.1:3000');
    if (process.env.APP_URL) {
      allowed.add(normalizeOrigin(process.env.APP_URL));
    }
  }

  return allowed;
}

async function startServer() {
  const app = express();
  const isProd = process.env.NODE_ENV === 'production';
  const PORT = Number(process.env.PORT) || 3000;
  const allowedOrigins = buildAllowedOrigins(isProd);

  validateActivationPinPepperConfiguration();
  if (isProd && isUsingDefaultPinPepper()) {
    console.warn(
      '[CarPing] Warning: CARPING_PIN_PEPPER is not set; using fallback pepper. Configure a 32+ byte CARPING_PIN_PEPPER secret in Render.'
    );
  }

  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  // Strict CORS registered BEFORE API routes
  app.use((req: Request, res: Response, next: NextFunction) => {
    const requestOrigin = req.headers.origin;
    res.setHeader('Vary', 'Origin');

    if (typeof requestOrigin === 'string' && requestOrigin.length > 0) {
      const normalized = normalizeOrigin(requestOrigin);
      if (!allowedOrigins.has(normalized)) {
        if (req.method === 'OPTIONS') {
          res.status(403).json({ error: 'CORS origin not allowed.' });
          return;
        }
        if (req.path.startsWith('/api')) {
          res.status(403).json({ error: 'CORS origin not allowed.' });
          return;
        }
      } else {
        res.setHeader('Access-Control-Allow-Origin', normalized);
        res.setHeader(
          'Access-Control-Allow-Methods',
          'GET, POST, PUT, PATCH, DELETE, OPTIONS'
        );
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Authorization, Content-Type'
        );
        res.setHeader('Access-Control-Max-Age', '86400');
      }
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    next();
  });

  // Preserve raw body for Razorpay, Cashfree & Meta webhook HMAC verification
  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
      },
    })
  );

  // Mount dedicated Meta webhook before the broad API router
  app.use('/api/webhooks/notifications/meta', createMetaWebhookRouter());

  // Mount CarPing REST API
  app.use('/api', createApiRouter());

  // Unknown /api/* routes must always return JSON 404 (never HTML)
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    // In production on Render, frontend is served independently by Hostinger.
    app.get('/', (_req: Request, res: Response) => {
      res.json({
        service: 'CarPing API',
        status: 'ok',
        frontend: 'https://carping.learncraft.in',
      });
    });

    app.use((_req: Request, res: Response) => {
      res.status(404).json({
        error: 'Route not found on CarPing API server.',
      });
    });
  }

  // Global JSON error handler (handles malformed JSON bodies and unexpected errors safely)
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const status =
      typeof (err as { status?: number })?.status === 'number'
        ? (err as { status: number }).status
        : 500;
    const message =
      err instanceof SyntaxError && status === 400
        ? 'Invalid JSON request payload.'
        : isProd && status >= 500
          ? 'Internal server error.'
          : err instanceof Error
            ? err.message
            : 'Internal server error.';

    if (status >= 500) {
      console.error(`[CarPing API Error] ${req.method} ${req.originalUrl}:`, err);
    }
    res.status(status).json({ error: message });
  });

  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `CarPing server listening on http://0.0.0.0:${PORT} (mode: ${isProd ? 'production' : 'development'})`
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start CarPing server:', err);
  process.exit(1);
});
