import crypto from 'node:crypto';
import express, { type Request, type Response, type NextFunction } from 'express';
import {
  BOOTSTRAPPED_ADMIN_EMAIL,
  firebaseConfig,
  getAdminAuth,
  getAdminDb,
  verifyFirebaseIdToken,
  type VerifiedUser,
} from '../configuration/firebaseConfig.ts';
import {
  DEFAULT_ISSUE_CATEGORIES,
  DEFAULT_PRODUCTS,
} from '../configuration/catalogDefaults.ts';
import {
  SERVER_TIMESTAMP_SENTINEL,
  commitWrites,
  deleteDocByPath,
  getDocByPath,
  listCollectionByPath,
  type CommitWrite,
} from '../repositories/firestoreBridge.ts';
import {
  checkRateLimit,
  generateActivationPin,
  generateId,
  generateSecureToken,
  hashActivationPin,
  normalizePin,
  sanitizeText,
  sha256Hex,
  verifyActivationPinHash,
} from '../services/securityService.ts';
import {
  EmailNotificationProvider,
  MaskedCallingProvider,
  SMSNotificationProvider,
  WhatsAppNotificationProvider,
  getProviderStatuses,
} from '../providers/notificationProviders.ts';

interface AuthedRequest extends Request {
  user?: VerifiedUser;
  idToken?: string;
}

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

function timingSafeEqualHex(expectedHex: string, actualHex: string): boolean {
  const expectedBuf = Buffer.from(expectedHex.trim().toLowerCase(), 'utf8');
  const actualBuf = Buffer.from(actualHex.trim().toLowerCase(), 'utf8');
  if (expectedBuf.length === 0 || expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing Authorization Bearer token' });
    return;
  }
  const token = authHeader.slice(7).trim();
  try {
    const user = await verifyFirebaseIdToken(token);
    req.user = user;
    req.idToken = token;
    next();
  } catch (err) {
    res.status(401).json({
      error: err instanceof Error ? err.message : 'Invalid authentication token',
    });
  }
}

async function isUserAdmin(user: VerifiedUser, idToken?: string): Promise<boolean> {
  if (
    user.emailVerified &&
    user.email.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase()
  ) {
    return true;
  }
  try {
    const adminDoc = await getDocByPath(`admins/${user.uid}`, idToken);
    return Boolean(adminDoc);
  } catch {
    return false;
  }
}

async function isUserSuperAdmin(user: VerifiedUser, idToken?: string): Promise<boolean> {
  if (
    user.emailVerified &&
    user.email.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase()
  ) {
    return true;
  }
  try {
    const adminDoc = await getDocByPath(`admins/${user.uid}`, idToken);
    return Boolean(
      adminDoc && (adminDoc.role === 'super_admin' || adminDoc.role === 'superadmin')
    );
  } catch {
    return false;
  }
}

async function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!req.user) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  const ok = await isUserAdmin(req.user, req.idToken);
  if (!ok) {
    res.status(403).json({ error: 'Admin privileges required' });
    return;
  }
  next();
}

async function requireSuperAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!req.user) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  const ok = await isUserSuperAdmin(req.user, req.idToken);
  if (!ok) {
    res.status(403).json({ error: 'Super Admin privileges required' });
    return;
  }
  next();
}

