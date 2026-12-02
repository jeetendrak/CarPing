import type { ConversationStatus } from '../repositories/messageRepository.ts';

export type AlertProjectionStatus = 'new' | 'acknowledged' | 'in_progress' | 'resolved' | 'closed';

/**
 * Alert status is a coarse unresolved/resolved projection, not an authorization source.
 * Conversation status remains authoritative. All message-active states remain `new`
 * to preserve the existing alert workflow; only terminal states map to its existing
 * resolved/closed values. No new lifecycle states are introduced.
 */
export function projectConversationStatusToAlert(
  status: ConversationStatus,
): AlertProjectionStatus {
  switch (status) {
    case 'new':
    case 'active':
    case 'waiting_for_owner':
    case 'waiting_for_visitor':
      return 'new';
    case 'resolved':
      return 'resolved';
    case 'closed':
    case 'expired':
    case 'suspended':
      return 'closed';
    default:
      throw new Error('INVALID_CONVERSATION_STATUS');
  }
}
