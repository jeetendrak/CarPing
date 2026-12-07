import crypto from 'node:crypto';
import {
  decryptPushSubscription,
  isVisitorPushSubscriptionActive,
  type EncryptedPushSubscription,
  type NormalizedPushSubscription,
  type VisitorPushDeliveryConfiguration,
  VisitorPushServiceError,
} from './visitorPushService.ts';
import {
  VisitorRestorationError,
} from './visitorPushRestorationService.ts';
import { VisitorPushRestorationRepositoryError } from '../repositories/visitorPushRestorationRepository.ts';
import {
  type OutboxDeliveryStatus,
  type PrivatePushBindingCandidate,
  type PrivatePushOutboxJob,
  VisitorPushOutboxRepositoryError,
} from '../repositories/visitorPushOutboxRepository.ts';
import type { PushProviderOutcome } from './webPushTransport.ts';
import { sha256Hex } from './securityService.ts';

const IDLE_POLL_INTERVAL_MS = 30_000;
const BUSY_POLL_INTERVAL_MS = 5_000;
const LEASE_MS = 10 * 60_000;
const JOB_PROCESSING_BUDGET_MS = 8 * 60_000;
const MAX_DEVICE_ATTEMPTS = 5;
const MAX_WORKER_FAILURES = 5;
const BASE_RETRY_MS = 30_000;
const MAX_RETRY_MS = 6 * 60 * 60 * 1000;
const ELIGIBLE_CONVERSATION_STATUSES = new Set([
  'new', 'active', 'waiting_for_owner', 'waiting_for_visitor',
]);

export interface VisitorPushDeliveryRepositoryPort {
  listDue(now: Date, limit?: number): Promise<PrivatePushOutboxJob[]>;
  claim(jobId: string, workerId: string, now: Date, leaseMs: number): Promise<PrivatePushOutboxJob | null>;
  getMessage(conversationId: string, messageId: string): Promise<Record<string, unknown> | null>;
  getConversation(conversationId: string): Promise<Record<string, unknown> | null>;
  listConversationBindings(conversationId: string, cursorPath?: string): Promise<{
    bindings: PrivatePushBindingCandidate[]; hasMore: boolean; nextCursorPath?: string;
  }>;
  getSubscription(subscriptionHash: string): Promise<Record<string, unknown> | null>;
  getDelivery(jobId: string, deliveryId: string): Promise<Record<string, unknown> | null>;
  saveDelivery(input: {
    jobId: string; workerId: string; deliveryId: string; subscriptionHash: string;
    bindingHash: string; status: OutboxDeliveryStatus; attemptCount: number;
    now: Date; expiresAt: number; nextAttemptAt?: number; acceptedAt?: number; category?: string;
  }): Promise<void>;
  finishPage(input: {
    jobId: string; workerId: string; now: Date;
    status: 'pending' | 'complete' | 'failed' | 'expired'; nextAttemptAt?: number;
    cursorPath?: string; failureCategory?: string; resetAttempts?: boolean;
  }): Promise<void>;
}

export interface VisitorPushDeliveryRestorationPort {
  createOwnerReplyEvent(input: {
    subscriptionHash: string; bindingHash: string; conversationId: string;
    deliveryKey: string; keyVersion: number;
  }): Promise<{ eventReference: string }>;
}

export interface VisitorPushDeliveryTransportPort {
  send(
    subscription: NormalizedPushSubscription,
    payload: { version: 1; type: 'owner_reply'; eventId: string },
    vapidDetails: VisitorPushDeliveryConfiguration['vapidDetails'],
  ): Promise<PushProviderOutcome>;
}

export interface VisitorPushDeliverySubscriptionsPort {
  deactivateSubscription(input: {
    subscriptionHash: string; expectedGeneration: number; now: Date;
  }): Promise<void>;
}

export interface VisitorPushDeliveryDependencies {
  repository: VisitorPushDeliveryRepositoryPort;
  restoration: VisitorPushDeliveryRestorationPort;
  transport: VisitorPushDeliveryTransportPort;
  subscriptions: VisitorPushDeliverySubscriptionsPort;
  configuration: VisitorPushDeliveryConfiguration;
  now?: () => Date;
  random?: () => number;
  workerId?: string;
}

