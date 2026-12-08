/** Normalize plausible Indian or E.164 phone numbers without asserting ownership. */
export function normalizeContactNumber(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const input = value.trim();
  if (!input) return '';
  if (!/^[+\d\s().-]+$/.test(input) || (input.match(/\+/g) || []).length > 1 ||
    (input.includes('+') && !input.startsWith('+'))) return null;

  let digits = input.replace(/\D/g, '');
  if (!input.startsWith('+')) {
    if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
    if (digits.length === 10 && /^[6-9]/.test(digits)) return `+91${digits}`;
    if (digits.length === 12 && digits.startsWith('91') && /^[6-9]/.test(digits.slice(2))) {
      return `+${digits}`;
    }
    return null;
  }

  if (digits.length < 8 || digits.length > 15 || digits.startsWith('0')) return null;
  if (digits.startsWith('91') && digits.length === 12 && !/^[6-9]/.test(digits.slice(2))) return null;
  return `+${digits}`;
}

export function isUsableContactNumber(value: unknown): boolean {
  const normalized = normalizeContactNumber(value);
  return Boolean(normalized && normalized.length > 0);
}

/** True when WhatsApp was blank or only mirrored the previous primary mobile. */
export function shouldSyncMirroredWhatsApp(previousPhone: unknown, whatsappNumber: unknown): boolean {
  const oldPhone = normalizeContactNumber(previousPhone);
  const oldWhatsApp = normalizeContactNumber(whatsappNumber);
  const whatsappIsBlank = typeof whatsappNumber !== 'string' || whatsappNumber.trim() === '';
  return whatsappIsBlank ||
    (oldPhone !== null && oldWhatsApp !== null && oldPhone === oldWhatsApp);
}

export interface ContactNumberUpdate {
  phone?: string;
  whatsappNumber?: string;
  phoneVerificationStatus?: 'unverified';
  whatsappVerificationStatus?: 'unverified';
}

/** Prepare a profile patch and invalidate verification only when a number changes. */
export function prepareContactNumberUpdate(params: {
  previousPhone?: unknown;
  previousWhatsAppNumber?: unknown;
  phone?: unknown;
  whatsappNumber?: unknown;
}): ContactNumberUpdate | null {
  const result: ContactNumberUpdate = {};
  const oldPhone = normalizeContactNumber(params.previousPhone);
  const oldWhatsApp = normalizeContactNumber(params.previousWhatsAppNumber);
  let nextPhone = oldPhone;

  if (params.phone !== undefined) {
    const normalized = normalizeContactNumber(params.phone);
    if (normalized === null) return null;
    nextPhone = normalized;
    result.phone = normalized;
    if (normalized !== oldPhone) result.phoneVerificationStatus = 'unverified';
  }

  if (params.whatsappNumber !== undefined) {
    const normalized = normalizeContactNumber(params.whatsappNumber);
    if (normalized === null) return null;
    result.whatsappNumber = normalized;
    if (normalized !== oldWhatsApp) result.whatsappVerificationStatus = 'unverified';
  } else if (params.phone !== undefined && shouldSyncMirroredWhatsApp(params.previousPhone, params.previousWhatsAppNumber)) {
    result.whatsappNumber = nextPhone || '';
    if (result.whatsappNumber !== oldWhatsApp) result.whatsappVerificationStatus = 'unverified';
  }

  return result;
}
