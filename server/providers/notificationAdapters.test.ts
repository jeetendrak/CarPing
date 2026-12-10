import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import {
  buildExotelCallRequest,
  buildMetaWhatsAppRequest,
  buildMsg91SmsRequest,
  blockProviderTransport,
  exotelCallbackEventIdentity,
  isAllowedProviderCallbackIp,
  normalizeE164,
  normalizeExotelCallStatus,
  normalizeMetaStatus,
  normalizeMsg91Status,
  parseExotelCallId,
  parseExotelCallResponse,
  parseMetaProviderMessageId,
  parseMetaSendResponse,
  parseMsg91RequestId,
  parseMsg91SendResponse,
  sendProviderHttp,
  verifyCallbackToken,
  verifyCallbackAuthorization,
  verifyMetaWebhookSignature,
} from './notificationAdapters.ts';

const values = {
  alertId: 'alert_0123456789',
  vehicleLabel: 'Blue Car',
  issueCategory: 'Lights on',
  urgency: 'normal',
  dashboardLink: '/dashboard/alerts',
};

test('Meta template adapter uses only fixed alert parameters and configured template identity', () => {
  const request = buildMetaWhatsAppRequest({
    recipient: '+91 98765-43210', values, templateName: 'carping_vehicle_alert',
    language: 'en_US', apiVersion: 'v23.0', phoneNumberId: '1234567890', accessToken: 'test-only-token',
  });
  assert.equal(request.endpoint, 'https://graph.facebook.com/v23.0/1234567890/messages');
  assert.equal(request.body.messaging_product, 'whatsapp');
  assert.equal((request.body.template as { name: string }).name, 'carping_vehicle_alert');
  assert.equal(((request.body.template as { components: Array<{ parameters: unknown[] }> }).components[0].parameters).length, 5);
  assert.throws(() => buildMetaWhatsAppRequest({
    recipient: '+919876543210', values, templateName: '../unapproved', language: 'en_US',
    apiVersion: 'v23.0', phoneNumberId: '1234567890',
  }), /Invalid approved WhatsApp template/);
});

test('MSG91 template adapter validates recipient, sender, Flow template, and DLT ID', () => {
  const request = buildMsg91SmsRequest({
    recipient: '+919876543210', values, templateId: 'flow_template_123', senderId: 'CARPNG',
    dltTemplateId: '1234567890123456', authKey: 'test-only-auth-key',
  });
  assert.equal(request.endpoint, 'https://control.msg91.com/api/v5/flow');
  assert.equal(request.body.template_id, 'flow_template_123');
  assert.throws(() => buildMsg91SmsRequest({
    recipient: '123', values, templateId: 'flow_template_123', senderId: 'CARPNG', dltTemplateId: '1234567890123456',
  }), /Invalid SMS recipient/);
  assert.throws(() => buildMsg91SmsRequest({
    recipient: '+919876543210', values, templateId: 'arbitrary free text', senderId: 'CARPNG', dltTemplateId: '1234567890123456',
  }), /Invalid configured MSG91 template/);
});

test('Exotel adapter creates a privacy-preserving virtual-number call request without executing it', () => {
  const request = buildExotelCallRequest({
    accountSid: 'account_sid_123', apiKey: 'test-key', apiToken: 'test-token',
    subdomain: 'api.in.exotel.com', virtualNumber: '+912012345678',
    visitorPhone: '+919876543210', ownerPhone: '+919123456789', notificationId: 'notification_123',
    participantConsentStatus: 'verified',
  });
  assert.equal(request.endpoint, 'https://api.in.exotel.com/v1/Accounts/account_sid_123/Calls/connect');
  assert.equal(request.body.CallerId, '+912012345678');
  assert.equal(request.body.From, '+919876543210');
  assert.equal(request.body.To, '+919123456789');
  assert.equal(request.body.CustomField, 'notification_123');
  assert.throws(() => buildExotelCallRequest({
    accountSid: 'account_sid_123', apiKey: 'test-key', apiToken: 'test-token',
    subdomain: 'api.in.exotel.com', virtualNumber: '+912012345678',
    visitorPhone: '+919876543210', ownerPhone: 'bad', notificationId: 'notification_123',
    participantConsentStatus: 'verified',
  }), /Both masked-call participants/);
  assert.throws(() => buildExotelCallRequest({
    accountSid: 'account_sid_123', apiKey: 'test-key', apiToken: 'test-token',
    subdomain: 'api.in.exotel.com', virtualNumber: '+912012345678',
    visitorPhone: '+919876543210', ownerPhone: '+919123456789', notificationId: 'notification_123',
    participantConsentStatus: 'unverified',
  }), /server-verified participant consent/);
});