function retryDelay(attempt: number, random: () => number): number {
  const exponential = Math.min(MAX_RETRY_MS, BASE_RETRY_MS * 2 ** Math.max(0, attempt - 1));
  return Math.min(MAX_RETRY_MS, exponential + Math.floor(exponential * 0.25 * random()));
}

function deliveryId(jobId: string, subscriptionHash: string, bindingHash: string): string {
  return sha256Hex(`carping:visitor-push:delivery:v1\0${jobId}\0${subscriptionHash}\0${bindingHash}`);
}

function terminalDelivery(record: Record<string, unknown> | null): boolean {
  return Boolean(record && ['accepted', 'gone', 'permanent', 'skipped'].includes(String(record.status)));
}

function errorCategory(error: unknown): string {
  if (error instanceof VisitorPushServiceError) return 'subscription_unavailable';
  if (error instanceof VisitorPushOutboxRepositoryError) return 'storage_unavailable';
  if (error instanceof VisitorRestorationError || error instanceof VisitorPushRestorationRepositoryError) {
    return 'restoration_unavailable';
  }
  return 'worker_error';
}

function isStaleRestorationBinding(error: unknown): boolean {
  return (error instanceof VisitorRestorationError && error.code === 'EVENT_UNAVAILABLE') ||
    (error instanceof VisitorPushRestorationRepositoryError && error.code === 'EVENT_UNAVAILABLE');
}

