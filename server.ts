import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createApiRouter } from './server/api/routes.ts';
import { createMetaWebhookRouter } from './server/api/metaWebhookRoutes.ts';
import { validateActivationPinPepperConfiguration } from './server/services/securityService.ts';
import { closeRateLimitStore, initializeRateLimitStore } from './server/services/rateLimitStore.ts';
import { buildAllowedOrigins, createCorsMiddleware } from './server/services/corsOrigins.ts';
import { safeErrorSummary, safeRequestRoute } from './server/services/safeLogging.ts';
import { enforceRateLimits } from './server/api/rateLimitResponses.ts';
import { createVisitorPushRequestGuard } from './server/api/visitorPushRequestGuard.ts';
import { startConfiguredVisitorPushWorker } from './server/services/visitorPushWorkerRuntime.ts';

async function startServer() {
  const app = express();
  const isProd = process.env.NODE_ENV === 'production';
  const host = isProd ? '0.0.0.0' : '127.0.0.1';
  const PORT = Number(process.env.PORT) || 3000;
  const allowedOrigins = buildAllowedOrigins(process.env);

  validateActivationPinPepperConfiguration();
  await initializeRateLimitStore(process.env);
  const visitorPushWorker = await startConfiguredVisitorPushWorker(process.env);

  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (isProd && req.secure) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    }
    next();
  });

  // Strict CORS registered BEFORE API routes
  app.use(createCorsMiddleware(allowedOrigins));

  // Protect small visitor push JSON bodies before the shared webhook-aware parser.
  app.use(createVisitorPushRequestGuard({ enforceRateLimits }));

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
      console.error('[CarPing API Error]', {
        method: req.method,
        route: safeRequestRoute(req.originalUrl),
        ...safeErrorSummary(err),
      });
    }
    res.status(status).json({ error: message });
  });

  const server = app.listen(PORT, host, () => {
    console.log(
      `CarPing server listening on http://${host}:${PORT} (mode: ${isProd ? 'production' : 'development'})`
    );
  });

  const shutdown = () => {
    void visitorPushWorker.stop().catch(() => undefined);
    server.close(() => {
      void closeRateLimitStore().catch((err) => {
        console.error('[CarPing] Rate-limit store shutdown failed', safeErrorSummary(err));
      });
    });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

startServer().catch((err) => {
  console.error('[CarPing] Server startup failed', safeErrorSummary(err));
  process.exit(1);
});
