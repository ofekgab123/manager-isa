import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildCreateSubscriberBody,
  manyChatWebhookAuthorized,
  matchCustomFields,
  normalizeManyChatFlowNs,
  parseManyChatInbound,
} from './manychat.js';

describe('normalizeManyChatFlowNs', () => {
  it('keeps a flow ns copied from the ManyChat URL', () => {
    assert.equal(normalizeManyChatFlowNs(' content20240101_99 '), 'content20240101_99');
  });

  it('rejects a value with spaces', () => {
    assert.throws(() => normalizeManyChatFlowNs('not a flow'), /flow ns/);
  });
});

describe('matchCustomFields', () => {
  it('matches variable names to ManyChat field ids', () => {
    const { updates, missing } = matchCustomFields(
      [{ id: 7, name: 'FullName' }, { id: 8, name: 'city' }],
      { fullName: 'Dana', city: 'Haifa' },
    );
    assert.deepEqual(updates, [
      { field_id: 7, field_value: 'Dana' },
      { field_id: 8, field_value: 'Haifa' },
    ]);
    assert.deepEqual(missing, []);
  });

  it('reports a variable that has no custom field', () => {
    const { missing } = matchCustomFields([{ id: 1, name: 'city' }], { fullName: 'Dana' });
    assert.deepEqual(missing, ['fullName']);
  });
});

describe('parseManyChatInbound', () => {
  it('reads the external-request body', () => {
    const parsed = parseManyChatInbound({
      phone: '+972501234567',
      first_name: 'Dana',
      last_name: 'Levi',
      text: 'Yes',
      subscriber_id: 42,
      ctwa_clid: 'CLICK',
    });
    assert.equal(parsed.phone, '+972501234567');
    assert.equal(parsed.fullName, 'Dana Levi');
    assert.equal(parsed.subscriberId, '42');
    assert.equal(parsed.text, 'Yes');
    assert.equal(parsed.referral.ctwa_clid, 'CLICK');
  });
});

describe('manyChatWebhookAuthorized', () => {
  it('accepts the shared secret header', () => {
    assert.equal(
      manyChatWebhookAuthorized({ 'x-manychat-secret': 'abc' }, {}, 'abc'),
      true,
    );
  });

  it('rejects a wrong secret', () => {
    assert.equal(
      manyChatWebhookAuthorized({ authorization: 'Bearer nope' }, {}, 'abc'),
      false,
    );
  });
});

describe('buildCreateSubscriberBody', () => {
  it('splits a full name and sends the WhatsApp phone', () => {
    const body = buildCreateSubscriberBody(
      { fullName: 'Dana Levi', phone: '0501234567' },
      '972501234567',
    );
    assert.equal(body.first_name, 'Dana');
    assert.equal(body.last_name, 'Levi');
    assert.equal(body.whatsapp_phone, '972501234567');
    assert.equal(body.has_opt_in_sms, true);
  });
});
