import React, { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  collection,
  query,
  where,
  onSnapshot,
  doc,
  setDoc,
  updateDoc,
  serverTimestamp,
} from 'firebase/firestore';
import { Send, CheckCircle2, MessageSquare } from 'lucide-react';
import { DashboardLayout } from '../../layouts/DashboardLayout.tsx';
import { FeatureGate } from '../../components/FeatureGate.tsx';
import { useAuth } from '../../contexts/AuthContext.tsx';
import { useFeatureFlags } from '../../contexts/FeatureFlagsContext.tsx';
import { useNotifications } from '../../contexts/NotificationContext.tsx';
import { db, handleFirestoreError, OperationType } from '../../services/firebase.ts';
import { toEpochMillis } from '../../services/tagFallback.ts';
import type { AlertRecord, ConversationRecord, MessageRecord } from '../../types/index.ts';

const SUGGESTED_REPLIES = [
  'Thank you. I am coming.',
  'I will move my vehicle shortly.',
  'Please share the parking slot or gate number.',
  'I have resolved the issue.',
  'I cannot reach the vehicle immediately.',
];

export function AlertsPage() {
  const { firebaseUser } = useAuth();
  const { isEnabled } = useFeatureFlags();
  const [alerts, setAlerts] = useState<AlertRecord[]>([]);
  const [filter, setFilter] = useState<'all' | 'open' | 'resolved'>('all');

  useEffect(() => {
    if (!firebaseUser) return;
    const unsub = onSnapshot(
      query(collection(db, 'alerts'), where('ownerId', '==', firebaseUser.uid)),
      (snap) => {
        const list = snap.docs.map((d) => d.data() as AlertRecord);
        list.sort((a, b) => toEpochMillis(b.createdAt) - toEpochMillis(a.createdAt));
        setAlerts(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'alerts')
    );
    return () => unsub();
  }, [firebaseUser]);

  const markResolved = async (alertId: string) => {
    try {
      await updateDoc(doc(db, 'alerts', alertId), {
        status: 'resolved',
        resolvedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `alerts/${alertId}`);
    }
  };

  const filtered = alerts.filter((a) => {
    if (filter === 'open') return !['resolved', 'closed'].includes(a.status);
    if (filter === 'resolved') return ['resolved', 'closed'].includes(a.status);
    return true;
  });

  return (
    <DashboardLayout title="Vehicle Alerts" breadcrumb="Dashboard / Alerts">
      <div className="space-y-6">
        <div className="flex items-center gap-1 rounded-xl bg-slate-200/70 p-1 w-fit">
          {(['all', 'open', 'resolved'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              className={`rounded-lg px-4 py-1.5 text-xs font-semibold capitalize transition-colors ${
                filter === tab
                  ? 'bg-white text-[#0B1D33] shadow-sm'
                  : 'text-[#64748B] hover:text-[#0B1D33]'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>

        {filtered.length === 0 ? (
          <div className="rounded-2xl border border-[#E2E8F0] bg-white p-10 text-center text-sm text-[#64748B]">
            No alerts matching this filter.
          </div>
        ) : (
          <div className="space-y-3">
            {filtered.map((a) => (
              <div
                key={a.alertId}
                className="flex flex-col justify-between gap-4 rounded-2xl border border-[#E2E8F0] bg-white p-5 sm:flex-row sm:items-center"
              >
                <div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#64748B]">
                    <span className="font-mono-tabular font-bold text-[#0B1D33]">
                      {a.visitorReference || a.alertId}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{a.vehicleLabel || a.vehicleId}</span>
                    <span aria-hidden="true">·</span>
                    <span className="capitalize font-semibold text-[#168B8B]">
                      {a.urgency}
                    </span>
                  </div>
                  <p className="mt-1 font-display text-base font-bold text-[#0B1D33]">
                    {a.issueCategory}
                  </p>
                  {a.message && (
                    <p className="mt-1 text-sm text-[#64748B]">{a.message}</p>
                  )}
                  {(a.gateNumber || a.parkingSlot || a.locationDescription) && (
                    <p className="mt-1 text-xs text-[#64748B]">
                      {[a.gateNumber, a.parkingSlot, a.locationDescription]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {a.conversationId && isEnabled('anonymousChat') && (
                    <Link
                      to={`/dashboard/messages?conversationId=${encodeURIComponent(a.conversationId)}`}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[#E2E8F0] bg-[#F5F7FA] px-3.5 py-2 text-xs font-bold text-[#0B1D33] hover:bg-slate-200"
                    >
                      <MessageSquare className="h-3.5 w-3.5 text-[#168B8B]" />
                      Open Chat
                    </Link>
                  )}
                  {!['resolved', 'closed'].includes(a.status) ? (
                    <button
                      type="button"
                      onClick={() => void markResolved(a.alertId)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#0B1D33] px-4 py-2 text-xs font-bold text-white"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Mark Resolved
                    </button>
                  ) : (
                    <span className="text-xs font-semibold text-emerald-700">Resolved</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </DashboardLayout>
  );
}

export function MessagesPage() {
  const { firebaseUser } = useAuth();
  const { markConversationRead, setActiveConversationId } = useNotifications();
  const [searchParams] = useSearchParams();
  const targetConversationId = searchParams.get('conversationId');
  const [conversations, setConversations] = useState<ConversationRecord[]>([]);
  const [selected, setSelected] = useState<ConversationRecord | null>(null);
  const [messages, setMessages] = useState<MessageRecord[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!firebaseUser) return;
    const unsub = onSnapshot(
      query(collection(db, 'conversations'), where('ownerId', '==', firebaseUser.uid)),
      (snap) => {
        const list = snap.docs.map((d) => d.data() as ConversationRecord);
        list.sort((a, b) => toEpochMillis(b.updatedAt) - toEpochMillis(a.updatedAt));
        setConversations(list);
        setSelected((prev) => {
          if (targetConversationId) {
            const match = list.find((c) => c.conversationId === targetConversationId);
            if (match) return match;
          }
          if (prev) {
            const updatedPrev = list.find((c) => c.conversationId === prev.conversationId);
            if (updatedPrev) return updatedPrev;
          }
          return list.length > 0 ? list[0] : null;
        });
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'conversations')
    );
    return () => unsub();
  }, [firebaseUser, targetConversationId]);

  useEffect(() => {
    const convId = selected?.conversationId || null;
    setActiveConversationId(convId);
    if (convId) {
      markConversationRead(convId);
    }
    return () => {
      setActiveConversationId(null);
    };
  }, [selected?.conversationId, markConversationRead, setActiveConversationId]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, selected?.conversationId]);

  useEffect(() => {
    if (!selected?.visitorTokenHash) {
      setMessages([]);
      return;
    }
    const unsub = onSnapshot(
      collection(db, 'publicConversations', selected.visitorTokenHash, 'messages'),
      (snap) => {
        const list = snap.docs.map((d) => d.data() as MessageRecord);
        list.sort((a, b) => toEpochMillis(a.createdAt) - toEpochMillis(b.createdAt));
        setMessages(list);
      },
      (err) =>
        handleFirestoreError(
          err,
          OperationType.LIST,
          `publicConversations/${selected.visitorTokenHash}/messages`
        )
    );
    return () => unsub();
  }, [selected?.visitorTokenHash]);

  const sendReply = async (text: string) => {
    if (!selected || !text.trim()) return;
    setSending(true);
    const msgId = `msg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    try {
      await setDoc(
        doc(db, 'publicConversations', selected.visitorTokenHash, 'messages', msgId),
        {
          messageId: msgId,
          conversationId: selected.conversationId,
          senderType: 'owner',
          message: text.trim(),
          deliveryStatus: 'sent',
          createdAt: serverTimestamp(),
        }
      );
      await updateDoc(doc(db, 'conversations', selected.conversationId), {
        status: 'waiting_for_visitor',
        updatedAt: serverTimestamp(),
      });
      await updateDoc(doc(db, 'publicConversations', selected.visitorTokenHash), {
        status: 'waiting_for_visitor',
        updatedAt: serverTimestamp(),
      });
      setDraft('');
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'publicConversations/messages');
    } finally {
      setSending(false);
    }
  };

  const resolveConversation = async () => {
    if (!selected) return;
    try {
      await updateDoc(doc(db, 'conversations', selected.conversationId), {
        status: 'resolved',
        updatedAt: serverTimestamp(),
      });
      await updateDoc(doc(db, 'publicConversations', selected.visitorTokenHash), {
        status: 'resolved',
        updatedAt: serverTimestamp(),
      });
      await updateDoc(doc(db, 'alerts', selected.alertId), {
        status: 'resolved',
        resolvedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `conversations/${selected.conversationId}`);
    }
  };

  return (
    <DashboardLayout title="Anonymous Inbox" breadcrumb="Dashboard / Messages">
      <FeatureGate
        flag="anonymousChat"
        title="Anonymous Inbox"
        description="Two-way anonymous messaging between QR visitors and vehicle owners is currently turned off by your administrator."
      >
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="rounded-2xl border border-[#E2E8F0] bg-white overflow-hidden lg:col-span-4">
          <div className="border-b border-[#E2E8F0] px-4 py-3 font-display text-sm font-bold">
            Conversations ({conversations.length})
          </div>
          {conversations.length === 0 ? (
            <div className="p-6 text-center text-xs text-[#64748B]">
              No anonymous conversations yet.
            </div>
          ) : (
            <div className="divide-y divide-[#E2E8F0]">
              {conversations.map((c) => (
                <button
                  key={c.conversationId}
                  type="button"
                  onClick={() => setSelected(c)}
                  className={`w-full p-4 text-left transition-colors hover:bg-[#F5F7FA] ${
                    selected?.conversationId === c.conversationId ? 'bg-[#FFFBEB]' : ''
                  }`}
                >
                  <p className="font-display text-sm font-bold text-[#0B1D33]">
                    {c.issueCategory || 'Parking Alert'}
                  </p>
                  <p className="mt-0.5 text-xs text-[#64748B]">
                    {c.vehicleLabel || c.vehicleId} ·{' '}
                    <span className="capitalize">{c.status.replace(/_/g, ' ')}</span>
                  </p>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex min-h-[460px] flex-col rounded-2xl border border-[#E2E8F0] bg-white lg:col-span-8">
          {!selected ? (
            <div className="flex flex-1 flex-col items-center justify-center p-8 text-center text-[#64748B]">
              <MessageSquare className="h-8 w-8" />
              <p className="mt-2 text-sm">Select a conversation to reply anonymously.</p>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between border-b border-[#E2E8F0] px-5 py-3.5">
                <div>
                  <p className="font-display text-sm font-bold text-[#0B1D33]">
                    {selected.issueCategory} · {selected.vehicleLabel}
                  </p>
                  <p className="text-xs text-[#64748B]">
                    Visitor identity stays anonymous; your mobile number is hidden.
                  </p>
                </div>
                {selected.status !== 'resolved' && (
                  <button
                    type="button"
                    onClick={() => void resolveConversation()}
                    className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-bold text-white"
                  >
                    Mark Resolved
                  </button>
                )}
              </div>

              <div className="flex-1 space-y-3 overflow-y-auto p-5">
                {messages.map((m) => {
                  const isOwner = m.senderType === 'owner';
                  return (
                    <div
                      key={m.messageId}
                      className={`flex flex-col ${isOwner ? 'items-end' : 'items-start'}`}
                    >
                      <span className="mb-1 text-[10px] font-semibold uppercase text-[#64748B]">
                        {isOwner ? 'You (Owner)' : 'Visitor'}
                      </span>
                      <div
                        className={`max-w-[80%] rounded-2xl px-4 py-2.5 text-sm ${
                          isOwner
                            ? 'bg-[#0B1D33] text-white'
                            : 'border border-[#E2E8F0] bg-[#F5F7FA] text-[#0B1D33]'
                        }`}
                      >
                        {m.message}
                      </div>
                    </div>
                  );
                })}
                <div ref={messagesEndRef} />
              </div>

              <div className="border-t border-[#E2E8F0] p-4 space-y-3">
                <div className="flex flex-wrap gap-1.5">
                  {SUGGESTED_REPLIES.map((reply) => (
                    <button
                      key={reply}
                      type="button"
                      onClick={() => void sendReply(reply)}
                      className="rounded-lg border border-[#E2E8F0] bg-[#F5F7FA] px-2.5 py-1 text-xs font-medium text-[#0B1D33] hover:bg-slate-200"
                    >
                      {reply}
                    </button>
                  ))}
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void sendReply(draft);
                  }}
                  className="flex gap-2"
                >
                  <input
                    type="text"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    placeholder="Type a private reply to the visitor..."
                    className="flex-1 rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm"
                  />
                  <button
                    type="submit"
                    disabled={sending || !draft.trim()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#FFC900] px-4 py-2.5 text-xs font-bold text-[#0B1D33]"
                  >
                    <Send className="h-3.5 w-3.5" />
                    Reply
                  </button>
                </form>
              </div>
            </>
          )}
        </div>
      </div>
      </FeatureGate>
    </DashboardLayout>
  );
}
