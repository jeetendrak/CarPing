export interface LegacyMessageCandidate {
  source: 'canonical' | 'public' | 'alert';
  record: unknown;
}

export interface LegacyMessageClassification {
  conversationId?: string;
  messageId?: string;
  classification: 'eligible' | 'duplicate' | 'manual_review';
  reason: 'single_visitor_record' | 'identical_copies' | 'conflicting_copies' |
    'untrusted_owner_identity' | 'invalid_record' | 'invalid_message_content' |
    'unsupported_sender_type' | 'single_system_record' | 'alert_source_not_message' | 'missing_timestamp';
  sources: Array<LegacyMessageCandidate['source']>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasValidTimestamp(value: unknown): boolean {
  if (value instanceof Date) return Number.isFinite(value.getTime());
  if (!isRecord(value)) return false;
  return Number.isInteger(value.seconds) && Number.isInteger(value.nanoseconds) &&
    Number(value.nanoseconds) >= 0 && Number(value.nanoseconds) < 1_000_000_000;
}

function comparableRecord(record: Record<string, unknown>): string {
  const createdAt = record.createdAt as { seconds?: unknown; nanoseconds?: unknown } | Date;
  const timestamp = createdAt instanceof Date
    ? [createdAt.getTime(), 0]
    : [(createdAt as { seconds?: unknown }).seconds, (createdAt as { nanoseconds?: unknown }).nanoseconds];
  return JSON.stringify([
    record.conversationId,
    record.messageId,
    record.senderType,
    normalizedMessageText(record),
    timestamp,
  ]);
}

function normalizedMessageText(record: Record<string, unknown>): string | null {
  const candidate = record.text ?? record.message;
  if (typeof candidate !== 'string') return null;
  const normalized = candidate.replace(/[<>]/g, '').trim();
  return normalized.length > 0 && normalized.length <= 1000 ? normalized : null;
}

/** Pure dry-run classifier for explicitly supplied exported fixtures; it performs no I/O. */
export function classifyLegacyMessageCandidates(
  candidates: LegacyMessageCandidate[],
): LegacyMessageClassification[] {
  const groups = new Map<string, LegacyMessageCandidate[]>();
  for (const candidate of candidates) {
    const record = candidate.record;
    if (!isRecord(record) || typeof record.conversationId !== 'string' || typeof record.messageId !== 'string') {
      const id = isRecord(record) && typeof record.messageId === 'string' ? record.messageId : undefined;
      groups.set(`invalid:${groups.size}:${id || ''}`, [candidate]);
      continue;
    }
    const key = `${record.conversationId}\0${record.messageId}`;
    groups.set(key, [...(groups.get(key) || []), candidate]);
  }

  return [...groups.values()].map((group) => {
    const first = group[0];
    const record = first.record;
    const sources = [...new Set(group.map((candidate) => candidate.source))];
    if (!isRecord(record) || typeof record.conversationId !== 'string' || typeof record.messageId !== 'string') {
      return { classification: 'manual_review', reason: 'invalid_record', sources };
    }
    if (sources.includes('alert')) {
      return {
        conversationId: record.conversationId,
        messageId: record.messageId,
        classification: 'manual_review',
        reason: 'alert_source_not_message',
        sources,
      };
    }
    if (group.some((candidate) => !isRecord(candidate.record) ||
      normalizedMessageText(candidate.record) === null ||
      ('schemaVersion' in candidate.record && candidate.record.schemaVersion !== 1) ||
      (candidate.record.channel !== undefined && !['web', 'whatsapp'].includes(String(candidate.record.channel))))) {
      return {
        conversationId: record.conversationId,
        messageId: record.messageId,
        classification: 'manual_review',
        reason: 'invalid_message_content',
        sources,
      };
    }
    if (group.some((candidate) => !isRecord(candidate.record) ||
      !hasValidTimestamp(candidate.record.createdAt))) {
      return {
        conversationId: record.conversationId,
        messageId: record.messageId,
        classification: 'manual_review',
        reason: 'missing_timestamp',
        sources,
      };
    }
    if (group.some((candidate) => !isRecord(candidate.record) ||
      !['visitor', 'owner', 'system'].includes(String(candidate.record.senderType)))) {
      return {
        conversationId: record.conversationId,
        messageId: record.messageId,
        classification: 'manual_review',
        reason: 'unsupported_sender_type',
        sources,
      };
    }
    const keys = new Set(group.map((candidate) => comparableRecord(candidate.record as Record<string, unknown>)));
    if (keys.size > 1) {
      return {
        conversationId: record.conversationId,
        messageId: record.messageId,
        classification: 'manual_review',
        reason: 'conflicting_copies',
        sources,
      };
    }
    if (record.senderType === 'owner') {
      return {
        conversationId: record.conversationId,
        messageId: record.messageId,
        classification: 'manual_review',
        reason: 'untrusted_owner_identity',
        sources,
      };
    }
    if (record.senderType === 'system') {
      return {
        conversationId: record.conversationId,
        messageId: record.messageId,
        classification: group.length > 1 ? 'duplicate' : 'eligible',
        reason: group.length > 1 ? 'identical_copies' : 'single_system_record',
        sources,
      };
    }
    return {
      conversationId: record.conversationId,
      messageId: record.messageId,
      classification: group.length > 1 ? 'duplicate' : 'eligible',
      reason: group.length > 1 ? 'identical_copies' : 'single_visitor_record',
      sources,
    };
  });
}
