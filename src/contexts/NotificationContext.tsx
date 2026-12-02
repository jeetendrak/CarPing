import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { useAuth } from './AuthContext.tsx';
import { useFeatureFlags } from './FeatureFlagsContext.tsx';
import { db, handleFirestoreError, OperationType } from '../services/firebase.ts';
import { toEpochMillis } from '../services/tagFallback.ts';
import { apiFetch, isJsonResponse, parseJsonResponse } from '../services/apiClient.ts';
import {
  attachAudioUnlockListeners,
  getSoundVolumeStored,
  isAudioUnlocked,
  isSoundEnabledStored,
  playNotificationSound,
  setSoundEnabledStored,
  setSoundVolumeStored,
  unlockNotificationAudio,
  type NotificationSoundKind,
} from '../services/notificationSound.ts';
import type {
  AlertRecord,
  OrganizationMember,
} from '../types/index.ts';

interface NotificationConversation {
  conversationId: string;
  status: string;
  alertId?: string;
  vehicleLabel?: string;
  issueCategory?: string;
}

interface NotificationMessage {
  messageId: string;
  conversationId: string;
  senderType: 'visitor' | 'owner' | 'system';
  text?: string;
  message?: string;
  createdAt?: unknown;
}

export interface LiveNotificationItem {
  id: string;
  kind: NotificationSoundKind;
  title: string;
  subtitle?: string;
  body: string;
  urgency?: 'low' | 'medium' | 'high' | 'emergency';
  targetPath: string;
  alertId?: string;
  conversationId?: string;
  createdAtMs: number;
  read: boolean;
}

interface PushNotificationInput {
  id?: string;
  kind: NotificationSoundKind;
  title: string;
  subtitle?: string;
  body: string;
  urgency?: 'low' | 'medium' | 'high' | 'emergency';
  targetPath: string;
  alertId?: string;
  conversationId?: string;
  playSound?: boolean;
  showPopup?: boolean;
}

interface NotificationContextValue {
  notifications: LiveNotificationItem[];
  activePopups: LiveNotificationItem[];
  unreadCount: number;
  activeConversationId: string | null;
  setActiveConversationId: (conversationId: string | null) => void;
  soundEnabled: boolean;
  soundVolume: number;
  audioUnlocked: boolean;
  browserNotificationPermission: NotificationPermission | 'unsupported';
  setSoundEnabled: (enabled: boolean) => void;
  setSoundVolume: (vol: number) => void;
  unlockAudio: () => Promise<boolean>;
  testSound: (kind?: NotificationSoundKind) => Promise<boolean>;
  requestBrowserNotifications: () => Promise<void>;
  pushNotification: (input: PushNotificationInput) => void;
  dismissPopup: (id: string) => void;
  markAsRead: (id: string) => void;
  markConversationRead: (conversationId: string) => void;
  markAllAsRead: () => void;
}

const NotificationContext = createContext<NotificationContextValue | null>(null);