export function createApiRouter() {
  const router = express.Router();

  // Health & Firebase Status Report
  router.get('/health', async (_req: Request, res: Response) => {
    const isProd = process.env.NODE_ENV === 'production';
    res.json({
      status: 'ok',
      service: 'CarPing API',
      mode: isProd ? 'production' : 'development',
      firebase: {
        projectId: firebaseConfig.projectId,
        databaseId: firebaseConfig.firestoreDatabaseId,
        region: 'asia-south1',
        adminSdkConfigured: Boolean(getAdminDb()),
        adminAuthConfigured: Boolean(getAdminAuth()),
      },
      providers: getProviderStatuses(),
      timestamp: new Date().toISOString(),
    });
  });

  // Public Catalog & Settings
  router.get('/catalog', async (_req: Request, res: Response) => {
    try {
      const settings = await getDocByPath('applicationSettings/public_catalog');
      const storedProducts = Array.isArray(settings?.products) && settings.products.length > 0
        ? settings.products
        : DEFAULT_PRODUCTS;
      const storedCategories =
        Array.isArray(settings?.issueCategories) && settings.issueCategories.length > 0
          ? settings.issueCategories
          : DEFAULT_ISSUE_CATEGORIES;
      res.json({
        currency: 'INR',
        products: storedProducts,
        issueCategories: storedCategories,
        providers: getProviderStatuses(),
      });
    } catch {
      res.json({
        currency: 'INR',
        products: DEFAULT_PRODUCTS,
        issueCategories: DEFAULT_ISSUE_CATEGORIES,
        providers: getProviderStatuses(),
      });
    }
  });

  // Bootstrap / Check current user role & admin status
  router.post('/auth/sync-session', requireAuth, async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const idToken = req.idToken!;

    try {
      const isBootstrapped =
        user.emailVerified &&
        user.email.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();

      if (isBootstrapped) {
        const [existingAdmin, existingUser] = await Promise.all([
          getDocByPath(`admins/${user.uid}`, idToken),
          getDocByPath(`users/${user.uid}`, idToken),
        ]);
        const writes: CommitWrite[] = [];
        if (!existingAdmin || existingAdmin.role !== 'super_admin') {
          writes.push({
            docPath: `admins/${user.uid}`,
            data: {
              userId: user.uid,
              email: user.email,
              role: 'super_admin',
              ...(!existingAdmin ? { createdAt: SERVER_TIMESTAMP_SENTINEL } : {}),
            },
            ...(existingAdmin ? { mergeFields: ['email', 'role'] } : {}),
          });
        }
        if (existingUser && existingUser.role !== 'superadmin') {
          writes.push({
            docPath: `users/${user.uid}`,
            data: {
              role: 'superadmin',
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
            mergeFields: ['role', 'updatedAt'],
          });
        }
        if (writes.length > 0) {
          await commitWrites(writes, idToken);
        }
      }

      const [isAdmin, isSuperAdmin, userDoc] = await Promise.all([
        isUserAdmin(user, idToken),
        isUserSuperAdmin(user, idToken),
        getDocByPath(`users/${user.uid}`, idToken),
      ]);

      res.json({
        uid: user.uid,
        email: user.email,
        emailVerified: user.emailVerified,
        isAdmin,
        isSuperAdmin,
        role: isSuperAdmin ? 'superadmin' : String(userDoc?.role || 'user'),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to sync session',
      });
    }
  });

  // Anonymous Visitor QR Scan Lookup (Zero PII!)
  router.get('/scan/:publicToken', async (req: Request, res: Response) => {
    const publicToken = sanitizeText(req.params.publicToken, 128);
    if (!publicToken || publicToken.length < 8) {
      res.status(400).json({ error: 'Invalid QR token format' });
      return;
    }

    const tokenHash = sha256Hex(publicToken);
    try {
      const publicTag = await getDocByPath(`publicTagIndex/${tokenHash}`);
      if (!publicTag) {
        res.status(404).json({
          found: false,
          status: 'not_found',
          message: 'This CarPing QR tag was not recognized.',
        });
        return;
      }

      if (publicTag.status !== 'active') {
        res.json({
          found: true,
          active: false,
          status: publicTag.status,
          tagId: publicTag.tagId,
          message:
            publicTag.status === 'pending_activation'
              ? 'This CarPing sticker has not been activated by its owner yet.'
              : 'This CarPing QR tag is currently paused, lost, or revoked.',
        });
        return;
      }

      const callingStatus = MaskedCallingProvider.getStatus();
      res.json({
        found: true,
        active: true,
        status: 'active',
        tagId: publicTag.tagId,
        vehicle: {
          vehicleType: publicTag.vehicleType || 'car',
          brand: publicTag.brand || 'Vehicle',
          model: publicTag.model || '',
          colour: publicTag.colour || '',
          publicDescription: publicTag.publicDescription || '',
        },
        capabilities: {
          allowAnonymousMessages: publicTag.allowAnonymousMessages !== false,
          allowMaskedCalls:
            publicTag.allowMaskedCalls === true && callingStatus.configured,
          maskedCallingConfigured: callingStatus.configured,
          allowEmergency: publicTag.allowEmergency !== false,
        },
        issueCategories: DEFAULT_ISSUE_CATEGORIES,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to lookup QR tag',
      });
    }
  });

  // Anonymous Visitor Alert Submission + Conversation Initialization
  router.post('/scan/:publicToken/alert', async (req: Request, res: Response) => {
    const clientIp = req.ip || 'unknown';
    const publicToken = sanitizeText(req.params.publicToken, 128);
    const rate = checkRateLimit(`scan_alert:${clientIp}:${publicToken}`, 8, 10 * 60 * 1000);
    if (!rate.allowed) {
      res.status(429).json({
        error: `Too many alerts submitted. Please wait ${rate.retryAfterSec} seconds.`,
      });
      return;
    }

    const tokenHash = sha256Hex(publicToken);
    try {
      const publicTag = await getDocByPath(`publicTagIndex/${tokenHash}`);
      if (!publicTag || publicTag.status !== 'active') {
        res.status(400).json({
          error: 'This QR tag is inactive or revoked and cannot receive alerts.',
        });
        return;
      }

      const tagId = String(publicTag.tagId);
      const routing = await getDocByPath(`tagRouting/${tagId}`);
      if (!routing || routing.status !== 'active' || !routing.ownerId) {
        res.status(400).json({ error: 'Vehicle routing is inactive for this tag.' });
        return;
      }

      const issueCategory = sanitizeText(req.body?.issueCategory, 80);
      if (!issueCategory) {
        res.status(400).json({ error: 'Please select an issue category.' });
        return;
      }

      const message = sanitizeText(req.body?.message, 500);
      const gateNumber = sanitizeText(req.body?.gateNumber, 40);
      const parkingSlot = sanitizeText(req.body?.parkingSlot, 40);
      const locationDescription = sanitizeText(req.body?.locationDescription, 200);
      const rawUrgency = sanitizeText(req.body?.urgency, 20);
      const urgency = ['low', 'medium', 'high', 'emergency'].includes(rawUrgency)
        ? rawUrgency
        : issueCategory.toLowerCase().includes('emergency')
          ? 'emergency'
          : 'medium';

      const alertId = generateId('alt');
      const conversationId = generateId('conv');
      const messageId = generateId('msg');
      const visitorSecureToken = generateSecureToken(24);
      const visitorTokenHash = sha256Hex(visitorSecureToken);
      const vehicleLabel = [
        publicTag.colour,
        publicTag.brand,
        publicTag.model,
      ]
        .filter(Boolean)
        .join(' ')
        .trim() || 'Registered Vehicle';

      const initialText =
        message ||
        `Visitor reported: ${issueCategory}${gateNumber ? ` (Gate: ${gateNumber})` : ''}${parkingSlot ? ` (Slot: ${parkingSlot})` : ''}.`;

      const writes: CommitWrite[] = [
        {
          docPath: `alerts/${alertId}`,
          data: {
            alertId,
            tagId,
            vehicleId: String(routing.vehicleId || publicTag.vehicleId || tagId),
            ownerId: String(routing.ownerId),
            ...(routing.organizationId
              ? { organizationId: String(routing.organizationId) }
              : {}),
            vehicleLabel,
            issueCategory,
            message: initialText,
            ...(gateNumber ? { gateNumber } : {}),
            ...(parkingSlot ? { parkingSlot } : {}),
            ...(locationDescription ? { locationDescription } : {}),
            urgency,
            visitorReference: `VIS-${alertId.slice(-6).toUpperCase()}`,
            conversationId,
            status: 'new',
            createdAt: SERVER_TIMESTAMP_SENTINEL,
            updatedAt: SERVER_TIMESTAMP_SENTINEL,
          },
        },
        {
          docPath: `conversations/${conversationId}`,
          data: {
            conversationId,
            alertId,
            tagId,
            vehicleId: String(routing.vehicleId || publicTag.vehicleId || tagId),
            ownerId: String(routing.ownerId),
            visitorTokenHash,
            vehicleLabel,
            issueCategory,
            status: 'waiting_for_owner',
            createdAt: SERVER_TIMESTAMP_SENTINEL,
            updatedAt: SERVER_TIMESTAMP_SENTINEL,
          },
        },
        {
          docPath: `conversations/${conversationId}/messages/${messageId}`,
          data: {
            messageId,
            conversationId,
            senderType: 'visitor',
            message: initialText,
            deliveryStatus: 'sent',
            createdAt: SERVER_TIMESTAMP_SENTINEL,
          },
        },
        {
          docPath: `publicConversations/${visitorTokenHash}`,
          data: {
            visitorTokenHash,
            conversationId,
            alertId,
            vehicleLabel,
            issueCategory,
            status: 'waiting_for_owner',
            createdAt: SERVER_TIMESTAMP_SENTINEL,
            updatedAt: SERVER_TIMESTAMP_SENTINEL,
          },
        },
        {
          docPath: `publicConversations/${visitorTokenHash}/messages/${messageId}`,
          data: {
            messageId,
            conversationId,
            senderType: 'visitor',
            message: initialText,
            deliveryStatus: 'sent',
            createdAt: SERVER_TIMESTAMP_SENTINEL,
          },
        },
      ];

      await commitWrites(writes);

      // Resolve owner email securely server-side when Admin SDK is available (never exposed to visitor)
      let ownerRecipientEmail: string | undefined;
      let emailAlertsEnabled = true;
      if (getAdminDb()) {
        try {
          const ownerPrivate = await getDocByPath(`privateProfiles/${String(routing.ownerId)}`);
          const prefs = (ownerPrivate?.preferences as Record<string, unknown>) || {};
          if (prefs.emailAlerts === false) {
            emailAlertsEnabled = false;
          } else if (typeof ownerPrivate?.email === 'string' && ownerPrivate.email.includes('@')) {
            ownerRecipientEmail = ownerPrivate.email;
          }
        } catch {
          // Leave undefined; notification status reports honestly
        }
      }

      // Dispatch modular notifications honestly
      const notifPayload = {
        alertId,
        vehicleLabel,
        issueCategory,
        message: initialText,
        urgency,
        timestamp: new Date().toISOString(),
        dashboardLink: '/dashboard/alerts',
        ...(ownerRecipientEmail ? { recipientEmail: ownerRecipientEmail } : {}),
      };
      const [emailResult, whatsappResult, smsResult] = await Promise.all([
        emailAlertsEnabled
          ? EmailNotificationProvider.send(notifPayload)
          : Promise.resolve({
              channel: 'email' as const,
              configured: EmailNotificationProvider.isConfigured(),
              mode: 'live' as const,
              status: 'unavailable' as const,
              detail: 'Owner disabled email alerts in notification preferences.',
            }),
        WhatsAppNotificationProvider.send(notifPayload),
        SMSNotificationProvider.send(notifPayload),
      ]);

      res.status(201).json({
        success: true,
        referenceId: `CP-${alertId.slice(-6).toUpperCase()}`,
        alertId,
        conversationId,
        conversationToken: visitorSecureToken,
        conversationUrl: `/conversation/${visitorSecureToken}`,
        issueCategory,
        urgency,
        submittedAt: new Date().toISOString(),
        notificationStatus: {
          inApp: { status: 'delivered', detail: 'Alert saved to owner dashboard' },
          email: emailResult,
          whatsapp: whatsappResult,
          sms: smsResult,
        },
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to submit alert',
      });
    }
  });

  // Anonymous Two-Way Conversation Fetch
  router.get('/conversation/:secureToken', async (req: Request, res: Response) => {
    const secureToken = sanitizeText(req.params.secureToken, 128);
    if (!secureToken || secureToken.length < 16) {
      res.status(400).json({ error: 'Invalid conversation token' });
      return;
    }
    const visitorTokenHash = sha256Hex(secureToken);
    try {
      const conv = await getDocByPath(`publicConversations/${visitorTokenHash}`);
      if (!conv) {
        res.status(404).json({ error: 'Conversation not found or expired.' });
        return;
      }
      const messages = await listCollectionByPath(
        `publicConversations/${visitorTokenHash}/messages`
      );
      messages.sort((a, b) =>
        String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
      );
      res.json({
        conversation: conv,
        messages,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to fetch conversation',
      });
    }
  });

  // Anonymous Visitor Sends Follow-up Message
  router.post('/conversation/:secureToken/messages', async (req: Request, res: Response) => {
    const clientIp = req.ip || 'unknown';
    const secureToken = sanitizeText(req.params.secureToken, 128);
    const rate = checkRateLimit(`conv_msg:${clientIp}:${secureToken}`, 20, 5 * 60 * 1000);
    if (!rate.allowed) {
      res.status(429).json({
        error: `Message rate limit exceeded. Wait ${rate.retryAfterSec}s.`,
      });
      return;
    }

    const text = sanitizeText(req.body?.message, 1000);
    if (!text) {
      res.status(400).json({ error: 'Message cannot be empty.' });
      return;
    }

    const visitorTokenHash = sha256Hex(secureToken);
    try {
      const conv = await getDocByPath(`publicConversations/${visitorTokenHash}`);
      if (!conv) {
        res.status(404).json({ error: 'Conversation not found.' });
        return;
      }
      if (['resolved', 'closed', 'expired', 'suspended'].includes(String(conv.status))) {
        res.status(400).json({
          error: `This conversation is ${conv.status} and cannot accept new messages.`,
        });
        return;
      }

      const messageId = generateId('msg');
      const convId = String(conv.conversationId || '');
      const writes: CommitWrite[] = [
        {
          docPath: `publicConversations/${visitorTokenHash}/messages/${messageId}`,
          data: {
            messageId,
            conversationId: convId,
            senderType: 'visitor',
            message: text,
            deliveryStatus: 'sent',
            createdAt: SERVER_TIMESTAMP_SENTINEL,
          },
        },
        {
          docPath: `publicConversations/${visitorTokenHash}`,
          data: {
            ...conv,
            status: 'waiting_for_owner',
            updatedAt: SERVER_TIMESTAMP_SENTINEL,
          },
          mergeFields: ['status', 'updatedAt'],
        },
      ];
      if (convId) {
        const ownerConv = await getDocByPath(`conversations/${convId}`);
        if (ownerConv) {
          writes.push(
            {
              docPath: `conversations/${convId}/messages/${messageId}`,
              data: {
                messageId,
                conversationId: convId,
                senderType: 'visitor',
                message: text,
                deliveryStatus: 'sent',
                createdAt: SERVER_TIMESTAMP_SENTINEL,
              },
            },
            {
              docPath: `conversations/${convId}`,
              data: {
                ...ownerConv,
                status: 'waiting_for_owner',
                updatedAt: SERVER_TIMESTAMP_SENTINEL,
              },
              mergeFields: ['status', 'updatedAt'],
            }
          );
        }
      }
      await commitWrites(writes);

      res.status(201).json({
        success: true,
        messageId,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to send message',
      });
    }
  });

  // Masked Calling Request (never fakes success when unconfigured)
  router.post('/call-request', async (req: Request, res: Response) => {
    const publicToken = sanitizeText(req.body?.publicToken, 128);
    const visitorPhone = sanitizeText(req.body?.visitorPhone, 20);
    const consent = req.body?.consent === true;

    if (!publicToken || !visitorPhone || !consent) {
      res.status(400).json({
        error: 'Valid QR token, visitor phone number, and explicit call consent are required.',
      });
      return;
    }

    const tokenHash = sha256Hex(publicToken);
    const publicTag = await getDocByPath(`publicTagIndex/${tokenHash}`);
    if (!publicTag || publicTag.status !== 'active') {
      res.status(404).json({ error: 'Active CarPing QR tag not found.' });
      return;
    }
    if (!publicTag.allowMaskedCalls) {
      res.status(403).json({
        error: 'The vehicle owner has disabled masked calling for this vehicle. Please use anonymous messaging instead.',
      });
      return;
    }

    const result = await MaskedCallingProvider.initiateCall({
      alertId: sanitizeText(req.body?.alertId, 128) || 'direct',
      visitorPhone,
      ownerPhone: 'masked',
    });
    if (!result.ok) {
      res.status(503).json({
        error: result.message,
        status: result.status,
      });
      return;
    }
    res.json(result);
  });

  // Generate Digital QR Tag for Authenticated Owner's Vehicle
  router.post('/tags/generate-digital', requireAuth, async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const idToken = req.idToken!;
    if (!user.emailVerified) {
      res.status(403).json({
        error: 'Please verify your email address before generating a QR tag.',
      });
      return;
    }

    const vehicleId = sanitizeText(req.body?.vehicleId, 128);
    if (!vehicleId) {
      res.status(400).json({ error: 'vehicleId is required.' });
      return;
    }

    try {
      const vehicle = await getDocByPath(`vehicles/${vehicleId}`, idToken);
      if (!vehicle) {
        res.status(404).json({ error: 'Vehicle not found.' });
        return;
      }
      if (vehicle.ownerId !== user.uid && !(await isUserAdmin(user, idToken))) {
        res.status(403).json({ error: 'You do not own this vehicle.' });
        return;
      }

      const tagId = generateId('tag');
      const publicToken = generateSecureToken(24);
      const publicTokenHash = sha256Hex(publicToken);
      const auditId = generateId('aud');
      const pubSettings = (vehicle.publicDisplaySettings as Record<string, unknown>) || {};

      await commitWrites(
        [
          {
            docPath: `qrTags/${tagId}`,
            data: {
              tagId,
              publicToken,
              publicTokenHash,
              ownerId: user.uid,
              vehicleId,
              ...(vehicle.organizationId
                ? { organizationId: String(vehicle.organizationId) }
                : {}),
              tagType: 'digital',
              status: 'active',
              scanCount: 0,
              activatedAt: SERVER_TIMESTAMP_SENTINEL,
              createdAt: SERVER_TIMESTAMP_SENTINEL,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          },
          {
            docPath: `publicTagIndex/${publicTokenHash}`,
            data: {
              publicTokenHash,
              tagId,
              vehicleId,
              ...(vehicle.organizationId
                ? { organizationId: String(vehicle.organizationId) }
                : {}),
              vehicleType: String(vehicle.vehicleType || 'car'),
              brand: String(vehicle.brand || ''),
              model: String(vehicle.model || ''),
              colour: String(vehicle.colour || ''),
              publicDescription: String(vehicle.description || ''),
              status: 'active',
              allowAnonymousMessages: pubSettings.allowAnonymousMessages !== false,
              allowMaskedCalls: pubSettings.allowMaskedCalls === true,
              allowEmergency: pubSettings.allowEmergency !== false,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          },
          {
            docPath: `tagRouting/${tagId}`,
            data: {
              tagId,
              ownerId: user.uid,
              vehicleId,
              ...(vehicle.organizationId
                ? { organizationId: String(vehicle.organizationId) }
                : {}),
              status: 'active',
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          },
          {
            docPath: `auditLogs/${auditId}`,
            data: {
              auditId,
              actorId: user.uid,
              action: 'DIGITAL_QR_GENERATED',
              entityType: 'qrTag',
              entityId: tagId,
              details: { vehicleId },
              timestamp: SERVER_TIMESTAMP_SENTINEL,
            },
          },
        ],
        idToken
      );

      res.status(201).json({
        success: true,
        tagId,
        publicToken,
        scanUrl: `/scan/${publicToken}`,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to generate digital QR tag',
      });
    }
  });

  // Physical Sticker Activation via Separate 12-Character Single-Use PIN
  router.post('/tags/activate', requireAuth, async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const idToken = req.idToken!;
    if (!user.emailVerified) {
      res.status(403).json({
        error: 'Email verification is required before activating a physical sticker.',
      });
      return;
    }

    const tagOrTokenInput = sanitizeText(req.body?.tagInput, 160);
    const pinInput = sanitizeText(req.body?.activationPin, 40);
    const vehicleId = sanitizeText(req.body?.vehicleId, 128);

    if (!tagOrTokenInput || !pinInput || !vehicleId) {
      res.status(400).json({
        error: 'Tag ID (or scanned QR URL), Activation PIN, and Target Vehicle are required.',
      });
      return;
    }

    const rate = checkRateLimit(`pin_activate:${user.uid}`, 10, 15 * 60 * 1000);
    if (!rate.allowed) {
      res.status(429).json({
        error: `Too many activation attempts. Try again in ${rate.retryAfterSec} seconds.`,
      });
      return;
    }

    try {
      // Allow pasting full scan URL, publicToken, or tagId
      let tagId = tagOrTokenInput;
      if (tagOrTokenInput.includes('/scan/')) {
        const extractedToken = tagOrTokenInput.split('/scan/')[1].split(/[?#]/)[0];
        const pub = await getDocByPath(`publicTagIndex/${sha256Hex(extractedToken)}`, idToken);
        if (pub?.tagId) tagId = String(pub.tagId);
      } else if (!tagOrTokenInput.startsWith('tag_')) {
        const pub = await getDocByPath(`publicTagIndex/${sha256Hex(tagOrTokenInput)}`, idToken);
        if (pub?.tagId) tagId = String(pub.tagId);
      }

      const [tag, cred, vehicle] = await Promise.all([
        getDocByPath(`qrTags/${tagId}`, idToken),
        getDocByPath(`tagActivationCredentials/${tagId}`, idToken),
        getDocByPath(`vehicles/${vehicleId}`, idToken),
      ]);

      if (!tag || !cred) {
        res.status(404).json({
          error: 'Physical sticker record or activation credential not found.',
        });
        return;
      }
      if (!vehicle || (vehicle.ownerId !== user.uid && !(await isUserAdmin(user, idToken)))) {
        res.status(403).json({ error: 'Selected vehicle does not belong to your account.' });
        return;
      }
      if (tag.status !== 'pending_activation') {
        res.status(400).json({
          error:
            tag.status === 'active'
              ? 'This sticker has already been activated and cannot be claimed again.'
              : `This sticker cannot be activated (current status: ${tag.status}).`,
        });
        return;
      }
      if (cred.status !== 'pending') {
        res.status(400).json({
          error: `Activation PIN is ${cred.status} and cannot be reused.`,
        });
        return;
      }

      const attempts = Number(cred.failedAttempts || 0);
      if (attempts >= 5) {
        res.status(423).json({
          error:
            'This sticker has been locked due to repeated invalid PIN attempts. Please request a replacement activation credential.',
        });
        return;
      }

      const normalized = normalizePin(pinInput);
      if (normalized.length < 8) {
        res.status(400).json({ error: 'Please enter the full 12-character activation PIN.' });
        return;
      }

      const pinMatches = verifyActivationPinHash(
        normalized,
        String(cred.pinSalt),
        String(cred.activationPinHash)
      );

      if (!pinMatches) {
        const nextAttempts = attempts + 1;
        await commitWrites(
          [
            {
              docPath: `tagActivationCredentials/${tagId}`,
              data: {
                ...cred,
                failedAttempts: nextAttempts,
                updatedAt: SERVER_TIMESTAMP_SENTINEL,
              },
              mergeFields: ['failedAttempts', 'updatedAt'],
            },
          ],
          idToken
        );
        res.status(400).json({
          error: `Incorrect activation PIN. ${Math.max(0, 5 - nextAttempts)} attempt(s) remaining before lockout.`,
        });
        return;
      }

      // Valid PIN -> consume PIN atomically and bind tag to authenticated user & vehicle
      const pubSettings = (vehicle.publicDisplaySettings as Record<string, unknown>) || {};
      const auditId = generateId('aud');
      await commitWrites(
        [
          {
            docPath: `tagActivationCredentials/${tagId}`,
            data: {
              ...cred,
              status: 'used',
              usedBy: user.uid,
              usedAt: new Date().toISOString(),
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
            mergeFields: ['status', 'usedBy', 'usedAt', 'updatedAt'],
          },
          {
            docPath: `qrTags/${tagId}`,
            data: {
              ...tag,
              status: 'active',
              ownerId: user.uid,
              vehicleId,
              activatedAt: SERVER_TIMESTAMP_SENTINEL,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
            mergeFields: ['status', 'ownerId', 'vehicleId', 'activatedAt', 'updatedAt'],
          },
          {
            docPath: `publicTagIndex/${String(tag.publicTokenHash)}`,
            data: {
              publicTokenHash: String(tag.publicTokenHash),
              tagId,
              vehicleId,
              ...(vehicle.organizationId
                ? { organizationId: String(vehicle.organizationId) }
                : {}),
              vehicleType: String(vehicle.vehicleType || 'car'),
              brand: String(vehicle.brand || ''),
              model: String(vehicle.model || ''),
              colour: String(vehicle.colour || ''),
              publicDescription: String(vehicle.description || ''),
              status: 'active',
              allowAnonymousMessages: pubSettings.allowAnonymousMessages !== false,
              allowMaskedCalls: pubSettings.allowMaskedCalls === true,
              allowEmergency: pubSettings.allowEmergency !== false,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          },
          {
            docPath: `tagRouting/${tagId}`,
            data: {
              tagId,
              ownerId: user.uid,
              vehicleId,
              ...(vehicle.organizationId
                ? { organizationId: String(vehicle.organizationId) }
                : {}),
              status: 'active',
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          },
          {
            docPath: `auditLogs/${auditId}`,
            data: {
              auditId,
              actorId: user.uid,
              action: 'PHYSICAL_TAG_ACTIVATED',
              entityType: 'qrTag',
              entityId: tagId,
              details: { vehicleId },
              timestamp: SERVER_TIMESTAMP_SENTINEL,
            },
          },
        ],
        idToken
      );

      res.json({
        success: true,
        tagId,
        vehicleId,
        message:
          'Your CarPing sticker is now active. Anyone scanning this sticker can contact you without seeing your mobile number.',
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Activation failed',
      });
    }
  });

  // Update QR Tag Lifecycle Status (Pause / Resume / Report Lost / Revoke)
  router.post('/tags/status', requireAuth, async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const idToken = req.idToken!;
    const tagId = sanitizeText(req.body?.tagId, 128);
    const nextStatus = sanitizeText(req.body?.status, 40);
    const allowedStatuses = ['active', 'temporarily_disabled', 'lost', 'revoked'];
    if (!tagId || !allowedStatuses.includes(nextStatus)) {
      res.status(400).json({ error: 'Valid tagId and lifecycle status required.' });
      return;
    }

    try {
      const tag = await getDocByPath(`qrTags/${tagId}`, idToken);
      if (!tag) {
        res.status(404).json({ error: 'QR tag not found.' });
        return;
      }
      const isAdmin = await isUserAdmin(user, idToken);
      if (tag.ownerId !== user.uid && !isAdmin) {
        res.status(403).json({ error: 'Forbidden' });
        return;
      }
      if (tag.status === 'revoked' && !isAdmin) {
        res.status(400).json({ error: 'Revoked tags cannot be reactivated.' });
        return;
      }

      const publicTokenHash = String(tag.publicTokenHash);
      const existingPub = await getDocByPath(`publicTagIndex/${publicTokenHash}`, idToken);
      const auditId = generateId('aud');

      const writes: CommitWrite[] = [
        {
          docPath: `qrTags/${tagId}`,
          data: {
            ...tag,
            status: nextStatus,
            updatedAt: SERVER_TIMESTAMP_SENTINEL,
          },
          mergeFields: ['status', 'updatedAt'],
        },
        {
          docPath: `tagRouting/${tagId}`,
          data: {
            tagId,
            ownerId: String(tag.ownerId || user.uid),
            ...(tag.vehicleId ? { vehicleId: String(tag.vehicleId) } : {}),
            status: nextStatus,
            updatedAt: SERVER_TIMESTAMP_SENTINEL,
          },
        },
        {
          docPath: `auditLogs/${auditId}`,
          data: {
            auditId,
            actorId: user.uid,
            action: `TAG_STATUS_${nextStatus.toUpperCase()}`,
            entityType: 'qrTag',
            entityId: tagId,
            timestamp: SERVER_TIMESTAMP_SENTINEL,
          },
        },
      ];

      if (existingPub) {
        writes.push({
          docPath: `publicTagIndex/${publicTokenHash}`,
          data: {
            ...existingPub,
            status: nextStatus,
            updatedAt: SERVER_TIMESTAMP_SENTINEL,
          },
          mergeFields: ['status', 'updatedAt'],
        });
      }

      await commitWrites(writes, idToken);
      res.json({ success: true, tagId, status: nextStatus });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to update tag status',
      });
    }
  });

  // Super Admin Bulk Physical Sticker + Activation Card Generation
  router.post(
    '/admin/tags/bulk-generate',
    requireAuth,
    requireSuperAdmin,
    async (req: AuthedRequest, res: Response) => {
      const user = req.user!;
      const idToken = req.idToken!;
      const count = Math.min(Math.max(Number(req.body?.count || 1), 1), 50);
      const tagType = ['physical_car', 'physical_bike', 'society', 'fleet'].includes(
        String(req.body?.tagType)
      )
        ? String(req.body?.tagType)
        : 'physical_car';
      const organizationId = sanitizeText(req.body?.organizationId, 128);
      const orderId = sanitizeText(req.body?.orderId, 128);

      try {
        const writes: CommitWrite[] = [];
        const generatedCards: Array<{
          tagId: string;
          publicToken: string;
          activationPinFormatted: string;
          tagType: string;
        }> = [];

        for (let i = 0; i < count; i++) {
          const tagId = generateId('tag');
          const invId = generateId('inv');
          const publicToken = generateSecureToken(24);
          const publicTokenHash = sha256Hex(publicToken);
          const { rawPin, formattedPin } = generateActivationPin();
          const pinSalt = generateSecureToken(12);
          const activationPinHash = hashActivationPin(rawPin, pinSalt);

          writes.push(
            {
              docPath: `qrTags/${tagId}`,
              data: {
                tagId,
                publicToken,
                publicTokenHash,
                ...(organizationId ? { organizationId } : {}),
                ...(orderId ? { orderId } : {}),
                tagType,
                status: 'pending_activation',
                scanCount: 0,
                createdAt: SERVER_TIMESTAMP_SENTINEL,
                updatedAt: SERVER_TIMESTAMP_SENTINEL,
              },
            },
            {
              docPath: `publicTagIndex/${publicTokenHash}`,
              data: {
                publicTokenHash,
                tagId,
                ...(organizationId ? { organizationId } : {}),
                status: 'pending_activation',
                allowAnonymousMessages: true,
                allowMaskedCalls: false,
                allowEmergency: true,
                updatedAt: SERVER_TIMESTAMP_SENTINEL,
              },
            },
            {
              docPath: `tagActivationCredentials/${tagId}`,
              data: {
                tagId,
                ...(orderId ? { orderId } : {}),
                pinSalt,
                activationPinHash,
                status: 'pending',
                failedAttempts: 0,
                createdAt: SERVER_TIMESTAMP_SENTINEL,
                updatedAt: SERVER_TIMESTAMP_SENTINEL,
              },
            },
            {
              docPath: `tagInventory/${invId}`,
              data: {
                inventoryId: invId,
                tagId,
                ...(organizationId ? { organizationId } : {}),
                ...(orderId ? { orderId } : {}),
                tagType,
                fulfilmentStatus: 'printed',
                assignmentStatus: 'unassigned',
                createdAt: SERVER_TIMESTAMP_SENTINEL,
                updatedAt: SERVER_TIMESTAMP_SENTINEL,
              },
            }
          );

          generatedCards.push({
            tagId,
            publicToken,
            activationPinFormatted: formattedPin,
            tagType,
          });
        }

        const auditId = generateId('aud');
        writes.push({
          docPath: `auditLogs/${auditId}`,
          data: {
            auditId,
            actorId: user.uid,
            action: 'ADMIN_BULK_PHYSICAL_TAGS_GENERATED',
            entityType: 'qrTagBatch',
            entityId: generatedCards[0].tagId,
            details: { count, tagType, organizationId: organizationId || null },
            timestamp: SERVER_TIMESTAMP_SENTINEL,
          },
        });

        await commitWrites(writes, idToken);

        res.status(201).json({
          success: true,
          count: generatedCards.length,
          note: 'Activation PINs are returned once for secure packaging printing and are NOT stored in plaintext.',
          cards: generatedCards,
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Bulk generation failed',
        });
      }
    }
  );

  // Super Admin User Management: List all users
  router.get(
    '/admin/users',
    requireAuth,
    requireSuperAdmin,
    async (req: AuthedRequest, res: Response) => {
      const idToken = req.idToken!;
      try {
        const [usersList, profilesList, adminsList] = await Promise.all([
          listCollectionByPath('users', idToken),
          listCollectionByPath('privateProfiles', idToken),
          listCollectionByPath('admins', idToken),
        ]);

        const profileMap = new Map<string, Record<string, unknown>>();
        for (const p of profilesList) {
          if (typeof p.userId === 'string') profileMap.set(p.userId, p);
        }
        const adminMap = new Map<string, Record<string, unknown>>();
        for (const a of adminsList) {
          if (typeof a.userId === 'string') adminMap.set(a.userId, a);
        }

        const combined = usersList.map((u) => {
          const uid = String(u.userId || '');
          const priv = profileMap.get(uid);
          const adm = adminMap.get(uid);
          const email = String(priv?.email || adm?.email || '');
          const rawAdminRole = String(adm?.role || '');
          let effectiveRole = String(u.role || 'user');
          if (
            rawAdminRole === 'super_admin' ||
            rawAdminRole === 'superadmin' ||
            email.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase()
          ) {
            effectiveRole = 'superadmin';
          } else if (rawAdminRole === 'admin') {
            effectiveRole = 'admin';
          } else if (effectiveRole === 'owner') {
            effectiveRole = 'user';
          }

          return {
            userId: uid,
            fullName: String(u.fullName || 'CarPing User'),
            email,
            phone: String(priv?.phone || ''),
            preferredLanguage: String(u.preferredLanguage || 'en'),
            role: effectiveRole,
            accountStatus: String(u.accountStatus || 'active'),
            createdAt: u.createdAt || null,
            updatedAt: u.updatedAt || null,
          };
        });

        res.json({ users: combined });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to fetch users',
        });
      }
    }
  );

  // Super Admin User Management: Add User (requires Firebase Admin SDK for password/Auth user)
  router.post(
    '/admin/users',
    requireAuth,
    requireSuperAdmin,
    async (req: AuthedRequest, res: Response) => {
      const actor = req.user!;
      const idToken = req.idToken!;
      const adminAuth = getAdminAuth();
      if (!adminAuth) {
        res.status(503).json({
          error:
            'Firebase Admin SDK (FIREBASE_SERVICE_ACCOUNT_KEY) is required on the server to create new login accounts with passwords. Configure FIREBASE_SERVICE_ACCOUNT_KEY in Secrets and restart.',
        });
        return;
      }

      const fullName = sanitizeText(req.body?.fullName, 120);
      const email = sanitizeText(req.body?.email, 200).toLowerCase();
      const phone = sanitizeText(req.body?.phone, 30);
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const role = ['user', 'admin', 'superadmin'].includes(String(req.body?.role))
        ? String(req.body.role)
        : 'user';
      const preferredLanguage = ['en', 'hi', 'mr'].includes(
        String(req.body?.preferredLanguage)
      )
        ? String(req.body.preferredLanguage)
        : 'en';
      const accountStatus = req.body?.accountStatus === 'suspended' ? 'suspended' : 'active';

      if (!fullName || !email || !email.includes('@')) {
        res.status(400).json({ error: 'Valid full name and email address are required.' });
        return;
      }
      if (password.length < 6) {
        res.status(400).json({ error: 'Initial password must be at least 6 characters.' });
        return;
      }

      try {
        const createdAuthUser = await adminAuth.createUser({
          email,
          password,
          displayName: fullName,
          emailVerified: true,
          disabled: accountStatus === 'suspended',
        });
        const newUid = createdAuthUser.uid;
        const auditId = generateId('aud');

        const writes: CommitWrite[] = [
          {
            docPath: `users/${newUid}`,
            data: {
              userId: newUid,
              fullName,
              preferredLanguage,
              role,
              accountStatus,
              createdAt: SERVER_TIMESTAMP_SENTINEL,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          },
          {
            docPath: `privateProfiles/${newUid}`,
            data: {
              userId: newUid,
              email,
              phone,
              alternatePhone: '',
              whatsappNumber: phone,
              preferences: {
                inAppAlerts: true,
                emailAlerts: true,
                smsAlerts: false,
                whatsappAlerts: false,
              },
              privacySettings: {
                allowAnonymousMessages: true,
                allowMaskedCalls: false,
                enableEmergencyNotifications: true,
              },
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          },
          {
            docPath: `auditLogs/${auditId}`,
            data: {
              auditId,
              actorId: actor.uid,
              action: 'SUPERADMIN_USER_CREATED',
              entityType: 'user',
              entityId: newUid,
              details: { email, role, accountStatus },
              timestamp: SERVER_TIMESTAMP_SENTINEL,
            },
          },
        ];

        if (role === 'admin' || role === 'superadmin') {
          writes.push({
            docPath: `admins/${newUid}`,
            data: {
              userId: newUid,
              email,
              role: role === 'superadmin' ? 'super_admin' : 'admin',
              createdAt: SERVER_TIMESTAMP_SENTINEL,
            },
          });
        }

        await commitWrites(writes, idToken);

        res.status(201).json({
          success: true,
          user: {
            userId: newUid,
            fullName,
            email,
            phone,
            preferredLanguage,
            role,
            accountStatus,
          },
        });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Failed to create user account',
        });
      }
    }
  );

  // Super Admin User Management: Edit User / Role / Password
  router.patch(
    '/admin/users/:userId',
    requireAuth,
    requireSuperAdmin,
    async (req: AuthedRequest, res: Response) => {
      const actor = req.user!;
      const idToken = req.idToken!;
      const targetUserId = sanitizeText(req.params.userId, 128);
      if (!targetUserId) {
        res.status(400).json({ error: 'Valid userId is required.' });
        return;
      }

      const fullName =
        req.body?.fullName !== undefined ? sanitizeText(req.body.fullName, 120) : undefined;
      const email =
        req.body?.email !== undefined
          ? sanitizeText(req.body.email, 200).toLowerCase()
          : undefined;
      const phone =
        req.body?.phone !== undefined ? sanitizeText(req.body.phone, 30) : undefined;
      const role = ['user', 'admin', 'superadmin'].includes(String(req.body?.role))
        ? String(req.body.role)
        : undefined;
      const accountStatus =
        req.body?.accountStatus === 'suspended' || req.body?.accountStatus === 'active'
          ? String(req.body.accountStatus)
          : undefined;
      const preferredLanguage = ['en', 'hi', 'mr'].includes(
        String(req.body?.preferredLanguage)
      )
        ? String(req.body.preferredLanguage)
        : undefined;
      const newPassword =
        typeof req.body?.newPassword === 'string' && req.body.newPassword.length > 0
          ? req.body.newPassword
          : undefined;

      if (newPassword && newPassword.length < 6) {
        res.status(400).json({ error: 'New password must be at least 6 characters.' });
        return;
      }

      const adminAuth = getAdminAuth();
      if (newPassword && !adminAuth) {
        res.status(503).json({
          error:
            'Firebase Admin SDK (FIREBASE_SERVICE_ACCOUNT_KEY) is required to directly overwrite a user password. Add FIREBASE_SERVICE_ACCOUNT_KEY in Secrets or use "Send Password Reset Email".',
        });
        return;
      }

      try {
        const [existingUser, existingPriv, existingAdmin] = await Promise.all([
          getDocByPath(`users/${targetUserId}`, idToken),
          getDocByPath(`privateProfiles/${targetUserId}`, idToken),
          getDocByPath(`admins/${targetUserId}`, idToken),
        ]);

        if (!existingUser) {
          res.status(404).json({ error: 'User profile not found.' });
          return;
        }

        const effectiveEmail = email || String(existingPriv?.email || existingAdmin?.email || '');
        const effectiveName = fullName || String(existingUser.fullName || 'CarPing User');

        if (adminAuth) {
          const authUpdates: {
            email?: string;
            displayName?: string;
            password?: string;
            disabled?: boolean;
          } = {};
          if (email) authUpdates.email = email;
          if (fullName) authUpdates.displayName = fullName;
          if (newPassword) authUpdates.password = newPassword;
          if (accountStatus) authUpdates.disabled = accountStatus === 'suspended';
          if (Object.keys(authUpdates).length > 0) {
            await adminAuth.updateUser(targetUserId, authUpdates);
          }
        }

        const writes: CommitWrite[] = [];
        const userPatch: Record<string, unknown> = {
          updatedAt: SERVER_TIMESTAMP_SENTINEL,
        };
        const userMergeFields = ['updatedAt'];

        if (fullName) {
          userPatch.fullName = fullName;
          userMergeFields.push('fullName');
        }
        if (preferredLanguage) {
          userPatch.preferredLanguage = preferredLanguage;
          userMergeFields.push('preferredLanguage');
        }
        if (role) {
          userPatch.role = role;
          userMergeFields.push('role');
        }
        if (accountStatus) {
          userPatch.accountStatus = accountStatus;
          userMergeFields.push('accountStatus');
        }

        writes.push({
          docPath: `users/${targetUserId}`,
          data: userPatch,
          mergeFields: userMergeFields,
        });

        if (existingPriv) {
          const privPatch: Record<string, unknown> = {
            updatedAt: SERVER_TIMESTAMP_SENTINEL,
          };
          const privMergeFields = ['updatedAt'];
          if (email) {
            privPatch.email = email;
            privMergeFields.push('email');
          }
          if (phone !== undefined) {
            privPatch.phone = phone;
            privMergeFields.push('phone');
          }
          writes.push({
            docPath: `privateProfiles/${targetUserId}`,
            data: privPatch,
            mergeFields: privMergeFields,
          });
        } else if (effectiveEmail) {
          writes.push({
            docPath: `privateProfiles/${targetUserId}`,
            data: {
              userId: targetUserId,
              email: effectiveEmail,
              phone: phone || '',
              alternatePhone: '',
              whatsappNumber: phone || '',
              preferences: {
                inAppAlerts: true,
                emailAlerts: true,
                smsAlerts: false,
                whatsappAlerts: false,
              },
              privacySettings: {
                allowAnonymousMessages: true,
                allowMaskedCalls: false,
                enableEmergencyNotifications: true,
              },
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          });
        }

        if (role === 'admin' || role === 'superadmin') {
          const adminRoleValue = role === 'superadmin' ? 'super_admin' : 'admin';
          if (existingAdmin) {
            writes.push({
              docPath: `admins/${targetUserId}`,
              data: {
                userId: targetUserId,
                email: effectiveEmail || String(existingAdmin.email || ''),
                role: adminRoleValue,
              },
              mergeFields: ['email', 'role'],
            });
          } else {
            writes.push({
              docPath: `admins/${targetUserId}`,
              data: {
                userId: targetUserId,
                email: effectiveEmail || `${targetUserId}@carping.local`,
                role: adminRoleValue,
                createdAt: SERVER_TIMESTAMP_SENTINEL,
              },
            });
          }
        }

        const auditId = generateId('aud');
        writes.push({
          docPath: `auditLogs/${auditId}`,
          data: {
            auditId,
            actorId: actor.uid,
            action: newPassword ? 'SUPERADMIN_USER_PASSWORD_AND_PROFILE_UPDATED' : 'SUPERADMIN_USER_UPDATED',
            entityType: 'user',
            entityId: targetUserId,
            details: {
              role: role || String(existingUser.role),
              accountStatus: accountStatus || String(existingUser.accountStatus),
              passwordChanged: Boolean(newPassword),
            },
            timestamp: SERVER_TIMESTAMP_SENTINEL,
          },
        });

        await commitWrites(writes, idToken);

        if (role === 'user' && existingAdmin) {
          await deleteDocByPath(`admins/${targetUserId}`, idToken);
        }

        res.json({
          success: true,
          userId: targetUserId,
          fullName: effectiveName,
          email: effectiveEmail,
          role: role || String(existingUser.role),
          passwordChanged: Boolean(newPassword),
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to update user',
        });
      }
    }
  );

  // Super Admin User Management: Delete User
  router.delete(
    '/admin/users/:userId',
    requireAuth,
    requireSuperAdmin,
    async (req: AuthedRequest, res: Response) => {
      const actor = req.user!;
      const idToken = req.idToken!;
      const targetUserId = sanitizeText(req.params.userId, 128);

      if (!targetUserId) {
        res.status(400).json({ error: 'Valid userId is required.' });
        return;
      }
      if (targetUserId === actor.uid) {
        res.status(400).json({ error: 'You cannot delete your own active Super Admin account.' });
        return;
      }

      try {
        const adminAuth = getAdminAuth();
        if (adminAuth) {
          try {
            await adminAuth.deleteUser(targetUserId);
          } catch (authErr: unknown) {
            const msg = authErr instanceof Error ? authErr.message : String(authErr);
            if (!msg.includes('user-not-found') && !msg.includes('no user record')) {
              throw authErr;
            }
          }
        }

        await Promise.all([
          deleteDocByPath(`users/${targetUserId}`, idToken),
          deleteDocByPath(`privateProfiles/${targetUserId}`, idToken),
          deleteDocByPath(`admins/${targetUserId}`, idToken),
        ]);

        const auditId = generateId('aud');
        await commitWrites(
          [
            {
              docPath: `auditLogs/${auditId}`,
              data: {
                auditId,
                actorId: actor.uid,
                action: 'SUPERADMIN_USER_DELETED',
                entityType: 'user',
                entityId: targetUserId,
                details: { authDeleted: Boolean(adminAuth) },
                timestamp: SERVER_TIMESTAMP_SENTINEL,
              },
            },
          ],
          idToken
        );

        res.json({
          success: true,
          userId: targetUserId,
          authAccountDeleted: Boolean(adminAuth),
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to delete user',
        });
      }
    }
  );

  async function fulfillPaidOrder(params: {
    order: Record<string, unknown>;
    orderId: string;
    provider: 'razorpay' | 'dev_test';
    providerOrderId: string;
    providerPaymentId: string;
    mode: 'production' | 'test';
    idToken?: string;
    allowPhysicalProvisioning: boolean;
  }) {
    const {
      order,
      orderId,
      provider,
      providerOrderId,
      providerPaymentId,
      mode,
      idToken,
      allowPhysicalProvisioning,
    } = params;

    if (order.paymentStatus === 'paid') {
      return {
        alreadyPaid: true,
        paymentId: `rp_${providerPaymentId.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
        provisionedTags: [],
      };
    }

    const sanitizedProviderPayId = providerPaymentId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const paymentId =
      provider === 'razorpay' && sanitizedProviderPayId
        ? `rp_${sanitizedProviderPayId}`.slice(0, 120)
        : generateId('pay');

    const existingPayment = await getDocByPath(`payments/${paymentId}`, idToken);
    if (existingPayment && existingPayment.status === 'captured') {
      return {
        alreadyPaid: true,
        paymentId,
        provisionedTags: [],
      };
    }

    const items = (order.items as Array<Record<string, unknown>>) || [];
    const firstItem = items[0] || {};
    const tagType = String(firstItem.tagType || 'digital');
    const totalTags = Math.min(
      Number(firstItem.tagCount || 1) * Number(firstItem.quantity || 1),
      10
    );
    const ownerUserId = String(order.userId);

    const writes: CommitWrite[] = [
      {
        docPath: `orders/${orderId}`,
        data: {
          ...order,
          paymentStatus: 'paid',
          fulfilmentStatus: tagType === 'digital' ? 'delivered' : 'processing',
          updatedAt: SERVER_TIMESTAMP_SENTINEL,
        },
        mergeFields: ['paymentStatus', 'fulfilmentStatus', 'updatedAt'],
      },
      {
        docPath: `payments/${paymentId}`,
        data: {
          paymentId,
          orderId,
          userId: ownerUserId,
          provider,
          providerOrderId: providerOrderId || orderId,
          providerPaymentId: providerPaymentId || `test_${paymentId}`,
          amount: Number(order.totalAmount || 0),
          currency: 'INR',
          status: 'captured',
          mode,
          verifiedAt: SERVER_TIMESTAMP_SENTINEL,
          createdAt: SERVER_TIMESTAMP_SENTINEL,
        },
      },
    ];

    const provisionedTags: Array<{
      tagId: string;
      tagType: string;
      publicToken: string;
      activationPinFormatted?: string;
    }> = [];

    for (let i = 0; i < totalTags; i++) {
      const tagId = generateId('tag');
      const publicToken = generateSecureToken(24);
      const publicTokenHash = sha256Hex(publicToken);

      if (tagType === 'digital') {
        writes.push(
          {
            docPath: `qrTags/${tagId}`,
            data: {
              tagId,
              publicToken,
              publicTokenHash,
              ownerId: ownerUserId,
              orderId,
              tagType: 'digital',
              status: 'reserved',
              scanCount: 0,
              createdAt: SERVER_TIMESTAMP_SENTINEL,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          },
          {
            docPath: `publicTagIndex/${publicTokenHash}`,
            data: {
              publicTokenHash,
              tagId,
              status: 'pending_activation',
              allowAnonymousMessages: true,
              allowMaskedCalls: false,
              allowEmergency: true,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          }
        );
        provisionedTags.push({ tagId, tagType: 'digital', publicToken });
      } else if (allowPhysicalProvisioning) {
        const { rawPin, formattedPin } = generateActivationPin();
        const pinSalt = generateSecureToken(12);
        const activationPinHash = hashActivationPin(rawPin, pinSalt);
        const invId = generateId('inv');

        writes.push(
          {
            docPath: `qrTags/${tagId}`,
            data: {
              tagId,
              publicToken,
              publicTokenHash,
              orderId,
              tagType,
              status: 'pending_activation',
              scanCount: 0,
              createdAt: SERVER_TIMESTAMP_SENTINEL,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          },
          {
            docPath: `publicTagIndex/${publicTokenHash}`,
            data: {
              publicTokenHash,
              tagId,
              status: 'pending_activation',
              allowAnonymousMessages: true,
              allowMaskedCalls: false,
              allowEmergency: true,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          },
          {
            docPath: `tagActivationCredentials/${tagId}`,
            data: {
              tagId,
              orderId,
              pinSalt,
              activationPinHash,
              status: 'pending',
              failedAttempts: 0,
              createdAt: SERVER_TIMESTAMP_SENTINEL,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          },
          {
            docPath: `tagInventory/${invId}`,
            data: {
              inventoryId: invId,
              tagId,
              orderId,
              tagType,
              fulfilmentStatus: 'packaged',
              assignmentStatus: 'assigned',
              createdAt: SERVER_TIMESTAMP_SENTINEL,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          }
        );
        provisionedTags.push({
          tagId,
          tagType,
          publicToken,
          activationPinFormatted: formattedPin,
        });
      }
    }

    await commitWrites(writes, idToken);
    return {
      alreadyPaid: false,
      paymentId,
      provisionedTags,
    };
  }

  // Create Checkout Order (INR)
  router.post('/orders/checkout', requireAuth, async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const idToken = req.idToken!;
    if (!user.emailVerified) {
      res.status(403).json({ error: 'Please verify your email before placing an order.' });
      return;
    }

    const productId = sanitizeText(req.body?.productId, 80);
    const quantity = Math.min(Math.max(Number(req.body?.quantity || 1), 1), 20);
    const product = DEFAULT_PRODUCTS.find((p) => p.id === productId);
    if (!product) {
      res.status(400).json({ error: 'Invalid product selected.' });
      return;
    }

    const shippingDetails = req.body?.shippingDetails || {};
    if (
      product.requiresShipping &&
      (!sanitizeText(shippingDetails.fullName, 100) ||
        !sanitizeText(shippingDetails.addressLine, 200) ||
        !sanitizeText(shippingDetails.pincode, 10))
    ) {
      res.status(400).json({
        error: 'Full name, street address, and PIN code are required for physical stickers.',
      });
      return;
    }

    const subtotal = product.priceInr * quantity;
    const shippingFee = product.requiresShipping ? product.shippingFeeInr : 0;
    const totalAmount = subtotal + shippingFee;
    const orderId = generateId('ord');
    const invoiceNumber = `CP-${new Date().getFullYear()}-${orderId.slice(-6).toUpperCase()}`;

    try {
      let razorpayOrderId: string | null = null;
      const razorpayKeyId = process.env.RAZORPAY_KEY_ID || '';
      const razorpaySecret = process.env.RAZORPAY_KEY_SECRET || '';
      const razorpayConfigured = Boolean(razorpayKeyId && razorpaySecret);

      if (razorpayConfigured) {
        const auth = Buffer.from(`${razorpayKeyId}:${razorpaySecret}`).toString('base64');
        const rpRes = await fetch('https://api.razorpay.com/v1/orders', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Basic ${auth}`,
          },
          body: JSON.stringify({
            amount: Math.round(totalAmount * 100),
            currency: 'INR',
            receipt: orderId,
            notes: {
              carpingOrderId: orderId,
              userId: user.uid,
              productId: product.id,
            },
          }),
        });
        const rpJson = (await rpRes.json()) as {
          id?: string;
          error?: { description?: string; reason?: string };
        };
        if (!rpRes.ok || !rpJson.id) {
          res.status(502).json({
            error:
              rpJson.error?.description ||
              'Failed to initialize Razorpay payment order. Please check Razorpay credentials.',
          });
          return;
        }
        razorpayOrderId = rpJson.id;
      }

      await commitWrites(
        [
          {
            docPath: `orders/${orderId}`,
            data: {
              orderId,
              userId: user.uid,
              items: [
                {
                  productId: product.id,
                  name: product.name,
                  tagType: product.tagType,
                  tagCount: product.tagCount,
                  quantity,
                  unitPriceInr: product.priceInr,
                },
              ],
              subtotal,
              shippingFee,
              discountAmount: 0,
              totalAmount,
              currency: 'INR',
              paymentStatus: 'pending',
              fulfilmentStatus: 'pending',
              shippingDetails: {
                fullName: sanitizeText(shippingDetails.fullName, 100),
                phone: sanitizeText(shippingDetails.phone, 20),
                addressLine: sanitizeText(shippingDetails.addressLine, 200),
                city: sanitizeText(shippingDetails.city, 80),
                state: sanitizeText(shippingDetails.state, 80),
                pincode: sanitizeText(shippingDetails.pincode, 12),
              },
              invoiceNumber,
              createdAt: SERVER_TIMESTAMP_SENTINEL,
              updatedAt: SERVER_TIMESTAMP_SENTINEL,
            },
          },
        ],
        idToken
      );

      res.status(201).json({
        success: true,
        orderId,
        invoiceNumber,
        totalAmount,
        currency: 'INR',
        razorpayConfigured,
        razorpayKeyId: razorpayConfigured ? razorpayKeyId : null,
        razorpayOrderId,
        devTestCheckoutAvailable: process.env.NODE_ENV !== 'production',
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Order creation failed',
      });
    }
  });

  // Server-Side Payment Verification & Tag/PIN Fulfilment
  router.post('/payments/verify', requireAuth, async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const idToken = req.idToken!;
    const orderId = sanitizeText(req.body?.orderId, 128);
    const mode = req.body?.mode === 'razorpay' ? 'razorpay' : 'dev_test';

    if (!orderId) {
      res.status(400).json({ error: 'orderId is required' });
      return;
    }

    try {
      const order = await getDocByPath(`orders/${orderId}`, idToken);
      if (!order || order.userId !== user.uid) {
        res.status(404).json({ error: 'Order not found.' });
        return;
      }
      if (order.paymentStatus === 'paid') {
        res.json({ success: true, alreadyPaid: true, orderId, provisionedTags: [] });
        return;
      }

      let providerOrderId = orderId;
      let providerPaymentId = '';

      if (mode === 'razorpay') {
        const razorpayOrderId = sanitizeText(req.body?.razorpay_order_id, 128);
        const razorpayPaymentId = sanitizeText(req.body?.razorpay_payment_id, 128);
        const razorpaySignature = sanitizeText(req.body?.razorpay_signature, 256);
        const keyId = process.env.RAZORPAY_KEY_ID || '';
        const secret = process.env.RAZORPAY_KEY_SECRET || '';
        if (!keyId || !secret || !razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
          res.status(400).json({ error: 'Incomplete Razorpay signature payload.' });
          return;
        }
        const expectedSig = crypto
          .createHmac('sha256', secret)
          .update(`${razorpayOrderId}|${razorpayPaymentId}`)
          .digest('hex');
        if (!timingSafeEqualHex(expectedSig, razorpaySignature)) {
          res.status(400).json({ error: 'Razorpay payment signature verification failed.' });
          return;
        }

        // Cross-check the Razorpay order receipt & amount against our Firestore order to prevent order substitution
        const auth = Buffer.from(`${keyId}:${secret}`).toString('base64');
        const rpOrderRes = await fetch(
          `https://api.razorpay.com/v1/orders/${encodeURIComponent(razorpayOrderId)}`,
          { headers: { Authorization: `Basic ${auth}` } }
        );
        if (!rpOrderRes.ok) {
          res.status(502).json({ error: 'Unable to verify Razorpay order record.' });
          return;
        }
        const rpOrder = (await rpOrderRes.json()) as {
          id?: string;
          receipt?: string;
          amount?: number;
          notes?: { carpingOrderId?: string };
        };
        const linkedOrderId = rpOrder.receipt || rpOrder.notes?.carpingOrderId;
        const expectedPaise = Math.round(Number(order.totalAmount || 0) * 100);
        if (linkedOrderId !== orderId || Number(rpOrder.amount || 0) !== expectedPaise) {
          res.status(400).json({ error: 'Razorpay order amount or receipt mismatch.' });
          return;
        }

        providerOrderId = razorpayOrderId;
        providerPaymentId = razorpayPaymentId;
      } else if (process.env.NODE_ENV === 'production') {
        res.status(403).json({ error: 'Test checkout is disabled in production mode.' });
        return;
      }

      const userIsAdmin = await isUserAdmin(user, idToken);
      const fulfilment = await fulfillPaidOrder({
        order,
        orderId,
        provider: mode === 'razorpay' ? 'razorpay' : 'dev_test',
        providerOrderId,
        providerPaymentId,
        mode: mode === 'razorpay' ? 'production' : 'test',
        idToken,
        allowPhysicalProvisioning: Boolean(getAdminDb() || userIsAdmin),
      });

      res.json({
        success: true,
        alreadyPaid: fulfilment.alreadyPaid,
        orderId,
        paymentId: fulfilment.paymentId,
        provisionedTags: fulfilment.provisionedTags,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Payment verification failed',
      });
    }
  });

  // Razorpay Webhook Handler with Raw-Body HMAC Verification & Idempotent Reconciliation
  router.post('/webhooks/razorpay', async (req: RawBodyRequest, res: Response) => {
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET || '';
    const signature = String(req.headers['x-razorpay-signature'] || '');
    if (!secret) {
      res.status(503).json({ error: 'Razorpay webhook secret not configured.' });
      return;
    }
    const rawPayload = req.rawBody || Buffer.from(JSON.stringify(req.body || {}), 'utf8');
    const expected = crypto.createHmac('sha256', secret).update(rawPayload).digest('hex');
    if (!timingSafeEqualHex(expected, signature)) {
      res.status(400).json({ error: 'Invalid webhook signature.' });
      return;
    }

    if (!getAdminDb()) {
      res.status(503).json({
        error: 'Firebase Admin SDK service account not configured for webhook reconciliation.',
      });
      return;
    }

    try {
      const event = String(req.body?.event || '');
      const paymentEntity = req.body?.payload?.payment?.entity as
        | {
            id?: string;
            order_id?: string;
            amount?: number;
            notes?: { carpingOrderId?: string };
          }
        | undefined;
      const orderEntity = req.body?.payload?.order?.entity as
        | {
            id?: string;
            receipt?: string;
            amount?: number;
            amount_paid?: number;
            notes?: { carpingOrderId?: string };
          }
        | undefined;

      const carpingOrderId = sanitizeText(
        orderEntity?.receipt ||
          orderEntity?.notes?.carpingOrderId ||
          paymentEntity?.notes?.carpingOrderId,
        128
      );
      const providerPaymentId = sanitizeText(paymentEntity?.id, 128);
      const providerOrderId = sanitizeText(
        paymentEntity?.order_id || orderEntity?.id,
        128
      );

      if ((event === 'order.paid' || event === 'payment.captured') && carpingOrderId) {
        const order = await getDocByPath(`orders/${carpingOrderId}`);
        if (!order) {
          res.json({ received: true, ignored: true, reason: 'order_not_found' });
          return;
        }
        const paidPaise = Number(paymentEntity?.amount || orderEntity?.amount_paid || 0);
        const expectedPaise = Math.round(Number(order.totalAmount || 0) * 100);
        if (paidPaise < expectedPaise) {
          res.status(400).json({ error: 'Captured amount is less than order total.' });
          return;
        }

        const result = await fulfillPaidOrder({
          order,
          orderId: carpingOrderId,
          provider: 'razorpay',
          providerOrderId: providerOrderId || carpingOrderId,
          providerPaymentId: providerPaymentId || providerOrderId || carpingOrderId,
          mode: 'production',
          allowPhysicalProvisioning: true,
        });

        res.json({
          received: true,
          event,
          orderId: carpingOrderId,
          alreadyPaid: result.alreadyPaid,
          paymentId: result.paymentId,
        });
        return;
      }

      if (event === 'payment.failed' && carpingOrderId && providerPaymentId) {
        const order = await getDocByPath(`orders/${carpingOrderId}`);
        if (order) {
          const paymentId = `rp_fail_${providerPaymentId.replace(/[^a-zA-Z0-9_-]/g, '_')}`.slice(
            0,
            120
          );
          const existingFail = await getDocByPath(`payments/${paymentId}`);
          if (!existingFail) {
            await commitWrites([
              {
                docPath: `payments/${paymentId}`,
                data: {
                  paymentId,
                  orderId: carpingOrderId,
                  userId: String(order.userId),
                  provider: 'razorpay',
                  providerOrderId: providerOrderId || carpingOrderId,
                  providerPaymentId,
                  amount: Number(order.totalAmount || 0),
                  currency: 'INR',
                  status: 'failed',
                  mode: 'production',
                  createdAt: SERVER_TIMESTAMP_SENTINEL,
                },
              },
            ]);
          }
        }
      }

      res.json({ received: true, event });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Webhook processing failed',
      });
    }
  });

  // Support / Contact Form Submission
  router.post('/contact', async (req: Request, res: Response) => {
    const name = sanitizeText(req.body?.name, 120);
    const email = sanitizeText(req.body?.email, 200);
    const subject = sanitizeText(req.body?.subject, 160);
    const message = sanitizeText(req.body?.message, 2000);
    const userId = sanitizeText(req.body?.userId, 128);

    if (!email || !subject || !message) {
      res.status(400).json({ error: 'Email, subject, and message are required.' });
      return;
    }

    const ticketId = generateId('tkt');
    try {
      await commitWrites([
        {
          docPath: `supportTickets/${ticketId}`,
          data: {
            ticketId,
            ...(userId ? { userId } : {}),
            ...(name ? { name } : {}),
            email,
            subject,
            message,
            status: 'open',
            createdAt: SERVER_TIMESTAMP_SENTINEL,
            updatedAt: SERVER_TIMESTAMP_SENTINEL,
          },
        },
      ]);
      res.status(201).json({ success: true, ticketId });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to submit support ticket',
      });
    }
  });

  // Send Family / Organization Invitation Email
  router.post('/invitations/send-email', requireAuth, async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const idToken = req.idToken!;
    const rate = checkRateLimit(`invite_email:${user.uid}`, 15, 10 * 60 * 1000);
    if (!rate.allowed) {
      res.status(429).json({
        error: `Too many invitation emails sent. Wait ${rate.retryAfterSec} seconds.`,
      });
      return;
    }

    const recipientEmail = sanitizeText(req.body?.recipientEmail, 200).toLowerCase();
    const inviteType = req.body?.inviteType === 'organization' ? 'organization' : 'household';
    const entityName = sanitizeText(req.body?.entityName, 160) || 'CarPing Shared Vehicles';
    const roleLabel = sanitizeText(req.body?.roleLabel, 80) || 'Member';
    const membershipId = sanitizeText(req.body?.membershipId, 160);

    if (!recipientEmail || !recipientEmail.includes('@')) {
      res.status(400).json({ error: 'Valid recipient email address is required.' });
      return;
    }

    const acceptUrlPath =
      inviteType === 'organization' ? '/organization/dashboard' : '/dashboard/family';

    try {
      const result = await EmailNotificationProvider.sendInvitation({
        recipientEmail,
        inviterName: user.name || user.email || 'A CarPing Owner',
        inviterEmail: user.email,
        inviteType,
        entityName,
        roleLabel,
        acceptUrlPath,
      });

      if (result.status === 'failed') {
        res.status(502).json({
          success: false,
          emailResult: result,
          error: result.detail,
        });
        return;
      }

      if (membershipId) {
        const auditId = generateId('aud');
        await commitWrites(
          [
            {
              docPath: `auditLogs/${auditId}`,
              data: {
                auditId,
                actorId: user.uid,
                action: 'INVITATION_EMAIL_DISPATCHED',
                entityType: inviteType,
                entityId: membershipId,
                details: {
                  recipientEmail,
                  status: result.status,
                  mode: result.mode,
                },
                timestamp: SERVER_TIMESTAMP_SENTINEL,
              },
            },
          ],
          idToken
        ).catch(() => {});
      }

      res.json({
        success: result.status === 'delivered' || result.status === 'simulated',
        emailResult: result,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to send invitation email',
      });
    }
  });

  return router;
}
