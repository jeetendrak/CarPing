import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  consumeRestorationEventReference,
  exchangeVisitorRestoration,
  fetchVisitorRestorationHistory,
  type RestorationHistory,
  type RestorationMessage,
} from '../../services/visitorConversationRestoration.ts';
import {
  getExistingVisitorPushSubscription,
  isVisitorPushAvailable,
} from '../../services/visitorPush.ts';

type ViewState = 'loading' | 'ready' | 'error';

export function VisitorConversationRestorePage() {
  const [state, setState] = useState<ViewState>('loading');
  const [error, setError] = useState('');
  const [grant, setGrant] = useState<string | null>(null);
  const [history, setHistory] = useState<RestorationHistory | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const consumedEventRef = useRef<{
    eventReference: string | null;
    error: 'missing' | 'invalid' | null;
  } | null>(null);
  const restorationPromiseRef = useRef<Promise<{
    grant: string;
    history: RestorationHistory;
  }> | null>(null);

  useEffect(() => {
    let active = true;
    if (!consumedEventRef.current) {
      consumedEventRef.current = consumeRestorationEventReference({
        hash: window.location.hash,
        pathname: window.location.pathname,
        search: window.location.search,
        history: window.history,
      });
    }
    const consumed = consumedEventRef.current;
    if (!restorationPromiseRef.current) {
      restorationPromiseRef.current = (async () => {
      if (consumed.error || !consumed.eventReference) {
        throw new Error(consumed.error === 'missing'
          ? 'This notification link is incomplete. Open a recent CarPing notification again.'
          : 'This notification link is invalid or expired. Return to your original QR conversation.');
      }
      if (!isVisitorPushAvailable()) {
        throw new Error('This browser does not support CarPing push restoration. Open the original QR conversation in a supported browser.');
      }
      if (Notification.permission === 'denied') {
        throw new Error('Notifications are blocked in this browser. Allow them in browser settings, then open a recent CarPing notification again.');
      }
      const subscription = await getExistingVisitorPushSubscription();
      if (!subscription) {
        throw new Error('This browser has no saved notification subscription. Reopen the original QR conversation on the device where you enabled notifications.');
      }
      const exchanged = await exchangeVisitorRestoration(consumed.eventReference, subscription);
      const page = await fetchVisitorRestorationHistory(exchanged.grant);
      return { grant: exchanged.grant, history: { ...page, messages: [...page.messages].reverse() } };
      })();
    }
    void restorationPromiseRef.current.then((result) => {
      if (!active) return;
      setGrant(result.grant);
      setHistory(result.history);
      setState('ready');
    }).catch((restoreError: unknown) => {
      if (!active) return;
      setError(restoreError instanceof Error
        ? restoreError.message
        : 'Conversation restoration is unavailable. Reopen the original QR conversation.');
      setState('error');
    });
    return () => { active = false; };
  }, []);

  const loadOlder = async () => {
    if (!grant || !history?.nextCursor || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const page = await fetchVisitorRestorationHistory(grant, history.nextCursor);
      setHistory((current) => current ? {
        ...page,
        messages: [...page.messages].reverse().concat(current.messages),
      } : page);
    } catch {
      setError('Earlier conversation history could not be loaded. Try again.');
    } finally {
      setLoadingOlder(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F5F7FA] text-[#0B1D33]">
      <header className="border-b border-[#E2E8F0] bg-[#0B1D33] text-white">
        <div className="mx-auto flex h-14 max-w-2xl items-center px-4">
          <Link to="/" className="font-display text-lg font-extrabold">Car<span className="text-[#FFC900]">Ping</span></Link>
        </div>
      </header>
      <main className="mx-auto max-w-2xl px-4 py-6">
        {state === 'loading' && (
          <div role="status" className="rounded-2xl bg-white p-6 text-sm text-[#475569]">Restoring your conversation…</div>
        )}
        {state === 'error' && (
          <section className="rounded-2xl border border-amber-200 bg-white p-6">
            <h1 className="text-lg font-bold">Conversation unavailable</h1>
            <p role="alert" className="mt-2 text-sm text-[#475569]">{error}</p>
            <p className="mt-3 text-xs text-[#64748B]">Your saved QR conversation link continues to work when available.</p>
            <Link to="/" className="mt-4 inline-block rounded-lg bg-[#FFC900] px-4 py-2 text-sm font-bold">Return to CarPing</Link>
          </section>
        )}
        {state === 'ready' && history && (
          <section className="rounded-2xl border border-[#E2E8F0] bg-white p-5">
            <h1 className="text-lg font-bold">Conversation history</h1>
            <p className="mt-1 text-xs text-[#64748B]">
              {history.conversation.vehicleLabel || 'Vehicle Owner'}
              {history.conversation.issueCategory ? ` · ${history.conversation.issueCategory}` : ''}
              {' · '}{history.conversation.status.replace(/_/g, ' ')}
            </p>
            {history.nextCursor && (
              <button type="button" onClick={() => void loadOlder()} disabled={loadingOlder}
                className="mt-4 rounded-lg border border-[#CBD5E1] px-3 py-2 text-xs font-semibold disabled:opacity-50">
                {loadingOlder ? 'Loading…' : 'Load earlier messages'}
              </button>
            )}
            <div aria-label="Restored conversation messages" className="mt-5 space-y-3">
              {history.messages.map((message: RestorationMessage) => (
                <div key={message.messageId} className={`flex flex-col ${message.senderType === 'visitor' ? 'items-end' : 'items-start'}`}>
                  <span className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-[#64748B]">
                    {message.senderType === 'visitor' ? 'You (Visitor)' : message.senderType === 'system' ? 'CarPing' : message.legacyIdentityVerified === false ? 'Unverified historical owner message' : 'Vehicle Owner'}
                  </span>
                  <div className={`max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-4 py-2.5 text-sm ${message.senderType === 'visitor' ? 'bg-[#0B1D33] text-white' : 'border border-[#E2E8F0] text-[#0B1D33]'}`}>
                    {message.text}
                  </div>
                </div>
              ))}
            </div>
            {error && <p role="alert" className="mt-3 text-xs text-red-700">{error}</p>}
            <p className="mt-5 border-t border-[#E2E8F0] pt-3 text-xs text-[#64748B]">
              This restored view is read-only. Use your original QR conversation link to send a reply.
            </p>
          </section>
        )}
      </main>
    </div>
  );
}