test('Meta, MSG91, and Exotel provider transport is hard-blocked before fetch', async () => {
  const originalFetch = globalThis.fetch;
  let attempts = 0;
  globalThis.fetch = (async () => { attempts += 1; throw new Error('unexpected network call'); }) as typeof fetch;
  try {
    await assert.rejects(() => sendProviderHttp({ provider: 'meta', endpoint: 'https://blocked.invalid', headers: {}, body: {} }), /disabled in this mock-only phase/);
    await assert.rejects(() => sendProviderHttp({ provider: 'msg91', endpoint: 'https://blocked.invalid', headers: {}, body: {} }), /disabled in this mock-only phase/);
    await assert.rejects(() => blockProviderTransport('exotel'), /disabled in this mock-only phase/);
    assert.equal(attempts, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('callback verification and provider status mapping follow provider-specific formats', () => {
  const body = Buffer.from('{"entry":[]}');
  const signature = `sha256=${createHmac('sha256', 'test-only-app-secret').update(body).digest('hex')}`;
  assert.equal(verifyMetaWebhookSignature(body, signature, 'test-only-app-secret'), true);
  assert.equal(verifyMetaWebhookSignature(body, signature, 'wrong-secret'), false);
  assert.equal(verifyMetaWebhookSignature(body, 'sha1=bad', 'test-only-app-secret'), false);
  assert.equal(verifyCallbackToken('mock-token', 'mock-token'), true);
  assert.equal(verifyCallbackToken('mock-token', 'different'), false);
  assert.equal(verifyCallbackAuthorization('Bearer mock-callback-token-123', 'mock-callback-token-123'), true);
  assert.equal(verifyCallbackAuthorization('Bearer callback+token/with==padding', 'callback+token/with==padding'), true);
  assert.equal(verifyCallbackAuthorization('mock-callback-token-123', 'mock-callback-token-123'), false);
  assert.equal(normalizeMetaStatus('delivered'), 'delivered');
  assert.equal(normalizeMsg91Status('1'), 'delivered');
  assert.equal(normalizeMsg91Status('17'), 'failed');
  assert.equal(normalizeExotelCallStatus('in-progress'), 'answered');
  assert.equal(normalizeExotelCallStatus('no-answer'), 'failed');
  assert.equal(isAllowedProviderCallbackIp('127.0.0.1', ['127.0.0.1'], 'direct_peer'), true);
  assert.equal(isAllowedProviderCallbackIp('127.0.0.1', ['10.0.0.1'], 'direct_peer'), false);
  assert.equal(isAllowedProviderCallbackIp('127.0.0.1', ['127.0.0.1'], ''), false);
  assert.equal(isAllowedProviderCallbackIp('127.0.0.1', ['999.0.0.1'], 'direct_peer'), false);
  assert.equal(isAllowedProviderCallbackIp('127.0.0.1', [], 'direct_peer'), false);
  assert.equal(isAllowedProviderCallbackIp('127.0.0.1', [' ', ''], 'direct_peer'), false);
  assert.equal(isAllowedProviderCallbackIp('127.0.0.1', ['127.0.0.1', 'invalid'], 'direct_peer'), false);
  assert.equal(isAllowedProviderCallbackIp('127.0.0.1', ['10.0.0.1', '127.0.0.1'], 'direct_peer'), true);
  assert.equal(isAllowedProviderCallbackIp('::1', ['2001:db8::1', '::1'], 'direct_peer'), true);
  assert.equal(isAllowedProviderCallbackIp('::ffff:127.0.0.1', ['127.0.0.1'], 'direct_peer'), true);
});

test('Exotel callback event identity binds call ID, normalized status, and timestamp', () => {
  const timestamp = '2026-12-01 10:01:00';
  const firstCall = exotelCallbackEventIdentity('call-1', 'completed', timestamp);
  assert.equal(firstCall, exotelCallbackEventIdentity('call-1', 'completed', timestamp));
  assert.notEqual(firstCall, exotelCallbackEventIdentity('call-2', 'completed', timestamp));
  assert.notEqual(firstCall, exotelCallbackEventIdentity('call-1', 'ringing', timestamp));
  assert.notEqual(
    exotelCallbackEventIdentity('call-1', 'completed'),
    exotelCallbackEventIdentity('call-2', 'completed')
  );
  assert.notEqual(
    exotelCallbackEventIdentity('call:completed', 'ringing', 'time'),
    exotelCallbackEventIdentity('call', 'completed', 'ringing:time')
  );
});

test('provider acceptance identifiers are parsed without treating acceptance as delivery', () => {
  assert.equal(normalizeE164('+91 98765-43210'), '+919876543210');
  assert.equal(normalizeE164('123'), null);
  assert.equal(parseMetaProviderMessageId({ messages: [{ id: 'wamid.test' }] }), 'wamid.test');
  assert.equal(parseMsg91RequestId({ message: 'request-id' }), 'request-id');
  assert.equal(parseExotelCallId({ Call: { Sid: 'call-sid' } }), 'call-sid');
  assert.deepEqual(parseMetaSendResponse({ messages: [{ id: 'wamid.test' }] }), { status: 'accepted', providerId: 'wamid.test' });
  assert.deepEqual(parseMsg91SendResponse({ type: 'success', message: 'request-id' }), { status: 'accepted', providerId: 'request-id' });
  assert.deepEqual(parseMsg91SendResponse({ type: 'success' }), { status: 'failed', providerId: null });
  assert.deepEqual(parseExotelCallResponse({ Call: { Sid: 'call-sid', Status: 'queued' } }), { status: 'initiated', providerId: 'call-sid' });
  assert.notEqual(parseMetaSendResponse({ messages: [{ id: 'wamid.test' }] }).status, 'delivered');
  assert.equal(normalizeMetaStatus('unknown-provider-state'), 'unknown');
});
