export interface ConversationInboxItem {
  conversationId: string;
  status: string;
  alertId?: string;
  vehicleLabel?: string;
  issueCategory?: string;
  lastMessage?: {
    messageId: string;
    senderType: 'visitor' | 'owner';
    text: string;
  };
}

export interface OwnerVisitorMessageEvent {
  messageId: string;
  conversationId: string;
  senderType: 'visitor';
  text: string;
  alertId?: string;
  vehicleLabel?: string;
  issueCategory?: string;
}

export interface OwnerConversationSnapshot {
  conversations: ConversationInboxItem[];
  messageDelta: {
    messages: OwnerVisitorMessageEvent[];
    cursor: string;
    hasMore: boolean;
    reset: boolean;
  };
}

export interface ConversationInboxUser {
  getIdToken: () => Promise<string>;
}

export type ConversationInboxViewState = 'loading' | 'error' | 'empty' | 'ready';

export function getConversationInboxViewState(params: {
  loading: boolean;
  error: string;
  count: number;
}): ConversationInboxViewState {
  if (params.loading) return 'loading';
  if (params.error) return 'error';
  return params.count > 0 ? 'ready' : 'empty';
}

export function selectInboxConversation(params: {
  conversations: ConversationInboxItem[];
  targetConversationId: string | null;
  previousConversationId: string | null;
}): { selected: ConversationInboxItem | null; targetMissing: boolean } {
  const { conversations, targetConversationId, previousConversationId } = params;
  if (targetConversationId) {
    const target = conversations.find((item) => item.conversationId === targetConversationId);
    return { selected: target || null, targetMissing: !target };
  }
  const previous = previousConversationId
    ? conversations.find((item) => item.conversationId === previousConversationId)
    : undefined;
  return { selected: previous || conversations[0] || null, targetMissing: false };
}

export async function fetchOwnerConversationSnapshot(
  user: ConversationInboxUser,
  dependencies: {
    request: (path: string, init: RequestInit) => Promise<Response>;
    isJsonResponse: (response: Response) => boolean;
    parseJsonResponse: <T>(response: Response) => Promise<T>;
  },
  signal?: AbortSignal,
  cursor?: string,
): Promise<OwnerConversationSnapshot> {
  const idToken = await user.getIdToken();
  if (signal?.aborted) throw signal.reason ?? new DOMException('Request aborted.', 'AbortError');
  const query = cursor ? `?messageCursor=${encodeURIComponent(cursor)}` : '';
  const response = await dependencies.request(`/api/conversations${query}`, {
    headers: { Authorization: `Bearer ${idToken}` },
    signal,
  });
  if (!dependencies.isJsonResponse(response)) {
    throw new Error('Conversation service unavailable.');
  }
  const data = await dependencies.parseJsonResponse<{
    conversations?: ConversationInboxItem[];
    messageDelta?: OwnerConversationSnapshot['messageDelta'];
    error?: string;
  }>(response);
  if (!response.ok) throw new Error(data.error || 'Unable to load conversations.');
  if (!Array.isArray(data.conversations) || !data.messageDelta ||
    !Array.isArray(data.messageDelta.messages) || typeof data.messageDelta.cursor !== 'string' ||
    typeof data.messageDelta.hasMore !== 'boolean' || typeof data.messageDelta.reset !== 'boolean' ||
    data.messageDelta.messages.some((message) =>
      !message || message.senderType !== 'visitor' || typeof message.messageId !== 'string' ||
      typeof message.conversationId !== 'string' || typeof message.text !== 'string')) {
    throw new Error('Conversation service returned an invalid response.');
  }
  return { conversations: data.conversations, messageDelta: data.messageDelta };
}
