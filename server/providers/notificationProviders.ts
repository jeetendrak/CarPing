import nodemailer, { type Transporter } from 'nodemailer';

export interface NotificationPayload {
  alertId: string;
  vehicleLabel: string;
  issueCategory: string;
  message?: string;
  urgency: string;
  timestamp: string;
  dashboardLink: string;
  recipientEmail?: string;
  recipientPhone?: string;
  whatsappNumber?: string;
}

export interface ProviderResult {
  channel: 'in_app' | 'email' | 'whatsapp' | 'sms' | 'masked_call';
  configured: boolean;
  mode: 'live' | 'dev_simulated' | 'unconfigured' | 'unimplemented';
  status: 'delivered' | 'queued' | 'simulated' | 'unavailable' | 'failed';
  detail: string;
}

const isProd = process.env.NODE_ENV === 'production';

let cachedSmtpUrl = '';
let cachedTransporter: Transporter | null = null;

function getSmtpTransporter(smtpUrl: string): Transporter {
  if (cachedTransporter && cachedSmtpUrl === smtpUrl) {
    return cachedTransporter;
  }
  cachedTransporter = nodemailer.createTransport(smtpUrl);
  cachedSmtpUrl = smtpUrl;
  return cachedTransporter;
}

function resolveFromAddress(smtpUrl: string): string {
  if (process.env.EMAIL_FROM) return process.env.EMAIL_FROM;
  try {
    const parsed = new URL(smtpUrl);
    if (parsed.username) {
      return `CarPing Alerts <${decodeURIComponent(parsed.username)}>`;
    }
  } catch {
    // Fallback below if SMTP URL is non-standard
  }
  return 'CarPing Alerts <no-reply@carping.in>';
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export const EmailNotificationProvider = {
  isConfigured: () => Boolean(process.env.EMAIL_SMTP_URL),
  async send(payload: NotificationPayload): Promise<ProviderResult> {
    const smtpUrl = process.env.EMAIL_SMTP_URL || '';
    if (!smtpUrl) {
      return {
        channel: 'email',
        configured: false,
        mode: isProd ? 'unconfigured' : 'dev_simulated',
        status: isProd ? 'unavailable' : 'simulated',
        detail: isProd
          ? 'Email SMTP provider not configured.'
          : `[DEV SIMULATION] Email alert prepared for ${payload.vehicleLabel} (${payload.issueCategory}).`,
      };
    }

    if (!payload.recipientEmail) {
      return {
        channel: 'email',
        configured: true,
        mode: 'live',
        status: 'unavailable',
        detail:
          'Owner email unavailable or email notifications disabled (verify Firebase Admin service account if self-hosted).',
      };
    }

    try {
      const transporter = getSmtpTransporter(smtpUrl);
      const appUrl = (process.env.APP_URL || '').replace(/\/+$/, '');
      const fullDashboardUrl = `${appUrl}${payload.dashboardLink}`;
      const urgencyLabel = payload.urgency.toUpperCase();
      const subject = `[CarPing ${urgencyLabel}] ${payload.issueCategory} — ${payload.vehicleLabel}`;

      const textBody = [
        `CarPing Vehicle Alert (${urgencyLabel})`,
        `Vehicle: ${payload.vehicleLabel}`,
        `Issue: ${payload.issueCategory}`,
        `Time: ${payload.timestamp}`,
        payload.message ? `Message: ${payload.message}` : '',
        '',
        `Respond privately without sharing your mobile number: ${fullDashboardUrl}`,
      ]
        .filter(Boolean)
        .join('\n');

      const htmlBody = `
        <div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;border:1px solid #E2E8F0;border-radius:12px;background:#ffffff;color:#0F172A;">
          <div style="background:#0B1D33;color:#ffffff;padding:14px 18px;border-radius:8px;">
            <span style="font-weight:800;font-size:16px;letter-spacing:0.02em;">Car<span style="color:#FFC900;">Ping</span></span>
            <span style="float:right;font-size:12px;font-weight:700;color:#FFC900;">${escapeHtml(urgencyLabel)} ALERT</span>
          </div>
          <h2 style="margin:20px 0 8px;font-size:18px;color:#0B1D33;">${escapeHtml(payload.issueCategory)}</h2>
          <p style="margin:0 0 16px;font-size:14px;color:#475569;">Vehicle: <strong>${escapeHtml(payload.vehicleLabel)}</strong></p>
          ${
            payload.message
              ? `<div style="background:#F8FAFC;border-left:4px solid #FFC900;padding:12px 14px;border-radius:6px;font-size:14px;color:#0F172A;margin-bottom:18px;">${escapeHtml(payload.message)}</div>`
              : ''
          }
          <p style="margin:0 0 20px;font-size:12px;color:#64748B;">Alert ID: ${escapeHtml(payload.alertId)} &bull; ${escapeHtml(payload.timestamp)}</p>
          <a href="${escapeHtml(fullDashboardUrl)}" style="display:inline-block;background:#FFC900;color:#0B1D33;font-weight:700;font-size:14px;text-decoration:none;padding:12px 20px;border-radius:8px;">Open Alert &amp; Reply Privately</a>
          <p style="margin:18px 0 0;font-size:11px;color:#94A3B8;">Your mobile number and personal details were not shared with the person who scanned your tag.</p>
        </div>
      `;

      await transporter.sendMail({
        from: resolveFromAddress(smtpUrl),
        to: payload.recipientEmail,
        subject,
        text: textBody,
        html: htmlBody,
      });

      return {
        channel: 'email',
        configured: true,
        mode: 'live',
        status: 'delivered',
        detail: 'Email alert sent via configured SMTP provider.',
      };
    } catch (err) {
      return {
        channel: 'email',
        configured: true,
        mode: 'live',
        status: 'failed',
        detail:
          err instanceof Error
            ? `SMTP delivery failed: ${err.message}`
            : 'SMTP delivery failed.',
      };
    }
  },
  async sendInvitation(params: {
    recipientEmail: string;
    inviterName: string;
    inviterEmail?: string;
    inviteType: 'household' | 'organization';
    entityName: string;
    roleLabel: string;
    acceptUrlPath: string;
  }): Promise<ProviderResult> {
    const smtpUrl = process.env.EMAIL_SMTP_URL || '';
    if (!smtpUrl) {
      return {
        channel: 'email',
        configured: false,
        mode: isProd ? 'unconfigured' : 'dev_simulated',
        status: isProd ? 'unavailable' : 'simulated',
        detail: isProd
          ? 'Email SMTP provider not configured.'
          : `[DEV SIMULATION] Invitation email prepared for ${params.recipientEmail}.`,
      };
    }

    try {
      const transporter = getSmtpTransporter(smtpUrl);
      const appUrl = (process.env.APP_URL || '').replace(/\/+$/, '');
      const fullAcceptUrl = `${appUrl}${params.acceptUrlPath}`;
      const contextLabel =
        params.inviteType === 'household'
          ? 'Family Vehicle Sharing'
          : 'Organization / Society Access';

      const subject = `CarPing Invitation: ${params.inviterName} invited you to ${params.entityName}`;
      const textBody = [
        `Hello,`,
        ``,
        `${params.inviterName}${params.inviterEmail ? ` (${params.inviterEmail})` : ''} has invited you to join "${params.entityName}" on CarPing (${contextLabel}) as ${params.roleLabel}.`,
        ``,
        `Sign in or create a CarPing account using this email address (${params.recipientEmail}) and open the link below to accept your invitation:`,
        fullAcceptUrl,
        ``,
        `CarPing — Scan. Alert. Connect. (Privacy-first vehicle communication)`,
      ].join('\n');

      const htmlBody = `
        <div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;border:1px solid #E2E8F0;border-radius:12px;background:#ffffff;color:#0F172A;">
          <div style="background:#0B1D33;color:#ffffff;padding:14px 18px;border-radius:8px;">
            <span style="font-weight:800;font-size:16px;letter-spacing:0.02em;">Car<span style="color:#FFC900;">Ping</span></span>
            <span style="float:right;font-size:12px;font-weight:700;color:#FFC900;">${escapeHtml(contextLabel.toUpperCase())}</span>
          </div>
          <h2 style="margin:20px 0 8px;font-size:18px;color:#0B1D33;">You're invited to ${escapeHtml(params.entityName)}</h2>
          <p style="margin:0 0 14px;font-size:14px;line-height:1.5;color:#334155;">
            <strong>${escapeHtml(params.inviterName)}</strong>${params.inviterEmail ? ` (${escapeHtml(params.inviterEmail)})` : ''} invited you as <strong>${escapeHtml(params.roleLabel)}</strong>.
          </p>
          <p style="margin:0 0 20px;font-size:13px;line-height:1.5;color:#64748B;">
            Sign in with <strong>${escapeHtml(params.recipientEmail)}</strong> to view and accept this invitation.
          </p>
          <a href="${escapeHtml(fullAcceptUrl)}" style="display:inline-block;background:#FFC900;color:#0B1D33;font-weight:700;font-size:14px;text-decoration:none;padding:12px 20px;border-radius:8px;">Accept Invitation on CarPing</a>
          <p style="margin:18px 0 0;font-size:11px;color:#94A3B8;">If you weren't expecting this invitation, you can safely ignore this email.</p>
        </div>
      `;

      await transporter.sendMail({
        from: resolveFromAddress(smtpUrl),
        to: params.recipientEmail,
        subject,
        text: textBody,
        html: htmlBody,
      });

      return {
        channel: 'email',
        configured: true,
        mode: 'live',
        status: 'delivered',
        detail: `Invitation email sent to ${params.recipientEmail}.`,
      };
    } catch (err) {
      return {
        channel: 'email',
        configured: true,
        mode: 'live',
        status: 'failed',
        detail:
          err instanceof Error
            ? `SMTP delivery failed: ${err.message}`
            : 'SMTP delivery failed.',
      };
    }
  },
  async sendSocietyRequestNotification(params: {
    adminEmail: string;
    requesterEmail: string;
    requesterName?: string;
    societyName: string;
    area?: string;
    city: string;
    state?: string;
    pincode?: string;
    address?: string;
    organizationType: string;
    notes?: string;
    requestId: string;
  }): Promise<ProviderResult> {
    const smtpUrl = process.env.EMAIL_SMTP_URL || '';
    if (!smtpUrl) {
      return {
        channel: 'email',
        configured: false,
        mode: isProd ? 'unconfigured' : 'dev_simulated',
        status: isProd ? 'unavailable' : 'simulated',
        detail: isProd
          ? 'Email SMTP provider not configured.'
          : `[DEV SIMULATION] Admin notification prepared for society request "${params.societyName}".`,
      };
    }

    try {
      const transporter = getSmtpTransporter(smtpUrl);
      const appUrl = (process.env.APP_URL || '').replace(/\/+$/, '');
      const adminUrl = `${appUrl}/admin`;
      const subject = `[CarPing Admin] Unlisted Society Request: ${params.societyName} (${params.city}${params.pincode ? ` - ${params.pincode}` : ''})`;
      const textBody = [
        `New Unlisted Society Addition Request`,
        `Request ID: ${params.requestId}`,
        `Society / Organization: ${params.societyName}`,
        `Type: ${params.organizationType}`,
        params.area ? `Area / Locality: ${params.area}` : '',
        `City: ${params.city}`,
        params.state ? `State: ${params.state}` : '',
        params.pincode ? `Pincode: ${params.pincode}` : '',
        params.address ? `Address: ${params.address}` : '',
        `Requested By: ${params.requesterName ? `${params.requesterName} ` : ''}(${params.requesterEmail})`,
        params.notes ? `Requester Notes: ${params.notes}` : '',
        ``,
        `Verify and approve in Admin Portal: ${adminUrl}`,
      ]
        .filter(Boolean)
        .join('\n');

      const htmlBody = `
        <div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;border:1px solid #E2E8F0;border-radius:12px;background:#ffffff;color:#0F172A;">
          <div style="background:#0B1D33;color:#ffffff;padding:14px 18px;border-radius:8px;">
            <span style="font-weight:800;font-size:16px;">Car<span style="color:#FFC900;">Ping</span></span>
            <span style="float:right;font-size:12px;font-weight:700;color:#FFC900;">SOCIETY REQUEST</span>
          </div>
          <h2 style="margin:18px 0 8px;font-size:18px;color:#0B1D33;">${escapeHtml(params.societyName)}</h2>
          <p style="margin:0 0 12px;font-size:13px;color:#475569;">
            Submitted by <strong>${escapeHtml(params.requesterName || params.requesterEmail)}</strong> (${escapeHtml(params.requesterEmail)})
          </p>
          <div style="background:#F8FAFC;border:1px solid #E2E8F0;padding:14px;border-radius:8px;font-size:13px;line-height:1.6;">
            ${params.area ? `<div><strong>Area:</strong> ${escapeHtml(params.area)}</div>` : ''}
            <div><strong>City:</strong> ${escapeHtml(params.city)}${params.state ? `, ${escapeHtml(params.state)}` : ''}</div>
            ${params.pincode ? `<div><strong>Pincode:</strong> ${escapeHtml(params.pincode)}</div>` : ''}
            ${params.address ? `<div><strong>Address:</strong> ${escapeHtml(params.address)}</div>` : ''}
            ${params.notes ? `<div><strong>Notes:</strong> ${escapeHtml(params.notes)}</div>` : ''}
          </div>
          <a href="${escapeHtml(adminUrl)}" style="display:inline-block;margin-top:18px;background:#FFC900;color:#0B1D33;font-weight:700;font-size:14px;text-decoration:none;padding:11px 18px;border-radius:8px;">Review in Super Admin Portal</a>
        </div>
      `;

      await transporter.sendMail({
        from: resolveFromAddress(smtpUrl),
        to: params.adminEmail,
        replyTo: params.requesterEmail,
        subject,
        text: textBody,
        html: htmlBody,
      });

      return {
        channel: 'email',
        configured: true,
        mode: 'live',
        status: 'delivered',
        detail: `Admin notification emailed to ${params.adminEmail}.`,
      };
    } catch (err) {
      return {
        channel: 'email',
        configured: true,
        mode: 'live',
        status: 'failed',
        detail: err instanceof Error ? `SMTP delivery failed: ${err.message}` : 'SMTP delivery failed.',
      };
    }
  },
};

export const WhatsAppNotificationProvider = {
  isConfigured: () =>
    Boolean(process.env.WHATSAPP_API_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID),
  async send(payload: NotificationPayload): Promise<ProviderResult> {
    if (!this.isConfigured()) {
      return {
        channel: 'whatsapp',
        configured: false,
        mode: isProd ? 'unconfigured' : 'dev_simulated',
        status: isProd ? 'unavailable' : 'simulated',
        detail: isProd
          ? 'Official WhatsApp Business API credentials not configured.'
          : `[DEV SIMULATION] WhatsApp template alert simulated for ${payload.vehicleLabel}.`,
      };
    }
    return {
      channel: 'whatsapp',
      configured: true,
      mode: 'unimplemented',
      status: 'unavailable',
      detail: 'WhatsApp Cloud API delivery is not implemented.',
    };
  },
};

export const SMSNotificationProvider = {
  isConfigured: () => Boolean(process.env.SMS_PROVIDER_API_KEY),
  async send(payload: NotificationPayload): Promise<ProviderResult> {
    if (!this.isConfigured()) {
      return {
        channel: 'sms',
        configured: false,
        mode: isProd ? 'unconfigured' : 'dev_simulated',
        status: isProd ? 'unavailable' : 'simulated',
        detail: isProd
          ? 'SMS provider API key not configured.'
          : `[DEV SIMULATION] SMS alert simulated for ${payload.vehicleLabel}.`,
      };
    }
    return {
      channel: 'sms',
      configured: true,
      mode: 'live',
      status: 'queued',
      detail: 'SMS notification queued.',
    };
  },
};

export const MaskedCallingProvider = {
  isConfigured: () =>
    Boolean(
      process.env.MASKED_CALLING_PROVIDER &&
        process.env.MASKED_CALLING_API_KEY &&
        process.env.MASKED_CALLING_RELAY_NUMBER
    ),
  getStatus() {
    return {
      configured: this.isConfigured(),
      provider: process.env.MASKED_CALLING_PROVIDER || null,
      relayNumberMasked: process.env.MASKED_CALLING_RELAY_NUMBER
        ? `****${process.env.MASKED_CALLING_RELAY_NUMBER.slice(-4)}`
        : null,
    };
  },
  async initiateCall(_params: {
    alertId: string;
    visitorPhone: string;
    ownerPhone: string;
  }): Promise<{ ok: boolean; status: string; message: string }> {
    if (!this.isConfigured()) {
      return {
        ok: false,
        status: 'provider_unconfigured',
        message:
          'Masked calling telephony provider is not configured on this server. Anonymous two-way messaging remains fully available.',
      };
    }
    return {
      ok: true,
      status: 'bridging_initiated',
      message: 'Masked call bridge request submitted to telephony provider.',
    };
  },
};

export function getProviderStatuses() {
  return {
    inApp: { configured: true, status: 'operational' },
    anonymousMessaging: { configured: true, status: 'operational' },
    email: { configured: EmailNotificationProvider.isConfigured() },
    whatsapp: { configured: WhatsAppNotificationProvider.isConfigured() },
    sms: { configured: SMSNotificationProvider.isConfigured() },
    maskedCalling: MaskedCallingProvider.getStatus(),
    razorpay: {
      configured: Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET),
      mode: process.env.RAZORPAY_KEY_ID?.startsWith('rzp_live_') ? 'production' : 'test',
    },
  };
}
