import { getAdminDb } from '../configuration/firebaseConfig.ts';
import { createVisitorPushOutboxRepository } from '../repositories/visitorPushOutboxRepository.ts';
import { createVisitorPushRepository } from '../repositories/visitorPushRepository.ts';
import { createVisitorPushRestorationRepository } from '../repositories/visitorPushRestorationRepository.ts';
import { messageRepository } from '../repositories/messageRepository.ts';
import { createVisitorPushRestorationService } from './visitorPushRestorationService.ts';
import {
  getVisitorPushDeliveryConfiguration,
} from './visitorPushService.ts';
import {
  createVisitorPushDeliveryWorker,
  startVisitorPushDeliveryWorker,
} from './visitorPushDeliveryWorker.ts';
import { loadWebPushGenerator, createWebPushTransport } from './webPushTransport.ts';

const NO_WORKER = { async stop() {} };

/** Start only inside a Render production process with complete, explicit push configuration. */
export async function startConfiguredVisitorPushWorker(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<{ stop(): Promise<void> }> {
  if (environment.NODE_ENV !== 'production' || environment.RENDER !== 'true' ||
    !['staging', 'production'].includes(environment.CARPING_ENV || '')) return NO_WORKER;
  const configuration = getVisitorPushDeliveryConfiguration(environment);
  if (!configuration) return NO_WORKER;
  const db = getAdminDb();
  if (!db) return NO_WORKER;

  try {
    const generator = await loadWebPushGenerator();
    const worker = createVisitorPushDeliveryWorker({
      repository: createVisitorPushOutboxRepository(db),
      restoration: createVisitorPushRestorationService(
        createVisitorPushRestorationRepository(db),
        messageRepository,
        environment,
      ),
      transport: createWebPushTransport({ generator }),
      subscriptions: createVisitorPushRepository(db),
      configuration,
    });
    return startVisitorPushDeliveryWorker(worker, undefined, () => {
      console.error('[CarPing] Visitor push worker scan failed; durable jobs remain queued.');
    });
  } catch {
    // Never include dependency/configuration errors in logs; jobs remain durable for recovery.
    console.error('[CarPing] Visitor push worker unavailable; durable jobs remain queued.');
    return NO_WORKER;
  }
}
