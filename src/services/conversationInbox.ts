export interface ConversationInboxItem {
  conversationId: string;
  status: string;
  alertId?: string;
  vehicleLabel?: string;
  issueCategory?: string;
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

export async function fetchOwnerConversations(
  user: ConversationInboxUser,
  dependencies: {
    request: (path: string, init: RequestInit) => Promise<Response>;
    isJsonResponse: (response: Response) => boolean;
    parseJsonResponse: <T>(response: Response) => Promise<T>;
  },
): Promise<ConversationInboxItem[]> {
  const idToken = await user.getIdToken();
  const response = await dependencies.request('/api/conversations', {
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (!dependencies.isJsonResponse(response)) {
    throw new Error('Conversation service unavailable.');
  }
  const data = await dependencies.parseJsonResponse<{
    conversations?: ConversationInboxItem[];
    error?: string;
  }>(response);
  if (!response.ok) throw new Error(data.error || 'Unable to load conversations.');
  return Array.isArray(data.conversations) ? data.conversations : [];
}