export function createVisitorPushDeliveryWorker(dependencies: VisitorPushDeliveryDependencies) {
  const now = dependencies.now ?? (() => new Date());
  const random = dependencies.random ?? Math.random;
  const workerId = dependencies.workerId ?? crypto.randomUUID();
  let runActive = false;

  async function deliverBinding(job: PrivatePushOutboxJob, binding: PrivatePushBindingCandidate,
    startedAt: number): Promise<{ retryAt?: number }> {
    const at = now();
    const id = deliveryId(job.jobId, binding.subscriptionHash, binding.bindingHash);
    const previous = await dependencies.repository.getDelivery(job.jobId, id);
    if (terminalDelivery(previous)) return {};
    const subscriptionRecord = await dependencies.repository.getSubscription(binding.subscriptionHash);
    if (!subscriptionRecord || !isVisitorPushSubscriptionActive(subscriptionRecord, binding, at.getTime())) {
      await dependencies.repository.saveDelivery({
        jobId: job.jobId, workerId, deliveryId: id, subscriptionHash: binding.subscriptionHash,
        bindingHash: binding.bindingHash, status: 'skipped', attemptCount: Number(previous?.attemptCount || 0),
        now: at, expiresAt: job.expiresAt, category: 'inactive_subscription',
      });
      return {};
    }
    if (binding.conversationId !== job.conversationId) {
      await dependencies.repository.saveDelivery({
        jobId: job.jobId, workerId, deliveryId: id, subscriptionHash: binding.subscriptionHash,
        bindingHash: binding.bindingHash, status: 'skipped', attemptCount: Number(previous?.attemptCount || 0),
        now: at, expiresAt: job.expiresAt, category: 'conversation_ineligible',
      });
      return {};
    }
    if (now().getTime() - startedAt >= JOB_PROCESSING_BUDGET_MS) return { retryAt: at.getTime() };
    let subscription: NormalizedPushSubscription;
    const encrypted = subscriptionRecord.encryptedSubscription as EncryptedPushSubscription;
    try {
      subscription = decryptPushSubscription(encrypted, binding.subscriptionHash,
        dependencies.configuration.encryptionKeys);
    } catch {
      await dependencies.repository.saveDelivery({
        jobId: job.jobId, workerId, deliveryId: id, subscriptionHash: binding.subscriptionHash,
        bindingHash: binding.bindingHash, status: 'permanent', attemptCount: Number(previous?.attemptCount || 0),
        now: at, expiresAt: job.expiresAt, category: 'subscription_decryption_failed',
      });
      return {};
    }
    const keyVersion = encrypted.keyVersion;
    const eventKey = id;
    let event: { eventReference: string };
    try {
      event = await dependencies.restoration.createOwnerReplyEvent({
        subscriptionHash: binding.subscriptionHash,
        bindingHash: binding.bindingHash,
        conversationId: job.conversationId,
        deliveryKey: eventKey,
        keyVersion,
      });
    } catch (error) {
      if (isStaleRestorationBinding(error)) {
        await dependencies.repository.saveDelivery({
          jobId: job.jobId, workerId, deliveryId: id, subscriptionHash: binding.subscriptionHash,
          bindingHash: binding.bindingHash, status: 'skipped', attemptCount: Number(previous?.attemptCount || 0),
          now: at, expiresAt: job.expiresAt, category: 'binding_unavailable',
        });
        return {};
      }
      throw error;
    }
    // Reuse the same event reference/tag on retries; payload never contains chat content or identifiers.
    const outcome = await dependencies.transport.send(subscription, {
      version: 1, type: 'owner_reply', eventId: event.eventReference,
    }, dependencies.configuration.vapidDetails);
    const attempts = Number(previous?.attemptCount || 0) + 1;
    if (outcome.kind === 'accepted') {
      await dependencies.repository.saveDelivery({
        jobId: job.jobId, workerId, deliveryId: id, subscriptionHash: binding.subscriptionHash,
        bindingHash: binding.bindingHash, status: 'accepted', attemptCount: attempts,
        now: at, expiresAt: job.expiresAt, acceptedAt: at.getTime(), category: 'provider_accepted',
      });
      return {};
    }
    if (outcome.kind === 'gone') {
      await dependencies.subscriptions.deactivateSubscription({
        subscriptionHash: binding.subscriptionHash,
        expectedGeneration: binding.generation,
        now: at,
      });
      await dependencies.repository.saveDelivery({
        jobId: job.jobId, workerId, deliveryId: id, subscriptionHash: binding.subscriptionHash,
        bindingHash: binding.bindingHash, status: 'gone', attemptCount: attempts,
        now: at, expiresAt: job.expiresAt, category: 'subscription_gone',
      });
      return {};
    }
    if (outcome.kind === 'retry') {
      if (attempts >= MAX_DEVICE_ATTEMPTS) {
        await dependencies.repository.saveDelivery({
          jobId: job.jobId, workerId, deliveryId: id, subscriptionHash: binding.subscriptionHash,
          bindingHash: binding.bindingHash, status: 'permanent', attemptCount: attempts,
          now: at, expiresAt: job.expiresAt, category: 'retry_limit_reached',
        });
        return {};
      }
      const delay = outcome.retryAfterMs ?? retryDelay(attempts, random);
      const retryAt = Math.min(job.expiresAt, at.getTime() + Math.min(MAX_RETRY_MS, delay));
      await dependencies.repository.saveDelivery({
        jobId: job.jobId, workerId, deliveryId: id, subscriptionHash: binding.subscriptionHash,
        bindingHash: binding.bindingHash, status: 'pending', attemptCount: attempts,
        now: at, expiresAt: job.expiresAt, nextAttemptAt: retryAt,
        category: outcome.statusCode === 429 ? 'provider_rate_limited' : 'provider_transient_failure',
      });
      return { retryAt };
    }
    await dependencies.repository.saveDelivery({
      jobId: job.jobId, workerId, deliveryId: id, subscriptionHash: binding.subscriptionHash,
      bindingHash: binding.bindingHash, status: 'permanent', attemptCount: attempts,
      now: at, expiresAt: job.expiresAt, category: outcome.category,
    });
    return {};
  }

  async function process(job: PrivatePushOutboxJob): Promise<void> {
    const at = now();
    if (job.expiresAt <= at.getTime()) {
      await dependencies.repository.finishPage({ jobId: job.jobId, workerId, now: at, status: 'expired' });
      return;
    }
    const message = await dependencies.repository.getMessage(job.conversationId, job.messageId);
    if (!message || message.conversationId !== job.conversationId || message.messageId !== job.messageId ||
      message.senderType !== 'owner' || message.schemaVersion !== 1 || typeof message.text !== 'string' ||
      message.text.trim().length === 0 || message.text.length > 1000) {
      await dependencies.repository.finishPage({
        jobId: job.jobId, workerId, now: at, status: 'complete', failureCategory: 'message_ineligible',
      });
      return;
    }
    const conversation = await dependencies.repository.getConversation(job.conversationId);
    if (!conversation || conversation.conversationId !== job.conversationId ||
      !ELIGIBLE_CONVERSATION_STATUSES.has(String(conversation.status))) {
      await dependencies.repository.finishPage({
        jobId: job.jobId, workerId, now: at, status: 'complete', failureCategory: 'conversation_ineligible',
      });
      return;
    }
    const page = await dependencies.repository.listConversationBindings(job.conversationId, job.cursorPath);
    let retryAt: number | undefined;
    const startedAt = now().getTime();
    for (const binding of page.bindings) {
      const outcome = await deliverBinding(job, binding, startedAt);
      if (outcome.retryAt !== undefined) retryAt = retryAt === undefined
        ? outcome.retryAt : Math.min(retryAt, outcome.retryAt);
    }
    if (retryAt !== undefined) {
      await dependencies.repository.finishPage({
        jobId: job.jobId, workerId, now: now(), status: 'pending',
        nextAttemptAt: retryAt, cursorPath: job.cursorPath,
      });
      return;
    }
    if (page.hasMore && page.nextCursorPath) {
      await dependencies.repository.finishPage({
        jobId: job.jobId, workerId, now: now(), status: 'pending',
        nextAttemptAt: now().getTime(), cursorPath: page.nextCursorPath, resetAttempts: true,
      });
      return;
    }
    await dependencies.repository.finishPage({
      jobId: job.jobId, workerId, now: now(), status: 'complete', resetAttempts: true,
    });
  }

  async function runOnce(): Promise<boolean> {
    if (runActive) return false;
    runActive = true;
    try {
      const instant = now();
      const jobs = await dependencies.repository.listDue(instant, 1);
      const foundWork = jobs.length > 0;
      for (const candidate of jobs) {
        const job = await dependencies.repository.claim(candidate.jobId, workerId, now(), LEASE_MS);
        if (!job) continue;
        try {
          await process(job);
        } catch (error) {
          const instantNow = now();
          const exhausted = job.attemptCount >= MAX_WORKER_FAILURES || job.expiresAt <= instantNow.getTime();
          try {
            await dependencies.repository.finishPage({
              jobId: job.jobId,
              workerId,
              now: instantNow,
              status: exhausted ? (job.expiresAt <= instantNow.getTime() ? 'expired' : 'failed') : 'pending',
              ...(!exhausted ? { nextAttemptAt: instantNow.getTime() + retryDelay(job.attemptCount, random) } : {}),
              failureCategory: errorCategory(error),
            });
          } catch {
            // Lease recovery is the durable fallback if cleanup cannot be recorded.
          }
        }
      }
      return foundWork;
    } finally {
      runActive = false;
    }
  }

  return { runOnce };
}