export function NotificationProvider({ children }: { children: React.ReactNode }) {
  const { firebaseUser, privateProfile } = useAuth();
  const { isEnabled } = useFeatureFlags();
  const soundAndPopupsEnabled = isEnabled('soundAndPopupNotifications');
  const [notifications, setNotifications] = useState<LiveNotificationItem[]>([]);
  const [activePopups, setActivePopups] = useState<LiveNotificationItem[]>([]);
  const [soundEnabled, setSoundEnabledState] = useState<boolean>(() => isSoundEnabledStored());
  const [soundVolume, setSoundVolumeState] = useState<number>(() => getSoundVolumeStored());
  const [audioUnlocked, setAudioUnlocked] = useState<boolean>(() => isAudioUnlocked());
  const [browserPerm, setBrowserPerm] = useState<NotificationPermission | 'unsupported'>(() =>
    typeof window !== 'undefined' && 'Notification' in window
      ? window.Notification.permission
      : 'unsupported'
  );

  const [orgIds, setOrgIds] = useState<string[]>([]);
  const [conversations, setConversations] = useState<NotificationConversation[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);

  const soundEnabledRef = useRef(soundEnabled);
  const soundVolumeRef = useRef(soundVolume);
  const soundAndPopupsFlagRef = useRef(soundAndPopupsEnabled);
  const activeConversationIdRef = useRef<string | null>(null);
  const inAppAlertsEnabledRef = useRef(true);
  const emergencyEnabledRef = useRef(true);

  useEffect(() => {
    soundAndPopupsFlagRef.current = soundAndPopupsEnabled;
    if (!soundAndPopupsEnabled) {
      setActivePopups([]);
    }
  }, [soundAndPopupsEnabled]);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  useEffect(() => {
    soundVolumeRef.current = soundVolume;
  }, [soundVolume]);

  useEffect(() => {
    activeConversationIdRef.current = activeConversationId;
  }, [activeConversationId]);

  useEffect(() => {
    inAppAlertsEnabledRef.current = privateProfile?.preferences?.inAppAlerts !== false;
    emergencyEnabledRef.current =
      privateProfile?.privacySettings?.enableEmergencyNotifications !== false;
  }, [privateProfile]);

  useEffect(() => {
    const detach = attachAudioUnlockListeners((ok) => setAudioUnlocked(ok));
    return () => detach();
  }, []);

  const knownAlertIdsRef = useRef<Set<string>>(new Set());
  const alertsInitializedRef = useRef<Set<string>>(new Set());
  const knownMessageIdsRef = useRef<Set<string>>(new Set());
  const convMsgsInitializedRef = useRef<Set<string>>(new Set());
  const popupTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const dismissPopup = useCallback((id: string) => {
    setActivePopups((prev) => prev.filter((p) => p.id !== id));
    const t = popupTimersRef.current.get(id);
    if (t) {
      clearTimeout(t);
      popupTimersRef.current.delete(id);
    }
  }, []);

  const maybeTriggerDesktopNotification = useCallback((item: LiveNotificationItem) => {
    if (
      typeof window === 'undefined' ||
      !('Notification' in window) ||
      window.Notification.permission !== 'granted'
    ) {
      return;
    }
    if (document.visibilityState === 'visible') return;
    try {
      const n = new window.Notification(item.title, {
        body: item.subtitle ? `${item.subtitle} — ${item.body}` : item.body,
        tag: item.id,
      });
      n.onclick = () => {
        window.focus();
        n.close();
      };
    } catch {
      // Ignore browser notification errors inside restricted iframes
    }
  }, []);

  const pushNotification = useCallback(
    (input: PushNotificationInput) => {
      const id =
        input.id ||
        `notif_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const item: LiveNotificationItem = {
        id,
        kind: input.kind,
        title: input.title,
        subtitle: input.subtitle,
        body: input.body,
        urgency: input.urgency,
        targetPath: input.targetPath,
        alertId: input.alertId,
        conversationId: input.conversationId,
        createdAtMs: Date.now(),
        read: false,
      };

      setNotifications((prev) => {
        if (prev.some((p) => p.id === id)) return prev;
        return [item, ...prev].slice(0, 40);
      });

      if (input.showPopup !== false && soundAndPopupsFlagRef.current) {
        setActivePopups((prev) => {
          const filtered = prev.filter((p) => p.id !== id);
          return [item, ...filtered].slice(0, 4);
        });

        const autoCloseMs = input.kind === 'emergency' ? 25000 : 12000;
        const existingTimer = popupTimersRef.current.get(id);
        if (existingTimer) clearTimeout(existingTimer);
        popupTimersRef.current.set(
          id,
          setTimeout(() => {
            dismissPopup(id);
          }, autoCloseMs)
        );
      }

      if (input.playSound !== false && soundEnabledRef.current && soundAndPopupsFlagRef.current) {
        void playNotificationSound(input.kind, soundVolumeRef.current).then((ok) => {
          if (ok) setAudioUnlocked(true);
        });
      }

      if (soundAndPopupsFlagRef.current) {
        maybeTriggerDesktopNotification(item);
      }
    },
    [dismissPopup, maybeTriggerDesktopNotification]
  );

  // Reset per-user state on sign-out / account switch
  useEffect(() => {
    knownAlertIdsRef.current.clear();
    alertsInitializedRef.current.clear();
    knownMessageIdsRef.current.clear();
    convMsgsInitializedRef.current.clear();
    setNotifications([]);
    setActivePopups([]);
    setOrgIds([]);
    setConversations([]);
  }, [firebaseUser?.uid]);

  // Cleanup active timers on unmount
  useEffect(() => {
    return () => {
      popupTimersRef.current.forEach((timer) => clearTimeout(timer));
      popupTimersRef.current.clear();
    };
  }, []);

  // Helper to process incoming alert snapshot cleanly
  const processAlertSnapshot = useCallback(
    (sourceKey: string, docs: AlertRecord[]) => {
      const isInitial = !alertsInitializedRef.current.has(sourceKey);
      if (isInitial) {
        alertsInitializedRef.current.add(sourceKey);
        const unreadInitial: LiveNotificationItem[] = [];
        for (const a of docs) {
          knownAlertIdsRef.current.add(a.alertId);
          if (a.status === 'new') {
            unreadInitial.push({
              id: `alert_${a.alertId}`,
              kind: a.urgency === 'emergency' ? 'emergency' : 'alert',
              title:
                a.urgency === 'emergency'
                  ? `Emergency Alert: ${a.issueCategory}`
                  : `New Vehicle Alert: ${a.issueCategory}`,
              subtitle: a.vehicleLabel || a.vehicleId,
              body: a.message || 'Someone scanned your CarPing QR tag.',
              urgency: a.urgency,
              targetPath: a.conversationId
                ? `/dashboard/messages?conversationId=${encodeURIComponent(a.conversationId)}`
                : '/dashboard/alerts',
              alertId: a.alertId,
              conversationId: a.conversationId,
              createdAtMs: toEpochMillis(a.createdAt) || Date.now(),
              read: false,
            });
          }
        }
        if (unreadInitial.length > 0) {
          unreadInitial.sort((x, y) => y.createdAtMs - x.createdAtMs);
          setNotifications((prev) => {
            const existingIds = new Set(prev.map((p) => p.id));
            const merged = [
              ...unreadInitial.filter((u) => !existingIds.has(u.id)),
              ...prev,
            ];
            return merged.slice(0, 40);
          });
        }
        return;
      }

      for (const a of docs) {
        if (knownAlertIdsRef.current.has(a.alertId)) continue;
        knownAlertIdsRef.current.add(a.alertId);

        const isEmergency = a.urgency === 'emergency';
        if (!inAppAlertsEnabledRef.current && !(isEmergency && emergencyEnabledRef.current)) {
          continue;
        }

        const locationParts = [a.gateNumber, a.parkingSlot, a.locationDescription]
          .filter(Boolean)
          .join(' · ');

        pushNotification({
          id: `alert_${a.alertId}`,
          kind: isEmergency ? 'emergency' : 'alert',
          title: isEmergency
            ? `EMERGENCY ALERT: ${a.issueCategory}`
            : `QR Alert: ${a.issueCategory}`,
          subtitle: [a.vehicleLabel || a.vehicleId, locationParts].filter(Boolean).join(' · '),
          body: a.message || 'A person near your vehicle sent an instant CarPing alert.',
          urgency: a.urgency,
          targetPath: a.conversationId
            ? `/dashboard/messages?conversationId=${encodeURIComponent(a.conversationId)}`
            : '/dashboard/alerts',
          alertId: a.alertId,
          conversationId: a.conversationId,
          playSound: true,
        });
      }
    },
    [pushNotification]
  );

  // 1. Subscribe to Owner Alerts & Organization Memberships
  useEffect(() => {
    if (!firebaseUser) return;
    const uid = firebaseUser.uid;

    const unsubOwnerAlerts = onSnapshot(
      query(collection(db, 'alerts'), where('ownerId', '==', uid)),
      (snap) => {
        processAlertSnapshot(
          `owner:${uid}`,
          snap.docs.map((d) => d.data() as AlertRecord)
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'alerts')
    );

    const unsubOrgMembers = onSnapshot(
      query(collection(db, 'organizationMembers'), where('userId', '==', uid)),
      (snap) => {
        const activeOrgs = snap.docs
          .map((d) => d.data() as OrganizationMember)
          .filter((m) => m.status === 'active' && m.organizationId)
          .map((m) => m.organizationId);
        setOrgIds(Array.from(new Set(activeOrgs)).slice(0, 5));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'organizationMembers')
    );

    return () => {
      unsubOwnerAlerts();
      unsubOrgMembers();
    };
  }, [firebaseUser, processAlertSnapshot]);

  // Keep capability hashes out of browser-loaded conversation documents.
  useEffect(() => {
    if (!firebaseUser) {
      setConversations([]);
      return;
    }
    let active = true;
    const refresh = async () => {
      try {
        const idToken = await firebaseUser.getIdToken();
        const response = await apiFetch('/api/conversations', {
          headers: { Authorization: `Bearer ${idToken}` },
        });
        if (!isJsonResponse(response)) throw new Error('Conversation service unavailable.');
        const data = await parseJsonResponse<{ conversations?: NotificationConversation[] }>(response);
        if (response.ok && active) setConversations(data.conversations || []);
      } catch {
        // Existing in-app notifications remain available while the API recovers.
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 10_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [firebaseUser]);

  // 2. Subscribe to Organization Alerts for Guards / Org Admins
  const orgIdsKey = orgIds.join(',');
  useEffect(() => {
    if (!firebaseUser || orgIds.length === 0) return;
    const unsubs = orgIds.map((orgId) =>
      onSnapshot(
        query(collection(db, 'alerts'), where('organizationId', '==', orgId)),
        (snap) => {
          processAlertSnapshot(
            `org:${orgId}`,
            snap.docs.map((d) => d.data() as AlertRecord)
          );
        },
        (err) => handleFirestoreError(err, OperationType.LIST, `alerts?org=${orgId}`)
      )
    );
    return () => {
      unsubs.forEach((u) => u());
    };
  }, [firebaseUser, orgIdsKey, processAlertSnapshot]);

  // 3. Subscribe to Live Visitor Messages on Active Owner Conversations
  const watchedConversations = useMemo(
    () =>
      conversations
        .filter((c) => !['resolved', 'closed', 'expired', 'suspended'].includes(c.status))
        .slice(0, 12),
    [conversations]
  );
  const watchedConvKey = watchedConversations.map((c) => c.conversationId).join(',');

  useEffect(() => {
    if (!firebaseUser || watchedConversations.length === 0) return;

    const unsubs = watchedConversations.map((conv) =>
      onSnapshot(
        collection(db, 'conversations', conv.conversationId, 'messages'),
        (snap) => {
          const list = snap.docs.map((d) => d.data() as NotificationMessage);
          const isInitial = !convMsgsInitializedRef.current.has(conv.conversationId);

          if (isInitial) {
            convMsgsInitializedRef.current.add(conv.conversationId);
            list.forEach((m) => knownMessageIdsRef.current.add(m.messageId));
            return;
          }

          list.sort((a, b) => toEpochMillis(a.createdAt) - toEpochMillis(b.createdAt));
          for (const m of list) {
            if (knownMessageIdsRef.current.has(m.messageId)) continue;
            knownMessageIdsRef.current.add(m.messageId);

            if (m.senderType !== 'visitor') continue;
            if (!inAppAlertsEnabledRef.current) continue;

            const isChatCurrentlyOpen =
              typeof window !== 'undefined' &&
              window.location.pathname === '/dashboard/messages' &&
              activeConversationIdRef.current === conv.conversationId &&
              document.visibilityState === 'visible';

            if (isChatCurrentlyOpen) {
              // Chat window is already open & visible: play sound only, suppress popup
              if (soundEnabledRef.current && soundAndPopupsFlagRef.current) {
                void playNotificationSound('message', soundVolumeRef.current).then((ok) => {
                  if (ok) setAudioUnlocked(true);
                });
              }
              continue;
            }

            pushNotification({
              id: `msg_${m.messageId}`,
              kind: 'message',
              title: `New Visitor Message`,
              subtitle: [conv.issueCategory, conv.vehicleLabel].filter(Boolean).join(' · '),
              body: m.text || m.message || '',
              targetPath: `/dashboard/messages?conversationId=${encodeURIComponent(conv.conversationId)}`,
              conversationId: conv.conversationId,
              alertId: conv.alertId,
              playSound: true,
              showPopup: true,
            });
          }
        },
        (err) =>
          handleFirestoreError(
            err,
            OperationType.LIST,
            `conversations/${conv.conversationId}/messages`
          )
      )
    );

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [firebaseUser, watchedConvKey, pushNotification]);

  const setSoundEnabled = useCallback((enabled: boolean) => {
    setSoundEnabledState(enabled);
    setSoundEnabledStored(enabled);
    if (enabled) {
      void unlockNotificationAudio().then((ok) => setAudioUnlocked(ok));
    }
  }, []);

  const setSoundVolume = useCallback((vol: number) => {
    const clamped = Math.min(Math.max(vol, 0), 1);
    setSoundVolumeState(clamped);
    setSoundVolumeStored(clamped);
  }, []);

  const unlockAudio = useCallback(async () => {
    const ok = await unlockNotificationAudio();
    setAudioUnlocked(ok);
    return ok;
  }, []);

  const testSound = useCallback(
    async (kind: NotificationSoundKind = 'alert') => {
      const ok = await unlockNotificationAudio();
      setAudioUnlocked(ok);
      return playNotificationSound(kind, soundVolumeRef.current || 0.85);
    },
    []
  );

  const requestBrowserNotifications = useCallback(async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    try {
      const perm = await window.Notification.requestPermission();
      setBrowserPerm(perm);
    } catch {
      // Ignore permission prompt errors
    }
  }, []);

  const markAsRead = useCallback((id: string) => {
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)));
  }, []);

  const markConversationRead = useCallback((conversationId: string) => {
    setNotifications((prev) =>
      prev.map((n) => (n.conversationId === conversationId ? { ...n, read: true } : n))
    );
    setActivePopups((prev) => prev.filter((p) => p.conversationId !== conversationId));
  }, []);

  const markAllAsRead = useCallback(() => {
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
  }, []);

  const unreadCount = useMemo(
    () => notifications.filter((n) => !n.read).length,
    [notifications]
  );

  // Sync unread count into browser tab title for easy visibility
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const baseTitle = 'CarPing — Scan. Alert. Connect.';
    if (unreadCount > 0) {
      document.title = `(${unreadCount}) New Alert · CarPing`;
    } else if (document.title.startsWith('(')) {
      document.title = baseTitle;
    }
  }, [unreadCount]);

  return (
    <NotificationContext.Provider
      value={{
        notifications,
        activePopups,
        unreadCount,
        activeConversationId,
        setActiveConversationId,
        soundEnabled,
        soundVolume,
        audioUnlocked,
        browserNotificationPermission: browserPerm,
        setSoundEnabled,
        setSoundVolume,
        unlockAudio,
        testSound,
        requestBrowserNotifications,
        pushNotification,
        dismissPopup,
        markAsRead,
        markConversationRead,
        markAllAsRead,
      }}
    >
      {children}
    </NotificationContext.Provider>
  );
}

export function useNotifications() {
  const ctx = useContext(NotificationContext);
  if (!ctx) {
    throw new Error('useNotifications must be used inside NotificationProvider');
  }
  return ctx;
}
