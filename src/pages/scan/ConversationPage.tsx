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
import { Send, ShieldCheck, RefreshCw, Copy, Volume2, VolumeX } from 'lucide-react';
import { db } from '../../services/firebase.ts';
import { useNotifications } from '../../contexts/NotificationContext.tsx';
import {
  generateIdBrowser,
  isJsonResponse,
  sha256HexBrowser,
  toEpochMillis,
} from '../../services/tagFallback.ts';

interface ChatMessage {
  messageId: string;
  senderType: 'visitor' | 'owner' | 'system';
  message: string;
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
  const { soundEnabled, setSoundEnabled, testSound, pushNotification } = useNotifications();
  const [conversation, setConversation] = useState<ConversationInfo | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [copied, setCopied] = useState(false);

  const knownMsgIdsRef = useRef<Set<string>>(new Set());
  const initializedMsgsRef = useRef(false);
  const conversationRef = useRef<ConversationInfo | null>(null);

  useEffect(() => {
    conversationRef.current = conversation;
  }, [conversation]);

  const handleIncomingMessages = useCallback(
    (incoming: ChatMessage[]) => {
      const sorted = [...incoming].sort(
        (a, b) => toEpochMillis(a.createdAt) - toEpochMillis(b.createdAt)
      );
      if (!initializedMsgsRef.current) {
        initializedMsgsRef.current = true;
        sorted.forEach((m) => knownMsgIdsRef.current.add(m.messageId));
        setMessages(sorted);
        return;
      }

      for (const m of sorted) {
        if (knownMsgIdsRef.current.has(m.messageId)) continue;
        knownMsgIdsRef.current.add(m.messageId);
        if (m.senderType !== 'visitor') {
          const conv = conversationRef.current;
          pushNotification({
            id: `visitor_msg_${m.messageId}`,
            kind: 'message',
            title: 'Reply from Vehicle Owner',
            subtitle: [conv?.vehicleLabel, conv?.issueCategory].filter(Boolean).join(' · '),
            body: m.message,
            targetPath: '#stay',
            conversationId: conv?.conversationId,
            playSound: true,
          });
        }
      }
      setMessages(sorted);
    },
    [pushNotification]
  );

  const loadConversation = useCallback(async () => {
    if (!secureToken) return;
    try {
      const res = await fetch(`/api/conversation/${encodeURIComponent(secureToken)}`);
      if (isJsonResponse(res)) {
        const data = (await res.json()) as {
          conversation?: ConversationInfo;
          messages?: ChatMessage[];
          error?: string;
        };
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
    }, 10000);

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
    setSending(true);
    setError('');
    try {
      const text = draft.trim().slice(0, 1000);
      const res = await fetch(
        `/api/conversation/${encodeURIComponent(secureToken)}/messages`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: text }),
        }
      );
      if (isJsonResponse(res)) {
        const data = (await res.json()) as { error?: string };
        if (!res.ok) throw new Error(data.error || 'Failed to send');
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
      </main>
    </div>
  );
}