export function startVisitorPushDeliveryWorker(
  worker: ReturnType<typeof createVisitorPushDeliveryWorker>,
  scheduler: {
    setTimeout(callback: () => void, milliseconds: number): ReturnType<typeof setTimeout>;
    clearTimeout(timer: ReturnType<typeof setTimeout>): void;
  } = { setTimeout, clearTimeout },
  onScanError: () => void = () => undefined,
): { stop(): Promise<void> } {
  let stopped = false;
  let activeRun: Promise<boolean> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = (delay: number) => {
    if (stopped) return;
    timer = scheduler.setTimeout(() => { void tick(); }, delay);
    timer.unref?.();
  };
  const tick = async () => {
    if (stopped || activeRun) return;
    activeRun = worker.runOnce();
    let foundWork = false;
    try {
      foundWork = await activeRun;
    } catch {
      try {
        onScanError();
      } catch {
        // A diagnostic callback must not interrupt durable lease recovery.
      }
    } finally {
      activeRun = null;
      schedule(foundWork ? BUSY_POLL_INTERVAL_MS : IDLE_POLL_INTERVAL_MS);
    }
  };
  void tick();
  return {
    async stop() {
      stopped = true;
      if (timer) scheduler.clearTimeout(timer);
      await activeRun;
    },
  };
}
