import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  collection,
  query,
  where,
  onSnapshot,
  doc,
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
import { apiFetch, isJsonResponse, parseJsonResponse } from '../../services/apiClient.ts';
import { createMessageIdempotencyKey } from '../../services/messageIdempotency.ts';
import {
  fetchOwnerConversations,
  getConversationInboxViewState,
  selectInboxConversation,
  type ConversationInboxItem,
} from '../../services/conversationInbox.ts';
import {
  isCurrentHistoryRequest,
  mergeConversationConflicts,
  type ConversationConflictState,
} from '../../services/messageHistoryState.ts';
import type { AlertRecord, MessageSenderType } from '../../types/index.ts';

interface MessageView {
  messageId: string;
  conversationId: string;
  senderType: MessageSenderType;
  text: string;
  createdAt?: unknown;
  legacyIdentityVerified?: false;
}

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
  const [alertActionError, setAlertActionError] = useState('');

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

  const markResolved = async (alert: AlertRecord) => {
    try {
      if (alert.conversationId) {
        if (!firebaseUser) throw new Error('Authentication required. Please sign in again.');
        const idToken = await firebaseUser.getIdToken();
        const response = await apiFetch(
          `/api/conversations/${encodeURIComponent(alert.conversationId)}/resolve`,
          { method: 'POST', headers: { Authorization: `Bearer ${idToken}` } },
        );
        if (!isJsonResponse(response)) throw new Error('Conversation service unavailable.');
        const result = await parseJsonResponse<{ error?: string }>(response);
        if (!response.ok) throw new Error(result.error || 'Unable to resolve conversation.');
      } else {
        // Legacy alert-only records have no parent conversation to project from.
        await updateDoc(doc(db, 'alerts', alert.alertId), {
          status: 'resolved',
          resolvedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      setAlertActionError('');
    } catch (err) {
      if (!alert.conversationId && err instanceof Error) {
        handleFirestoreError(err, OperationType.UPDATE, `alerts/${alert.alertId}`);
      }
      setAlertActionError(err instanceof Error ? err.message : 'Unable to resolve alert.');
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
        {alertActionError && (
          <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
            {alertActionError}
          </div>
        )}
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
                      onClick={() => void markResolved(a)}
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
  const [conversations, setConversations] = useState<ConversationInboxItem[]>([]);
  const [selected, setSelected] = useState<ConversationInboxItem | null>(null);
  const [conversationListLoading, setConversationListLoading] = useState(true);
  const [conversationListError, setConversationListError] = useState('');
  const [targetConversationMissing, setTargetConversationMissing] = useState(false);
  const conversationListLoadedRef = useRef(false);
  const [messages, setMessages] = useState<MessageView[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [messageError, setMessageError] = useState('');
  const [legacyConflictState, setLegacyConflictState] = useState<ConversationConflictState>({
    conversationId: null,
    messageIds: [],
  });
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const messageCursorRef = useRef<string | undefined>(undefined);
  const [messageCursor, setMessageCursor] = useState<string | undefined>();
  const messageCursorInitializedRef = useRef(false);
  const pendingReplyRef = useRef<{ text: string; key: string } | null>(null);
  const historyGenerationRef = useRef(0);
  const selectedConversationIdRef = useRef(selected?.conversationId || null);
  selectedConversationIdRef.current = selected?.conversationId || null;

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      if (!firebaseUser) {
        if (active) {
          setConversationListLoading(false);
          setConversationListError('Sign in to load anonymous conversations.');
        }
        return;
      }
      if (!conversationListLoadedRef.current && active) setConversationListLoading(true);
      try {
        const list = await fetchOwnerConversations(firebaseUser, {
          request: apiFetch,
          isJsonResponse,
          parseJsonResponse,
        });
        if (!active) return;
        conversationListLoadedRef.current = true;
        setConversations(list);
        setConversationListError('');
        const selection = selectInboxConversation({
          conversations: list,
          targetConversationId,
          previousConversationId: selectedConversationIdRef.current,
        });
        setTargetConversationMissing(selection.targetMissing);
        setSelected(selection.selected);
      } catch (error) {
        if (active) {
          setConversationListError(error instanceof Error ? error.message : 'Unable to load conversations.');
        }
      } finally {
        if (active) setConversationListLoading(false);
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [firebaseUser, targetConversationId]);

  const conversationListState = getConversationInboxViewState({
    loading: conversationListLoading,
    error: conversationListError,
    count: conversations.length,
  });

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

  const loadConversationMessages = useCallback(async (
    cursor?: string,
    loadingOlder = false,
    requestGeneration = historyGenerationRef.current,
  ) => {
    const requestConversationId = selected?.conversationId;
    if (!firebaseUser || !requestConversationId) return;
    const requestIsCurrent = () => isCurrentHistoryRequest({
      requestConversationId,
      selectedConversationId: selectedConversationIdRef.current,
      requestGeneration,
      currentGeneration: historyGenerationRef.current,
    });
    try {
      const idToken = await firebaseUser.getIdToken();
      const queryString = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
      const response = await apiFetch(
        `/api/conversations/${encodeURIComponent(requestConversationId)}/messages${queryString}`,
        { headers: { Authorization: `Bearer ${idToken}` } },
      );
      if (!isJsonResponse(response)) throw new Error('Message service unavailable. Retry to refresh history.');
      const data = await parseJsonResponse<{
        messages?: MessageView[]; nextCursor?: string; legacyConflicts?: string[]; error?: string;
      }>(response);
      if (!response.ok) throw new Error(data.error || 'Unable to load messages.');
      if (!requestIsCurrent()) return;
      const incoming = data.messages || [];
      setMessages((previous) => {
        const merged = new Map(previous.map((message) => [message.messageId, message]));
        incoming.forEach((message) => merged.set(message.messageId, message));
        return [...merged.values()].sort((a, b) => toEpochMillis(a.createdAt) - toEpochMillis(b.createdAt));
      });
      if (loadingOlder || !messageCursorInitializedRef.current) {
        messageCursorRef.current = data.nextCursor;
        setMessageCursor(data.nextCursor);
        messageCursorInitializedRef.current = true;
      }
      setLegacyConflictState((previous) => mergeConversationConflicts(
        previous,
        requestConversationId,
        data.legacyConflicts || [],
      ));
    } catch (error) {
      if (requestIsCurrent()) throw error;
    }
  }, [firebaseUser, selected?.conversationId]);

  useEffect(() => {
    const selectedConversationId = selected?.conversationId || null;
    const generation = historyGenerationRef.current + 1;
    historyGenerationRef.current = generation;
    setMessages([]);
    setLegacyConflictState({ conversationId: selectedConversationId, messageIds: [] });
    messageCursorRef.current = undefined;
    messageCursorInitializedRef.current = false;
    setMessageCursor(undefined);
    setMessageError('');
    if (!selectedConversationId) {
      return () => {
        if (historyGenerationRef.current === generation) historyGenerationRef.current += 1;
      };
    }
    const refresh = () => void loadConversationMessages(undefined, false, generation).catch((error: unknown) => {
      if (isCurrentHistoryRequest({
        requestConversationId: selectedConversationId,
        selectedConversationId: selectedConversationIdRef.current,
        requestGeneration: generation,
        currentGeneration: historyGenerationRef.current,
      })) setMessageError(error instanceof Error ? error.message : 'Unable to load messages.');
    });
    refresh();
    const timer = setInterval(refresh, 5000);
    return () => {
      clearInterval(timer);
      if (historyGenerationRef.current === generation) historyGenerationRef.current += 1;
    };
  }, [selected?.conversationId, loadConversationMessages]);

  const sendReply = async (text: string) => {
    if (!selected || !text.trim()) return;
    setSending(true);
    setMessageError('');
    try {
      const normalizedText = text.trim();
      const attempt = pendingReplyRef.current?.text === normalizedText
        ? pendingReplyRef.current
        : { text: normalizedText, key: createMessageIdempotencyKey() };
      pendingReplyRef.current = attempt;
      const idToken = await firebaseUser?.getIdToken();
      if (!idToken) throw new Error('Authentication required. Please sign in again.');
      const response = await apiFetch(
        `/api/conversations/${encodeURIComponent(selected.conversationId)}/messages`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: normalizedText, idempotencyKey: attempt.key }),
        },
      );
      if (!isJsonResponse(response)) throw new Error('Message service could not confirm delivery. Retry safely.');
      const result = await parseJsonResponse<{ error?: string }>(response);
      if (!response.ok) throw new Error(result.error || 'Unable to send reply.');
      pendingReplyRef.current = null;
      setDraft('');
      await loadConversationMessages();
    } catch (error) {
      setMessageError(error instanceof Error ? error.message : 'Unable to send reply.');
    } finally {
      setSending(false);
    }
  };

  const resolveConversation = async () => {
    if (!selected || !firebaseUser) return;
    try {
      const idToken = await firebaseUser.getIdToken();
      const response = await apiFetch(
        `/api/conversations/${encodeURIComponent(selected.conversationId)}/resolve`,
        { method: 'POST', headers: { Authorization: `Bearer ${idToken}` } },
      );
      if (!isJsonResponse(response)) throw new Error('Conversation service unavailable.');
      const result = await parseJsonResponse<{ error?: string }>(response);
      if (!response.ok) throw new Error(result.error || 'Unable to resolve conversation.');
      setSelected({ ...selected, status: 'resolved' });
    } catch (error) {
      setMessageError(error instanceof Error ? error.message : 'Unable to resolve conversation.');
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
          {conversationListState === 'loading' && conversations.length === 0 ? (
            <div className="p-6 text-center text-xs text-[#64748B]" role="status">
              Loading conversations...
            </div>
          ) : conversationListState === 'error' && conversations.length === 0 ? (
            <div className="p-6 text-center text-xs text-red-700" role="alert">
              Unable to load conversations. {conversationListError}
            </div>
          ) : conversationListState === 'empty' ? (
            <div className="p-6 text-center text-xs text-[#64748B]">
              No anonymous conversations yet.
            </div>
          ) : (
            <div className="divide-y divide-[#E2E8F0]">
              {conversationListError && (
                <div className="p-3 text-xs text-red-700" role="alert">
                  Refresh failed. Showing the last loaded conversations. {conversationListError}
                </div>
              )}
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
                    {c.vehicleLabel || 'Vehicle'} ·{' '}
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
              {targetConversationMissing ? (
                <p className="mt-2 text-sm" role="alert">
                  The requested conversation is not available in your inbox. It may have been removed or belong to another owner.
                </p>
              ) : (
                <p className="mt-2 text-sm">Select a conversation to reply anonymously.</p>
              )}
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

              {messageCursor && (
                <button
                  type="button"
                  onClick={() => {
                    const requestConversationId = selected.conversationId;
                    const requestGeneration = historyGenerationRef.current;
                    void loadConversationMessages(messageCursorRef.current, true, requestGeneration)
                      .catch((error: unknown) => {
                        if (isCurrentHistoryRequest({
                          requestConversationId,
                          selectedConversationId: selectedConversationIdRef.current,
                          requestGeneration,
                          currentGeneration: historyGenerationRef.current,
                        })) setMessageError(error instanceof Error ? error.message : 'Unable to load earlier messages.');
                      });
                  }}
                  className="mx-auto mt-3 block rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-semibold text-[#475569]"
                >
                  Load earlier messages
                </button>
              )}
              {messageError && (
                <div className="mx-4 mt-3 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-800">
                  {messageError}
                </div>
              )}
              {legacyConflictState.conversationId === selected.conversationId &&
                legacyConflictState.messageIds.length > 0 && (
                <div className="mx-4 mt-3 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
                  {legacyConflictState.messageIds.length} conflicting legacy message copy/copies were preserved and flagged for manual review.
                </div>
              )}
              <div className="flex-1 space-y-3 overflow-y-auto p-5">
                {messages.map((m) => {
                  const isOwner = m.senderType === 'owner';
                  return (
                    <div
                      key={m.messageId}
                      className={`flex flex-col ${isOwner ? 'items-end' : 'items-start'}`}
                    >
                      <span className="mb-1 text-[10px] font-semibold uppercase text-[#64748B]">
                        {isOwner
                          ? m.legacyIdentityVerified === false
                            ? 'Unverified historical owner message'
                            : 'You (Owner)'
                          : m.senderType === 'visitor' ? 'Visitor' : 'CarPing'}
                      </span>
                      <div
                        className={`max-w-[80%] rounded-2xl px-4 py-2.5 text-sm ${
                          isOwner
                            ? 'bg-[#0B1D33] text-white'
                            : 'border border-[#E2E8F0] bg-[#F5F7FA] text-[#0B1D33]'
                        }`}
                      >
                        {m.text}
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
