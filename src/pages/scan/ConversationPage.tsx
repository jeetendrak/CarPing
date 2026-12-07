import React, { useEffect, useState, useCallback, useRef } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Send, ShieldCheck, RefreshCw, Copy, Volume2, VolumeX, BellRing } from 'lucide-react';
import { FeatureGate } from '../../components/FeatureGate.tsx';
import { useFeatureFlags } from '../../contexts/FeatureFlagsContext.tsx';
import { useNotifications } from '../../contexts/NotificationContext.tsx';
import { playNotificationSound } from '../../services/notificationSound.ts';
import { isJsonResponse, toEpochMillis } from '../../services/tagFallback.ts';
import { apiFetch, parseJsonResponse } from '../../services/apiClient.ts';
import { createMessageIdempotencyKey } from '../../services/messageIdempotency.ts';
import {
  disableVisitorConversationPush,
  disableVisitorDevicePush,
  enableVisitorPush,
  getExistingVisitorPushSubscription,
  getVisitorPushBindingStatus,
  getVisitorPushConfiguration,
  isVisitorPushAvailable,
  VisitorPushClientError,
  type VisitorPushSubscriptionLike,
} from '../../services/visitorPush.ts';
import {
  createVisitorConversationResetState,
  isCurrentHistoryRequest,
  isVisitorConversationStateCurrent,
  resetMessageSnapshotState,
  trackMessageSnapshot,
  type MessageSnapshotKind,
} from '../../services/messageHistoryState.ts';

interface ChatMessage {
  messageId: string;
  senderType: 'visitor' | 'owner' | 'system';
  message?: string;
  text?: string;
  legacyIdentityVerified?: false;
  createdAt?: unknown;
}

function messageText(message: ChatMessage): string {
  return message.text ?? message.message ?? '';
}

interface ConversationInfo {
  conversationId: string;
  vehicleLabel?: string;
  issueCategory?: string;
  status: string;
}

