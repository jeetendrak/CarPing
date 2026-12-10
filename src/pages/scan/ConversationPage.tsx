import React, { useEffect, useState, useCallback, useRef } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore';
import { Send, ShieldCheck, RefreshCw, Copy, Volume2, VolumeX, BellRing } from 'lucide-react';
import { db } from '../../services/firebase.ts';
import { FeatureGate } from '../../components/FeatureGate.tsx';
import { useFeatureFlags } from '../../contexts/FeatureFlagsContext.tsx';
import { useNotifications } from '../../contexts/NotificationContext.tsx';
import { playNotificationSound } from '../../services/notificationSound.ts';
import {
  generateIdBrowser,
  isJsonResponse,
  sha256HexBrowser,
  toEpochMillis,
} from '../../services/tagFallback.ts';
import { apiFetch, parseJsonResponse } from '../../services/apiClient.ts';
import {
  getStableMessageIdempotencyKey,
  clearStoredMessageIdempotencyKey,
} from '../../services/messageIdempotency.ts';

interface ChatMessage {
  messageId: string;
  senderType: 'visitor' | 'owner' | 'system';
  message: string;
  text?: string;
  createdAt?: unknown;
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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [copied, setCopied] = useState(false);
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
    (incoming: ChatMessage[]) => {
      const normalized = incoming.map((item) => ({
        ...item,
        message: typeof item.message === 'string' ? item.message : item.text || '',
      }));
      const sorted = normalized.sort(
        (a, b) => toEpochMillis(a.createdAt) - toEpochMillis(b.createdAt)
      );
      if (!initializedMsgsRef.current) {
        if (sorted.length === 0) {
          setMessages([]);
          return;
        }
        initializedMsgsRef.current = true;
        sorted.forEach((m) => knownMsgIdsRef.current.add(m.messageId));
        setMessages(sorted);
        return;
      }

      const newOwnerMessages: ChatMessage[] = [];
      for (const m of sorted) {
        if (knownMsgIdsRef.current.has(m.messageId)) continue;
        knownMsgIdsRef.current.add(m.messageId);
        if (m.senderType !== 'visitor') {
          newOwnerMessages.push(m);
        }
      }

      setMessages(sorted);

      if (newOwnerMessages.length === 0) return;

      const latest = newOwnerMessages[newOwnerMessages.length - 1];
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
            preview: latest.message,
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
          body: latest.message,
          targetPath: '#stay',
          conversationId: conv?.conversationId,
          playSound: true,
          showPopup: true,
        });
      }
    },
    [pushNotification]
  );

  const loadConversation = useCallback(async () => {
    if (!secureToken) return;
    try {
      const res = await apiFetch(`/api/conversation/${encodeURIComponent(secureToken)}`);
      if (isJsonResponse(res)) {
        const data = await parseJsonResponse<{
          conversation?: ConversationInfo;
          messages?: ChatMessage[];
          error?: string;
        }>(res);
        if (!res.ok) throw new Error(data.error || 'Unable to load conversation');
        setConversation(data.conversation || null);
        handleIncomingMessages(data.messages || []);
        setError('');
        return;
      }

      // Static host fallback via Cloud Firestore
      const visitorTokenHash = await sha256HexBrowser(secureToken);
      const convSnap = await getDoc(doc(db, 'publicConversations', visitorTokenHash));
      if (!convSnap.exists()) {
        throw new Error('Conversation not found or expired.');
      }
      const msgSnap = await getDocs(
        collection(db, 'publicConversations', visitorTokenHash, 'messages')
      );
      const list = msgSnap.docs.map((d) => d.data() as ChatMessage);
      setConversation(convSnap.data() as ConversationInfo);
      handleIncomingMessages(list);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Load failed');
    } finally {
      setLoading(false);
    }
  }, [secureToken, handleIncomingMessages]);

  useEffect(() => {
    knownMsgIdsRef.current.clear();
    initializedMsgsRef.current = false;
    void loadConversation();
  }, [loadConversation]);

  // Real-time Firestore listener on public conversation & messages for instant owner reply popup + sound
  useEffect(() => {
    if (!secureToken) return;
    let active = true;
    let unsubConv: (() => void) | undefined;
    let unsubMsgs: (() => void) | undefined;

    void sha256HexBrowser(secureToken).then((visitorTokenHash) => {
      if (!active) return;
      unsubConv = onSnapshot(
        doc(db, 'publicConversations', visitorTokenHash),
        (snap) => {
          if (snap.exists()) {
            setConversation(snap.data() as ConversationInfo);
            setLoading(false);
          }
        },
        () => {
          // Non-fatal fallback handled by loadConversation polling
        }
      );
      unsubMsgs = onSnapshot(
        collection(db, 'publicConversations', visitorTokenHash, 'messages'),
        (snap) => {
          const list = snap.docs.map((d) => d.data() as ChatMessage);
          handleIncomingMessages(list);
        },
        () => {
          // Non-fatal fallback handled by loadConversation polling
        }
      );
    });

    const fallbackTimer = setInterval(() => {
      void loadConversation();
    }, 5000);

    return () => {
      active = false;
      if (unsubConv) unsubConv();
      if (unsubMsgs) unsubMsgs();
      clearInterval(fallbackTimer);
    };
  }, [secureToken, handleIncomingMessages, loadConversation]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!secureToken || !draft.trim()) return;
    if (soundEnabled) {
      void unlockAudio();
    }
    setSending(true);
    setError('');
    try {
      const text = draft.trim().slice(0, 1000);
      const idempotencyScope = `visitor-message:${secureToken}`;
      const idempotencyKey = await getStableMessageIdempotencyKey(
        idempotencyScope,
        { message: text },
      );
      const res = await apiFetch(
        `/api/conversation/${encodeURIComponent(secureToken)}/messages`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: text, idempotencyKey }),
        }
      );
      if (isJsonResponse(res)) {
        const data = await parseJsonResponse<{ error?: string }>(res);
        if (!res.ok) throw new Error(data.error || 'Failed to send');
        await clearStoredMessageIdempotencyKey(idempotencyScope);
        setDraft('');
        await loadConversation();
        return;
      }

      const visitorTokenHash = await sha256HexBrowser(secureToken);
      const convSnap = await getDoc(doc(db, 'publicConversations', visitorTokenHash));
      if (!convSnap.exists()) throw new Error('Conversation not found.');
      const conv = convSnap.data() as ConversationInfo;
      if (['resolved', 'closed', 'expired', 'suspended'].includes(String(conv.status))) {
        throw new Error(`This conversation is ${conv.status} and cannot accept new messages.`);
      }
      const messageId = generateIdBrowser('msg');
      const batch = writeBatch(db);
      batch.set(doc(db, 'publicConversations', visitorTokenHash, 'messages', messageId), {
        messageId,
        conversationId: conv.conversationId,
        senderType: 'visitor',
        message: text,
        deliveryStatus: 'sent',
        createdAt: serverTimestamp(),
      });
      batch.update(doc(db, 'publicConversations', visitorTokenHash), {
        status: 'waiting_for_owner',
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      await clearStoredMessageIdempotencyKey(idempotencyScope);

      setDraft('');
      await loadConversation();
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

  const isClosed = ['resolved', 'closed', 'expired', 'suspended'].includes(
    conversation?.status || ''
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

        {replyBanner && (
          <div className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-teal-200 bg-teal-50 px-3.5 py-2.5 text-xs text-teal-950 shadow-sm">
            <div className="min-w-0">
              <span className="font-bold">Vehicle Owner replied: </span>
              <span className="truncate">{replyBanner.preview}</span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {replyBanner.soundBlocked && (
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

        {loading ? (
          <div className="h-64 animate-pulse rounded-2xl bg-slate-200" />
        ) : !conversation ? (
          <div className="rounded-2xl border border-red-200 bg-white p-6 text-center text-sm text-red-700">
            {error || 'Conversation not found.'}
          </div>
        ) : (
          <>
            <div className="rounded-2xl border border-[#E2E8F0] bg-white p-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="font-display text-base font-bold text-[#0B1D33]">
                    {conversation.vehicleLabel || 'Vehicle Owner'}
                  </p>
                  <p className="text-xs text-[#64748B]">
                    {conversation.issueCategory} · Status:{' '}
                    <strong className="capitalize text-[#0B1D33]">
                      {conversation.status.replace(/_/g, ' ')}
                    </strong>
                  </p>
                </div>
              </div>
              <div className="mt-3 flex items-center gap-2 border-t border-[#E2E8F0] pt-2.5 text-[11px] text-[#64748B]">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[#168B8B]" />
                <span>Your identity and mobile number are not shared with the vehicle owner.</span>
              </div>
            </div>

            <div className="my-4 flex-1 space-y-3 overflow-y-auto">
              {messages.map((m) => {
                const isVisitor = m.senderType === 'visitor';
                return (
                  <div
                    key={m.messageId}
                    className={`flex flex-col ${
                      isVisitor ? 'items-end' : 'items-start'
                    }`}
                  >
                    <span className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-[#64748B]">
                      {isVisitor ? 'You (Visitor)' : 'Vehicle Owner'}
                    </span>
                    <div
                      className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm ${
                        isVisitor
                          ? 'bg-[#0B1D33] text-white'
                          : 'border border-[#E2E8F0] bg-white text-[#0B1D33]'
                      }`}
                    >
                      {m.message}
                    </div>
                  </div>
                );
              })}
              <div ref={messagesEndRef} />
            </div>

            {error && (
              <div className="mb-3 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                {error}
              </div>
            )}

            {isClosed ? (
              <div className="rounded-xl border border-[#E2E8F0] bg-white p-4 text-center text-xs text-[#64748B]">
                This issue has been marked as <strong>{conversation.status}</strong>.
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
                  maxLength={1000}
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
