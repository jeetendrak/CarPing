/** Removes bearer capabilities and query values from request targets before logging. */
export function safeRequestRoute(requestTarget: string): string {
  const rawPath = requestTarget.split(/[?#]/, 1)[0] || '/';
  return rawPath.replace(/(^|\/)(conversation|scan)\/[^/]+/gi, '$1$2/:redacted');
}

/** Error messages and stacks can contain request data, provider details or credentials. */
export function safeErrorSummary(error: unknown): { name: string; code?: string } {
  if (!error || typeof error !== 'object') return { name: 'UnknownError' };
  const record = error as { name?: unknown; code?: unknown };
  const name = typeof record.name === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(record.name)
    ? record.name
    : 'Error';
  const code = typeof record.code === 'string' && /^[A-Z0-9_-]{1,40}$/.test(record.code)
    ? record.code
    : undefined;
  return { name, ...(code ? { code } : {}) };
}