export function ConversationPage() {
  const { secureToken } = useParams<{ secureToken: string }>();
  const { isEnabled } = useFeatureFlags();
  const soundPopupsEnabled = isEnabled('soundAndPopupNotifications');
  const {
    soundEnabled,
    soundVolume,
    audioUnlocked,
    setSoundEnabled,
    unlockAudio,
    testSound,
    pushNotification,
    markConversationRead,
  } = useNotifications();
  const [conversation, setConversation] = useState<ConversationInfo | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [conversationStateToken, setConversationStateToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [copied, setCopied] = useState(false);
  const [pushSubscription, setPushSubscription] =
    useState<VisitorPushSubscriptionLike | null>(null);
  const [pushEnabledForConversation, setPushEnabledForConversation] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushMessage, setPushMessage] = useState('');
  const [pushSupported, setPushSupported] = useState(false);
  const [pushConfigurationEnabled, setPushConfigurationEnabled] = useState(false);
  const pushConfigurationEnabledRef = useRef(false);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const nextCursorRef = useRef<string | undefined>(undefined);
  const nextCursorInitializedRef = useRef(false);
  const pendingSendRef = useRef<{ text: string; key: string } | null>(null);
  const historyGenerationRef = useRef(0);
  const initialHistoryStartedAtRef = useRef(0);
  const secureTokenRef = useRef(secureToken);
  secureTokenRef.current = secureToken;
  const [replyBanner, setReplyBanner] = useState<{
    preview: string;
    soundBlocked: boolean;
  } | null>(null);

  const knownMsgIdsRef = useRef<Set<string>>(new Set());
  const initializedMsgsRef = useRef(false);
  const conversationRef = useRef<ConversationInfo | null>(null);
  const soundEnabledRef = useRef(soundEnabled);
  const soundVolumeRef = useRef(soundVolume);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const replyBannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasCurrentTokenState = isVisitorConversationStateCurrent(
    conversationStateToken,
    secureToken || null,
  );
  const visibleConversation = hasCurrentTokenState ? conversation : null;
  const visibleMessages = hasCurrentTokenState ? messages : [];
  const visibleReplyBanner = hasCurrentTokenState ? replyBanner : null;
  const visibleError = hasCurrentTokenState ? error : '';
  const loadingCurrentConversation = !hasCurrentTokenState || loading;

  useEffect(() => {
    let active = true;
    const synchronize = async (loadConfiguration: boolean) => {
      if (!isVisitorPushAvailable()) {
        if (active) {
          setPushSupported(false);
          setPushMessage('Push subscriptions are not supported in this browser or context. Chat remains available.');
        }
        return;
      }
      let configurationEnabled = pushConfigurationEnabledRef.current;
      try {
        if (loadConfiguration) {
          configurationEnabled = (await getVisitorPushConfiguration()).enabled;
          pushConfigurationEnabledRef.current = configurationEnabled;
        }
        const subscription = await getExistingVisitorPushSubscription();
        if (!active) return;
        setPushSupported(true);
        setPushConfigurationEnabled(configurationEnabled);
        setPushSubscription(subscription);
        let bound = false;
        if (configurationEnabled && subscription && Notification.permission !== 'denied' && secureToken) {
          bound = await getVisitorPushBindingStatus(secureToken, subscription);
        }
        if (!active) return;
        setPushEnabledForConversation(bound);
        if (Notification.permission === 'denied') {
          setPushMessage('Browser notification permission is blocked. Push delivery is not active; chat remains available.');
        } else if (!configurationEnabled) {
          setPushMessage('Push subscription setup is not available yet. Chat remains available.');
        } else if (!bound && subscription) {
          setPushMessage('A browser subscription exists, but is not saved for this conversation.');
        } else if (bound) {
          setPushMessage('Generic reply notifications are enabled for this conversation on this device. Delivery is best-effort.');
        } else {
          setPushMessage('Enable notifications to receive a generic alert when the owner replies. Delivery is best-effort.');
        }
      } catch {
        if (active) {
          setPushSupported(true);
          setPushConfigurationEnabled(false);
          pushConfigurationEnabledRef.current = false;
          setPushMessage('Push subscription status is unavailable. Chat remains available.');
        }
      }
    };
    setPushSubscription(null);
    setPushEnabledForConversation(false);
    setPushMessage('');
    const supported = isVisitorPushAvailable();
    setPushSupported(supported);
    if (!supported) {
      setPushConfigurationEnabled(false);
      pushConfigurationEnabledRef.current = false;
      setPushMessage('Push subscriptions are not supported in this browser or context. Chat remains available.');
      return () => { active = false; };
    }
    // This reads public availability and local/server subscription state only; it never prompts.
    void synchronize(true);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') void synchronize(false);
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [secureToken]);

  useEffect(() => {
    conversationRef.current = conversation;
  }, [conversation]);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  useEffect(() => {
    soundVolumeRef.current = soundVolume;
  }, [soundVolume]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        if (document.title.startsWith('(')) {
          document.title = 'CarPing — Anonymous Vehicle Chat';
        }
        if (conversationRef.current?.conversationId) {
          markConversationRead(conversationRef.current.conversationId);
        }
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      if (replyBannerTimerRef.current) clearTimeout(replyBannerTimerRef.current);
    };
  }, [markConversationRead]);

  const handleIncomingMessages = useCallback(
    (incoming: ChatMessage[], kind: MessageSnapshotKind) => {
      const sorted = [...incoming].sort(
        (a, b) => toEpochMillis(a.createdAt) - toEpochMillis(b.createdAt)
      );
      const tracking = trackMessageSnapshot(
        knownMsgIdsRef.current,
        initializedMsgsRef.current,
        sorted,
        kind,
        initialHistoryStartedAtRef.current,
      );
      knownMsgIdsRef.current = new Set(tracking.knownIds);
      initializedMsgsRef.current = tracking.baselineEstablished;

      setMessages((previous) => {
        const merged = new Map(previous.map((message) => [message.messageId, message]));
        sorted.forEach((message) => merged.set(message.messageId, message));
        return [...merged.values()].sort(
          (a, b) => toEpochMillis(a.createdAt) - toEpochMillis(b.createdAt),
        );
      });

      if (tracking.newOwnerMessages.length === 0) return;

      const latest = tracking.newOwnerMessages[tracking.newOwnerMessages.length - 1];
      const isVisible =
        typeof document !== 'undefined' && document.visibilityState === 'visible';

      if (isVisible) {
        // Visitor already has the chat open & visible: play notification sound + inline indicator, NO floating popup
        if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
          try {
            navigator.vibrate([140, 70, 140]);
          } catch {
            // Ignore vibration restrictions
          }
        }
        const triggerSound = async () => {
          let soundBlocked = false;
          if (soundEnabledRef.current) {
            const played = await playNotificationSound('message', soundVolumeRef.current);
            soundBlocked = !played;
          }
          setReplyBanner({
            preview: messageText(latest),
            soundBlocked,
          });
          if (replyBannerTimerRef.current) clearTimeout(replyBannerTimerRef.current);
          if (!soundBlocked) {
            replyBannerTimerRef.current = setTimeout(() => setReplyBanner(null), 5000);
          }
        };
        void triggerSound();
      } else {
        // Visitor switched to another tab or screen: play sound, update tab title, and show popup
        const conv = conversationRef.current;
        if (typeof document !== 'undefined') {
          document.title = '(1) Reply from Vehicle Owner · CarPing';
        }
        pushNotification({
          id: `visitor_msg_${latest.messageId}`,
          kind: 'message',
          title: 'Reply from Vehicle Owner',
          subtitle: [conv?.vehicleLabel, conv?.issueCategory].filter(Boolean).join(' · '),
          body: messageText(latest),
          targetPath: '#stay',
          conversationId: conv?.conversationId,
          playSound: true,
          showPopup: true,
        });
      }
    },
    [pushNotification]
  );

  const loadConversation = useCallback(async (
    cursor?: string,
    loadingOlder = false,
    kind: MessageSnapshotKind = loadingOlder ? 'older' : 'live',
    requestGeneration = historyGenerationRef.current,
  ) => {
    if (!secureToken) return;
    try {
      const query = new URLSearchParams();
      if (cursor) query.set('cursor', cursor);
      const suffix = query.size ? `?${query.toString()}` : '';
      const res = await apiFetch(
        `/api/conversation/${encodeURIComponent(secureToken)}${suffix}`,
      );
      if (!isJsonResponse(res)) {
        throw new Error('CarPing could not reach the conversation service. Please retry.');
      }
      const data = await parseJsonResponse<{
        conversation?: ConversationInfo;
        messages?: ChatMessage[];
        nextCursor?: string;
        error?: string;
      }>(res);
      if (!res.ok) throw new Error(data.error || 'Unable to load conversation');
      if (!isCurrentHistoryRequest({
        requestConversationId: secureToken,
        selectedConversationId: secureTokenRef.current || null,
        requestGeneration,
        currentGeneration: historyGenerationRef.current,
      })) return;
      setConversationStateToken(secureToken);
      setConversation(data.conversation || null);
      conversationRef.current = data.conversation || null;
      handleIncomingMessages(data.messages || [], kind);
      if (loadingOlder || !nextCursorInitializedRef.current) {
        nextCursorRef.current = data.nextCursor;
        setNextCursor(data.nextCursor);
        nextCursorInitializedRef.current = true;
      }
      setError('');
    } catch (err) {
      if (isCurrentHistoryRequest({
        requestConversationId: secureToken,
        selectedConversationId: secureTokenRef.current || null,
        requestGeneration,
        currentGeneration: historyGenerationRef.current,
      })) {
        setConversationStateToken(secureToken);
        setError(err instanceof Error ? err.message : 'Load failed');
      }
    } finally {
      if (isCurrentHistoryRequest({
        requestConversationId: secureToken,
        selectedConversationId: secureTokenRef.current || null,
        requestGeneration,
        currentGeneration: historyGenerationRef.current,
      })) setLoading(false);
    }
  }, [secureToken, handleIncomingMessages]);

  useEffect(() => {
    const generation = historyGenerationRef.current + 1;
    historyGenerationRef.current = generation;
    const resetState = createVisitorConversationResetState<ConversationInfo, ChatMessage>();
    setConversationStateToken(null);
    setConversation(resetState.conversation);
    conversationRef.current = null;
    setMessages(resetState.messages);
    setLoading(resetState.loading);
    setError(resetState.error);
    setDraft('');
    setSending(false);
    pendingSendRef.current = null;
    setReplyBanner(null);
    if (replyBannerTimerRef.current) clearTimeout(replyBannerTimerRef.current);
    replyBannerTimerRef.current = null;
    if (typeof document !== 'undefined' && document.title.startsWith('(')) {
      document.title = 'CarPing — Anonymous Vehicle Chat';
    }
    const resetTracking = resetMessageSnapshotState();
    knownMsgIdsRef.current = resetTracking.knownIds;
    initializedMsgsRef.current = resetTracking.baselineEstablished;
    nextCursorRef.current = undefined;
    nextCursorInitializedRef.current = false;
    setNextCursor(undefined);
    initialHistoryStartedAtRef.current = Date.now();
    void loadConversation(undefined, false, 'initial', generation);
    const fallbackTimer = setInterval(() => {
      void loadConversation(undefined, false, 'live', generation);
    }, 5000);
    return () => {
      clearInterval(fallbackTimer);
      if (historyGenerationRef.current === generation) historyGenerationRef.current += 1;
    };
  }, [secureToken, loadConversation]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!secureToken || !draft.trim()) return;
    if (soundEnabled) {
      void unlockAudio();
    }
    setSending(true);
    setError('');
    try {
      const text = draft.trim();
      const attempt = pendingSendRef.current?.text === text
        ? pendingSendRef.current
        : { text, key: createMessageIdempotencyKey() };
      pendingSendRef.current = attempt;
      const res = await apiFetch(
        `/api/conversation/${encodeURIComponent(secureToken)}/messages`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: text, idempotencyKey: attempt.key }),
        }
      );
      if (!isJsonResponse(res)) {
        throw new Error('CarPing could not confirm the message. Retry to safely check delivery.');
      }
      const data = await parseJsonResponse<{ error?: string }>(res);
      if (!res.ok) throw new Error(data.error || 'Failed to send');
      pendingSendRef.current = null;
      setDraft('');
      await loadConversation(undefined, false, 'live');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Send failed');
    } finally {
      setSending(false);
    }
  };

  const handleCopy = () => {
    void navigator.clipboard.writeText(window.location.href);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const visitorPushErrorMessage = (error: unknown): string => {
    if (error instanceof VisitorPushClientError) {
      if (error.code === 'unsupported') {
        return 'Push notifications are not supported here. Chat remains available.';
      }
      if (error.code === 'denied') {
        return 'Notifications were not enabled. You can allow them in browser settings and try again.';
      }
      if (error.code === 'incompatible_subscription') {
        return 'This browser already has a different push subscription. Disable it on this device, then try again.';
      }
    }
    return 'Notification settings could not be updated. Chat remains available.';
  };

  const handleEnableVisitorPush = async () => {
    if (!secureToken || pushBusy || isClosed) return;
    setPushBusy(true);
    setPushMessage('');
    try {
      const subscription = await enableVisitorPush(secureToken);
      setPushSubscription(subscription);
      setPushConfigurationEnabled(true);
      pushConfigurationEnabledRef.current = true;
      setPushEnabledForConversation(true);
      setPushMessage('Generic reply notifications are enabled for this conversation on this device. Delivery is best-effort.');
    } catch (pushError) {
      setPushMessage(visitorPushErrorMessage(pushError));
    } finally {
      setPushBusy(false);
    }
  };

  const handleDisableConversationPush = async () => {
    if (!secureToken || !pushSubscription || pushBusy) return;
    setPushBusy(true);
    setPushMessage('');
    try {
      const currentSubscription = await getExistingVisitorPushSubscription();
      if (!currentSubscription) {
        setPushSubscription(null);
        setPushEnabledForConversation(false);
        setPushMessage('This browser no longer has a push subscription. Chat remains available.');
        return;
      }
      setPushSubscription(currentSubscription);
      await disableVisitorConversationPush(secureToken, currentSubscription);
      setPushEnabledForConversation(false);
      setPushMessage('Notifications are disabled for this conversation on this device.');
    } catch (pushError) {
      setPushMessage(visitorPushErrorMessage(pushError));
    } finally {
      setPushBusy(false);
    }
  };

  const handleDisableDevicePush = async () => {
    if (!secureToken || !pushSubscription || pushBusy) return;
    setPushBusy(true);
    setPushMessage('');
    try {
      const currentSubscription = await getExistingVisitorPushSubscription();
      if (!currentSubscription) {
        setPushSubscription(null);
        setPushEnabledForConversation(false);
        setPushMessage('This browser no longer has a push subscription. Chat remains available.');
        return;
      }
      setPushSubscription(currentSubscription);
      await disableVisitorDevicePush(secureToken, currentSubscription);
      setPushSubscription(null);
      setPushEnabledForConversation(false);
      setPushMessage('Push notifications are disabled for this browser subscription.');
    } catch (pushError) {
      setPushMessage(visitorPushErrorMessage(pushError));
    } finally {
      setPushBusy(false);
    }
  };

  const isClosed = ['resolved', 'closed', 'expired', 'suspended'].includes(
    visibleConversation?.status || ''
  );

  return (
    <div className="min-h-screen flex flex-col bg-[#F5F7FA] text-[#0B1D33]">
      <header className="sticky top-0 z-30 border-b border-[#E2E8F0] bg-[#0B1D33] text-white">
        <div className="mx-auto flex h-14 max-w-2xl items-center justify-between px-4">
          <Link to="/" className="font-display text-lg font-extrabold">
            Car<span className="text-[#FFC900]">Ping</span>
          </Link>
          <div className="flex items-center gap-2">
            {soundPopupsEnabled && (
              <button
                type="button"
                onClick={() => {
                  const next = !soundEnabled;
                  setSoundEnabled(next);
                  if (next) void testSound('message');
                }}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-semibold ${
                  soundEnabled
                    ? 'border-slate-700 bg-[#07182B] text-[#FFC900]'
                    : 'border-red-500/50 bg-red-950/60 text-red-200'
                }`}
                title={soundEnabled ? 'Mute reply sound' : 'Enable reply sound'}
              >
                {soundEnabled ? (
                  <Volume2 className="h-3.5 w-3.5" />
                ) : (
                  <VolumeX className="h-3.5 w-3.5" />
                )}
                <span>{soundEnabled ? 'Sound On' : 'Muted'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-200"
            >
              <Copy className="h-3 w-3" />
              {copied ? 'Copied' : 'Save Link'}
            </button>
            <button
              type="button"
              onClick={() => void loadConversation()}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-700 text-slate-200"
              aria-label="Refresh messages"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col px-4 py-4">
        <FeatureGate
          flag="anonymousChat"
          title="Anonymous Visitor Chat"
          description="Two-way anonymous visitor messaging is currently turned off by the platform administrator."
        >
        {soundPopupsEnabled && soundEnabled && !audioUnlocked && (
          <button
            type="button"
            onClick={() => void testSound('message')}
            className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-amber-300 bg-[#FFFBEB] px-3.5 py-2.5 text-left text-xs font-semibold text-[#0B1D33] shadow-sm transition-colors hover:bg-amber-100"
          >
            <span className="flex items-center gap-2">
              <BellRing className="h-4 w-4 shrink-0 text-[#0B1D33]" />
              Tap here to enable reply sound alerts when the Vehicle Owner responds
            </span>
            <span className="shrink-0 rounded-lg bg-[#FFC900] px-2.5 py-1 text-[11px] font-bold text-[#0B1D33]">
              Enable Sound
            </span>
          </button>
        )}

        {visibleReplyBanner && (
          <div className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-teal-200 bg-teal-50 px-3.5 py-2.5 text-xs text-teal-950 shadow-sm">
            <div className="min-w-0">
              <span className="font-bold">Vehicle Owner replied: </span>
              <span className="truncate">{visibleReplyBanner.preview}</span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {visibleReplyBanner.soundBlocked && (
                <button
                  type="button"
                  onClick={() => {
                    void testSound('message');
                    setReplyBanner(null);
                  }}
                  className="rounded-lg bg-[#0B1D33] px-2.5 py-1 text-[11px] font-bold text-[#FFC900]"
                >
                  Play Chime
                </button>
              )}
              <button
                type="button"
                onClick={() => setReplyBanner(null)}
                className="text-[11px] font-semibold text-teal-800 hover:underline"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {loadingCurrentConversation ? (
          <div className="h-64 animate-pulse rounded-2xl bg-slate-200" />
        ) : !visibleConversation ? (
          <div className="rounded-2xl border border-red-200 bg-white p-6 text-center text-sm text-red-700">
            {visibleError || 'Conversation not found.'}
          </div>
        ) : (
          <>
            <div className="rounded-2xl border border-[#E2E8F0] bg-white p-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="font-display text-base font-bold text-[#0B1D33]">
                    {visibleConversation.vehicleLabel || 'Vehicle Owner'}
                  </p>
                  <p className="text-xs text-[#64748B]">
                    {visibleConversation.issueCategory} · Status:{' '}
                    <strong className="capitalize text-[#0B1D33]">
                      {visibleConversation.status.replace(/_/g, ' ')}
                    </strong>
                  </p>
                </div>
              </div>
              <div className="mt-3 flex items-center gap-2 border-t border-[#E2E8F0] pt-2.5 text-[11px] text-[#64748B]">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[#168B8B]" />
                <span>Your identity and mobile number are not shared with the vehicle owner.</span>
              </div>
            </div>

            <section
              aria-label="Visitor reply notifications"
              aria-live="polite"
              className="mt-3 rounded-2xl border border-[#E2E8F0] bg-white p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-bold text-[#0B1D33]">Save a subscription for future notifications</p>
                  <p className="mt-1 text-xs text-[#64748B]">
                    {pushConfigurationEnabled
                      ? 'Enable this device to receive a generic alert when the owner replies. Delivery is best-effort.'
                      : 'Push delivery is not active yet. Saving a subscription will not send reply alerts.'}
                  </p>
                </div>
                {pushSupported &&
                  Notification.permission !== 'denied' &&
                  pushConfigurationEnabled &&
                  !pushEnabledForConversation &&
                  !isClosed && (
                  <button
                    type="button"
                    onClick={() => void handleEnableVisitorPush()}
                    disabled={pushBusy}
                    className="rounded-xl bg-[#FFC900] px-3.5 py-2 text-xs font-bold text-[#0B1D33] disabled:opacity-50"
                  >
                    {pushBusy ? 'Please wait…' : 'Save subscription'}
                  </button>
                )}
              </div>
              {pushMessage && (
                <p role="status" className="mt-2 text-xs text-[#475569]">{pushMessage}</p>
              )}
              {pushSupported && pushSubscription && (
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void handleDisableConversationPush()}
                    disabled={pushBusy}
                    className="rounded-lg border border-[#CBD5E1] px-3 py-1.5 text-xs font-semibold text-[#334155] disabled:opacity-50"
                  >
                    Remove for this conversation
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDisableDevicePush()}
                    disabled={pushBusy}
                    className="rounded-lg border border-[#CBD5E1] px-3 py-1.5 text-xs font-semibold text-[#334155] disabled:opacity-50"
                  >
                    Remove from this device
                  </button>
                </div>
              )}
            </section>

            {nextCursor && (
              <button
                type="button"
                onClick={() => void loadConversation(nextCursorRef.current, true, 'older')}
                className="mx-auto mt-3 block rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-semibold text-[#475569]"
              >
                Load earlier messages
              </button>
            )}
            <div className="my-4 flex-1 space-y-3 overflow-y-auto">
              {visibleMessages.map((m) => {
                const isVisitor = m.senderType === 'visitor';
                return (
                  <div
                    key={m.messageId}
                    className={`flex flex-col ${
                      isVisitor ? 'items-end' : 'items-start'
                    }`}
                  >
                    <span className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-[#64748B]">
                      {isVisitor
                        ? 'You (Visitor)'
                        : m.legacyIdentityVerified === false
                          ? 'Unverified historical owner message'
                          : m.senderType === 'system' ? 'CarPing' : 'Vehicle Owner'}
                    </span>
                    <div
                      className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm ${
                        isVisitor
                          ? 'bg-[#0B1D33] text-white'
                          : 'border border-[#E2E8F0] bg-white text-[#0B1D33]'
                      }`}
                    >
                      {messageText(m)}
                    </div>
                  </div>
                );
              })}
              <div ref={messagesEndRef} />
            </div>

            {visibleError && (
              <div className="mb-3 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                {visibleError}
              </div>
            )}

            {isClosed ? (
              <div className="rounded-xl border border-[#E2E8F0] bg-white p-4 text-center text-xs text-[#64748B]">
                This issue has been marked as <strong>{visibleConversation.status}</strong>.
              </div>
            ) : (
              <form
                onSubmit={handleSend}
                className="sticky bottom-3 flex items-center gap-2 rounded-2xl border border-[#E2E8F0] bg-white p-2 shadow-sm"
              >
                <input
                  type="text"
                  value={draft}
                  onFocus={() => {
                    if (soundEnabled && !audioUnlocked) {
                      void unlockAudio();
                    }
                  }}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="Write an anonymous message..."
                  className="flex-1 bg-transparent px-3 py-2 text-sm focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={sending || !draft.trim()}
                  className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#FFC900] px-4 text-xs font-bold text-[#0B1D33] hover:bg-[#eab800] disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  Send
                </button>
              </form>
            )}
          </>
        )}
        </FeatureGate>
      </main>
    </div>
  );
}
