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
import {
  loadNotificationReadIds,
  saveNotificationReadIds,
  loadMessageDeltaCursor,
  saveMessageDeltaCursor,
} from '../services/notificationPersistence.ts';
import { apiFetch, isJsonResponse, parseJsonResponse } from '../services/apiClient.ts';
import {
  fetchOwnerConversationSnapshot,
  type ConversationInboxItem,
} from '../services/conversationInbox.ts';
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

type NotificationConversation = ConversationInboxItem;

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
  ownerConversations: NotificationConversation[];
  ownerConversationsLoading: boolean;
  ownerConversationsError: string;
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
  const notificationsRef = useRef<LiveNotificationItem[]>([]);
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
  const [conversationsLoading, setConversationsLoading] = useState(false);
  const [conversationsError, setConversationsError] = useState('');
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);

  notificationsRef.current = notifications;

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
  const messageDeltaCursorRef = useRef<string | undefined>(undefined);
  const readNotificationIdsRef = useRef<Set<string>>(new Set());
  const messageDeltaHydratingRef = useRef(true);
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
      if (readNotificationIdsRef.current.has(id)) return;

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
    readNotificationIdsRef.current = firebaseUser?.uid
      ? loadNotificationReadIds(firebaseUser.uid)
      : new Set<string>();
    messageDeltaCursorRef.current = firebaseUser?.uid
      ? loadMessageDeltaCursor(firebaseUser.uid)
      : undefined;
    messageDeltaHydratingRef.current = !messageDeltaCursorRef.current;
    setNotifications([]);
    setActivePopups([]);
    setOrgIds([]);
    setConversations([]);
    setConversationsLoading(Boolean(firebaseUser));
    setConversationsError('');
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
          if (a.status === 'new' && !readNotificationIdsRef.current.has(`alert_${a.alertId}`)) {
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

  // 1. Load owner alerts through the authenticated API; keep organization membership
  // on its existing listener because organization-scoped alerts are a separate workflow.
  useEffect(() => {
    if (!firebaseUser) return;
    const uid = firebaseUser.uid;
    let active = true;
    let inFlight = false;

    const refreshOwnerAlerts = async () => {
      if (!active || inFlight) return;
      inFlight = true;
      try {
        const idToken = await firebaseUser.getIdToken();
        const response = await apiFetch('/api/owner/alerts', {
          headers: { Authorization: `Bearer ${idToken}` },
        });
        if (!isJsonResponse(response)) throw new Error('Alert service unavailable.');
        const result = await parseJsonResponse<{ alerts?: AlertRecord[]; error?: string }>(response);
        if (!response.ok) throw new Error(result.error || 'Unable to load owner alerts.');
        if (!Array.isArray(result.alerts)) throw new Error('Alert service returned an invalid response.');
        if (active) processAlertSnapshot(`owner:${uid}`, result.alerts);
      } catch (error) {
        if (active) {
          console.error('[CarPing] Owner alert notification refresh failed:', error);
        }
      } finally {
        inFlight = false;
      }
    };

    void refreshOwnerAlerts();
    const timer = window.setInterval(() => void refreshOwnerAlerts(), 15000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [firebaseUser, processAlertSnapshot]);

  useEffect(() => {
    if (!firebaseUser) {
      setOrgIds([]);
      return;
    }
    const uid = firebaseUser.uid;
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
    return () => unsubOrgMembers();
  }, [firebaseUser]);

  // Load conversation summaries through the authenticated API; conversation documents are server-only.
  useEffect(() => {
    if (!firebaseUser) {
      setConversations([]);
      setConversationsLoading(false);
      setConversationsError('');
      return;
    }
    let active = true;
    let loaded = false;
    let inFlight = false;
    let immediateDrainPages = 0;
    let controller: AbortController | null = null;
    const refresh = async (isImmediateContinuation = false) => {
      if (!active || inFlight) return;
      if (!isImmediateContinuation) immediateDrainPages = 0;
      inFlight = true;
      let continuePaging = false;
      controller = new AbortController();
      try {
        if (!loaded) setConversationsLoading(true);
        const snapshot = await fetchOwnerConversationSnapshot(firebaseUser, {
          request: apiFetch,
          isJsonResponse,
          parseJsonResponse,
        }, controller.signal, messageDeltaCursorRef.current);
        if (!active || controller.signal.aborted) return;
        loaded = true;
        setConversations(snapshot.conversations);
        setConversationsError('');

        if (snapshot.messageDelta.reset) messageDeltaHydratingRef.current = true;
        const suppressHistoricalDelta = messageDeltaHydratingRef.current;
        if (!suppressHistoricalDelta && !snapshot.messageDelta.reset) {
          snapshot.messageDelta.messages.forEach((message) => {
            if (!inAppAlertsEnabledRef.current) return;

            const isChatCurrentlyOpen =
              typeof window !== 'undefined' &&
              window.location.pathname === '/dashboard/messages' &&
              activeConversationIdRef.current === message.conversationId &&
              document.visibilityState === 'visible';
            if (isChatCurrentlyOpen) {
              if (soundEnabledRef.current && soundAndPopupsFlagRef.current) {
                void playNotificationSound('message', soundVolumeRef.current).then((ok) => {
                  if (ok) setAudioUnlocked(true);
                });
              }
              return;
            }
            pushNotification({
              id: `msg_${message.messageId}`,
              kind: 'message',
              title: 'New Visitor Message',
              subtitle: [message.issueCategory, message.vehicleLabel].filter(Boolean).join(' · '),
              body: message.text,
              targetPath: `/dashboard/messages?conversationId=${encodeURIComponent(message.conversationId)}`,
              conversationId: message.conversationId,
              alertId: message.alertId,
              playSound: true,
              showPopup: true,
            });
          });
        }
        messageDeltaCursorRef.current = snapshot.messageDelta.cursor;
        saveMessageDeltaCursor(firebaseUser.uid, snapshot.messageDelta.cursor);
        if (!snapshot.messageDelta.hasMore) messageDeltaHydratingRef.current = false;
        continuePaging = snapshot.messageDelta.hasMore && immediateDrainPages < 3;
      } catch (error) {
        if (active && !(error instanceof Error && error.name === 'AbortError')) {
          setConversationsError(error instanceof Error ? error.message : 'Unable to load conversations.');
        }
      }
      finally {
        inFlight = false;
        if (active) setConversationsLoading(false);
        if (active && continuePaging) {
          immediateDrainPages += 1;
          setTimeout(() => void refresh(true), 0);
        }
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 10_000);
    return () => {
      active = false;
      clearInterval(timer);
      controller?.abort();
    };
  }, [firebaseUser, pushNotification]);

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

  const persistReadIds = useCallback((ids: Set<string>) => {
    readNotificationIdsRef.current = ids;
    if (firebaseUser?.uid) saveNotificationReadIds(firebaseUser.uid, ids);
  }, [firebaseUser?.uid]);

  const markAsRead = useCallback((id: string) => {
    const next = new Set(readNotificationIdsRef.current);
    next.add(id);
    persistReadIds(next);
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)));
    setActivePopups((prev) => prev.filter((item) => item.id !== id));
    const timer = popupTimersRef.current.get(id);
    if (timer) clearTimeout(timer);
    popupTimersRef.current.delete(id);
  }, [persistReadIds]);

  const markConversationRead = useCallback((conversationId: string) => {
    const next = new Set(readNotificationIdsRef.current);
    notificationsRef.current.forEach((item) => {
      if (item.conversationId === conversationId) next.add(item.id);
    });
    persistReadIds(next);
    setNotifications((prev) => {
      let changed = false;
      const updated = prev.map((item) => {
        if (item.conversationId !== conversationId || item.read) return item;
        changed = true;
        return { ...item, read: true };
      });
      return changed ? updated : prev;
    });
    setActivePopups((prev) => prev.filter((item) => item.conversationId !== conversationId));
  }, [persistReadIds]);

  const markAllAsRead = useCallback(() => {
    const next = new Set(readNotificationIdsRef.current);
    notifications.forEach((item) => next.add(item.id));
    persistReadIds(next);
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
    setActivePopups([]);
    popupTimersRef.current.forEach((timer) => clearTimeout(timer));
    popupTimersRef.current.clear();
  }, [notifications, persistReadIds]);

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
        ownerConversations: conversations,
        ownerConversationsLoading: conversationsLoading,
        ownerConversationsError: conversationsError,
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
