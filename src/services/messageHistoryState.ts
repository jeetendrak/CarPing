export interface MessageIdentity {
  messageId: string;
  senderType: 'visitor' | 'owner' | 'system';
  createdAt?: unknown;
}

export type MessageSnapshotKind = 'initial' | 'older' | 'live';

export interface MessageSnapshotState<T extends MessageIdentity> {
  knownIds: ReadonlySet<string>;
  baselineEstablished: boolean;
  newOwnerMessages: T[];
}

export interface VisitorConversationResetState<TConversation, TMessage> {
  conversation: TConversation | null;
  messages: TMessage[];
  nextCursor: string | undefined;
  error: string;
  loading: boolean;
}

export function createVisitorConversationResetState<TConversation, TMessage>(): VisitorConversationResetState<TConversation, TMessage> {
  return {
    conversation: null,
    messages: [],
    nextCursor: undefined,
    error: '',
    loading: true,
  };
}

export function isVisitorConversationStateCurrent(
  stateToken: string | null,
  selectedToken: string | null,
): boolean {
  return Boolean(selectedToken) && stateToken === selectedToken;
}

function messageEpochMillis(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (!value || typeof value !== 'object') return null;
  const timestamp = value as {
    seconds?: unknown;
    nanoseconds?: unknown;
    _seconds?: unknown;
    _nanoseconds?: unknown;
    toMillis?: unknown;
  };
  if (typeof timestamp.toMillis === 'function') {
    try {
      const millis = (timestamp.toMillis as () => number)();
      return Number.isFinite(millis) ? millis : null;
    } catch {
      return null;
    }
  }
  const seconds = typeof timestamp.seconds === 'number' ? timestamp.seconds : timestamp._seconds;
  const nanoseconds = typeof timestamp.nanoseconds === 'number'
    ? timestamp.nanoseconds
    : timestamp._nanoseconds;
  if (typeof seconds === 'number' && Number.isFinite(seconds)) {
    const nanos = typeof nanoseconds === 'number' && Number.isFinite(nanoseconds)
      ? nanoseconds
      : 0;
    return seconds * 1000 + Math.floor(nanos / 1_000_000);
  }
  return null;
}

/** Tracks live notifications separately from initial and paginated history. */
export function trackMessageSnapshot<T extends MessageIdentity>(
  knownIds: ReadonlySet<string>,
  baselineEstablished: boolean,
  incoming: readonly T[],
  kind: MessageSnapshotKind,
  initialHistoryStartedAt?: number,
): MessageSnapshotState<T> {
  const nextKnownIds = new Set(knownIds);
  const newOwnerMessages: T[] = [];

  for (const message of incoming) {
    const isUnseen = !nextKnownIds.has(message.messageId);
    const arrivedDuringInitialLoad = initialHistoryStartedAt !== undefined &&
      (kind === 'initial' || (kind === 'live' && !baselineEstablished)) &&
      (messageEpochMillis(message.createdAt) ?? Number.NEGATIVE_INFINITY) >= initialHistoryStartedAt;
    const isLiveOwnerMessage = kind === 'live' && baselineEstablished;
    if (isUnseen && message.senderType === 'owner' &&
      (isLiveOwnerMessage || arrivedDuringInitialLoad)) {
      newOwnerMessages.push(message);
    }
    nextKnownIds.add(message.messageId);
  }

  return {
    knownIds: nextKnownIds,
    baselineEstablished: baselineEstablished || kind === 'initial' || kind === 'live',
    newOwnerMessages,
  };
}

export function resetMessageSnapshotState(): { knownIds: Set<string>; baselineEstablished: false } {
  return { knownIds: new Set<string>(), baselineEstablished: false };
}

export interface ConversationConflictState {
  conversationId: string | null;
  messageIds: string[];
}

export function mergeConversationConflicts(
  state: ConversationConflictState,
  conversationId: string,
  incomingIds: readonly string[],
): ConversationConflictState {
  const priorIds = state.conversationId === conversationId ? state.messageIds : [];
  return {
    conversationId,
    messageIds: [...new Set([...priorIds, ...incomingIds])],
  };
}

export function isCurrentHistoryRequest(params: {
  requestConversationId: string;
  selectedConversationId: string | null;
  requestGeneration: number;
  currentGeneration: number;
}): boolean {
  return params.requestConversationId === params.selectedConversationId &&
    params.requestGeneration === params.currentGeneration;
}
