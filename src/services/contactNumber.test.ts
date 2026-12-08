import assert from 'node:assert/strict';
import test from 'node:test';
import {
  normalizeContactNumber,
  prepareContactNumberUpdate,
  shouldSyncMirroredWhatsApp,
} from './contactNumber.ts';

test('normalizes Indian local and international E.164 contacts', () => {
  assert.equal(normalizeContactNumber('98765 43210'), '+919876543210');
  assert.equal(normalizeContactNumber('09876543210'), '+919876543210');
  assert.equal(normalizeContactNumber('91-98765-43210'), '+919876543210');
  assert.equal(normalizeContactNumber('+1 (202) 555-0100'), '+12025550100');
  assert.equal(normalizeContactNumber(''), '');
});

test('rejects malformed and unusable phone values', () => {
  for (const value of ['12345', '1234567890', '+910123456789', 'call me 9876543210', '+1++2025550100']) {
    assert.equal(normalizeContactNumber(value), null, value);
  }
});

test('primary mobile changes sync a mirrored WhatsApp number but preserve a separately configured number', () => {
  assert.equal(shouldSyncMirroredWhatsApp('9876543210', '+91 9876543210'), true);
  assert.deepEqual(prepareContactNumberUpdate({
    previousPhone: '9876543210', previousWhatsAppNumber: '9876543210', phone: '9123456789',
  }), {
    phone: '+919123456789',
    whatsappNumber: '+919123456789',
    phoneVerificationStatus: 'unverified',
    whatsappVerificationStatus: 'unverified',
  });
  assert.deepEqual(prepareContactNumberUpdate({
    previousPhone: '9876543210', previousWhatsAppNumber: '+1 202 555 0100', phone: '9123456789',
  }), {
    phone: '+919123456789',
    phoneVerificationStatus: 'unverified',
  });
  assert.deepEqual(prepareContactNumberUpdate({
    previousPhone: '9876543210', previousWhatsAppNumber: 'legacy contact text', phone: '9123456789',
  }), { phone: '+919123456789', phoneVerificationStatus: 'unverified' });
});

test('invalid changed contact is rejected and changing an explicit WhatsApp number resets its status', () => {
  assert.equal(prepareContactNumberUpdate({ phone: 'not a number' }), null);
  assert.deepEqual(prepareContactNumberUpdate({
    previousPhone: '9876543210', previousWhatsAppNumber: '9123456789',
    whatsappNumber: '+91 99887 76655',
  }), { whatsappNumber: '+919988776655', whatsappVerificationStatus: 'unverified' });
});
