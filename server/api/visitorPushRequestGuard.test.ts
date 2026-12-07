import assert from 'node:assert/strict';
import express, { type Request } from 'express';
import test, { afterEach } from 'node:test';
import { createVisitorPushRequestGuard } from './visitorPushRequestGuard.ts';

const servers: Array<ReturnType<express.Express['listen']>> = [];

async function startServer(options: { limited?: boolean } = {}) {
  const app = express();
  let rateChecks = 0;
  app.use(createVisitorPushRequestGuard({
    async enforceRateLimits(res) {
      rateChecks += 1;
      if (options.limited) {
        res.status(429).json({ error: 'limited' });
        return false;
      }
      return true;
    },
  }));
  app.use(express.json({
    limit: '1mb',
    verify: (req, _res, body) => {
      (req as Request & { rawBody?: Buffer }).rawBody = body;
    },
  }));
  app.post('/api/visitor-push/subscription', (req, res) => res.json({ body: req.body }));
  app.post('/api/visitor-push/restoration/exchange', (req, res) => res.json({ body: req.body }));
  app.post('/api/webhooks/razorpay', (req, res) => {
    const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
    res.json({ body: req.body, rawBody: rawBody?.toString('utf8') });
  });
  app.post('/api/unrelated', (req, res) => res.json({ body: req.body }));
  app.use((error: unknown, _req: Request, res: express.Response, _next: express.NextFunction) => {
    const status = typeof error === 'object' && error && 'status' in error
      ? Number((error as { status: unknown }).status)
      : 500;
    res.status(status).json({ error: status === 413 ? 'Request body too large.' : 'Invalid JSON.' });
  });
  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server failed to bind.');
  return { base: `http://127.0.0.1:${address.port}/api`, rateChecks: () => rateChecks };
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) =>
    new Promise<void>((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve()),
    ),
  ));
});

test('visitor push requests are rate-limited before their body is parsed', async () => {
  const { base, rateChecks } = await startServer({ limited: true });
  const response = await fetch(base + '/visitor-push/subscription', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ payload: 'x'.repeat(9000) }),
  });
  assert.equal(response.status, 429);
  assert.equal(rateChecks(), 1);
});

test('visitor push request bodies are rejected above 8 KiB before the shared parser', async () => {
  const { base, rateChecks } = await startServer();
  const response = await fetch(base + '/visitor-push/subscription', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ payload: 'x'.repeat(9000) }),
  });
  assert.equal(response.status, 413);
  assert.equal(rateChecks(), 1);
});

test('restoration exchange is rate-limited before parsing and enforces the same 8 KiB body bound', async () => {
  const limited = await startServer({ limited: true });
  const limitedResponse = await fetch(limited.base + '/visitor-push/restoration/exchange', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ eventReference: 'a'.repeat(43), payload: 'x'.repeat(9000) }),
  });
  assert.equal(limitedResponse.status, 429);
  assert.equal(limited.rateChecks(), 1);

  const bounded = await startServer();
  const boundedResponse = await fetch(bounded.base + '/visitor-push/restoration/exchange', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ eventReference: 'a'.repeat(43), payload: 'x'.repeat(9000) }),
  });
  assert.equal(boundedResponse.status, 413);
  assert.equal(bounded.rateChecks(), 1);
});

test('the shared webhook parser still preserves exact Razorpay raw JSON bytes', async () => {
  const { base, rateChecks } = await startServer();
  const body = '{"event":"payment.captured","payload":{"id":"evt_demo"}}';
  const response = await fetch(base + '/webhooks/razorpay', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    body: { event: 'payment.captured', payload: { id: 'evt_demo' } },
    rawBody: body,
  });
  assert.equal(rateChecks(), 0);
});

test('unrelated JSON APIs keep the shared 1 MiB parser behavior', async () => {
  const { base, rateChecks } = await startServer();
  const payload = 'x'.repeat(16 * 1024);
  const response = await fetch(base + '/unrelated', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ payload }),
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).body.payload.length, payload.length);
  assert.equal(rateChecks(), 0);
});
