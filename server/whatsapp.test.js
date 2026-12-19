import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeWaCountry,
  whatsAppCredentials,
  requireWhatsAppCredentials,
  whatsAppCountryFromMetadata,
  sendTextMessage,
  sendTemplateMessage,
  fetchWabaMessageTemplates,
  whatsAppSendCountry,
} from './whatsapp.js';
import { leadEffectiveCountry, messagingProviderForCountry, messagingProviderForLead, templateBelongsToCountry, leadPhoneTaken, locationMapsUrl } from './leadsApi.js';

const ENV = {
  WHATSAPP_PHONE_NUMBER_ID: 'IN_PHONE_ID',
  WHATSAPP_ACCESS_TOKEN: 'SHARED_TOKEN',
  WHATSAPP_BUSINESS_ACCOUNT_ID: 'IN_WABA',
  WHATSAPP_PHONE_NUMBER_ID_THAILAND: 'TH_PHONE_ID',
  WHATSAPP_BUSINESS_ACCOUNT_ID_THAILAND: 'TH_WABA',
};

describe('per-country WhatsApp credentials', () => {
  it('normalizes country names, defaulting to india', () => {
    assert.equal(normalizeWaCountry('thailand'), 'thailand');
    assert.equal(normalizeWaCountry('TH'), 'thailand');
    assert.equal(normalizeWaCountry('india'), 'india');
    assert.equal(normalizeWaCountry(null), 'india');
  });

  it('india uses the existing variables', () => {
    const cfg = whatsAppCredentials('india', ENV);
    assert.deepEqual(
      [cfg.phoneNumberId, cfg.accessToken, cfg.wabaId],
      ['IN_PHONE_ID', 'SHARED_TOKEN', 'IN_WABA'],
    );
  });

  it('thailand uses its own phone number id and WABA, and falls back to the shared token only', () => {
    const cfg = whatsAppCredentials('thailand', ENV);
    assert.deepEqual(
      [cfg.phoneNumberId, cfg.accessToken, cfg.wabaId],
      ['TH_PHONE_ID', 'SHARED_TOKEN', 'TH_WABA'],
    );
    const own = whatsAppCredentials('thailand', { ...ENV, WHATSAPP_ACCESS_TOKEN_THAILAND: 'TH_TOKEN' });
    assert.equal(own.accessToken, 'TH_TOKEN');
  });

  it('thailand never falls back to the india phone number or WABA', () => {
    const env = {
      WHATSAPP_PHONE_NUMBER_ID: 'IN_PHONE_ID',
      WHATSAPP_ACCESS_TOKEN: 'SHARED_TOKEN',
      WHATSAPP_BUSINESS_ACCOUNT_ID: 'IN_WABA',
    };
    const cfg = whatsAppCredentials('thailand', env);
    assert.equal(cfg.phoneNumberId, '');
    assert.equal(cfg.wabaId, '');
    assert.throws(
      () => requireWhatsAppCredentials('thailand', ['phoneNumberId', 'accessToken'], env),
      /WHATSAPP_PHONE_NUMBER_ID_THAILAND/,
    );
    assert.throws(
      () => requireWhatsAppCredentials('thailand', ['wabaId'], env),
      /WHATSAPP_BUSINESS_ACCOUNT_ID_THAILAND/,
    );
  });

  it('send functions fail with a clear error when thailand is not configured', async () => {
    const saved = {};
    for (const k of Object.keys(process.env)) {
      if (k.startsWith('WHATSAPP_') && k.endsWith('_THAILAND')) {
        saved[k] = process.env[k];
        delete process.env[k];
      }
    }
    try {
      await assert.rejects(
        sendTextMessage({ to: '0501234567', text: 'hi', country: 'thailand' }),
        /WHATSAPP_PHONE_NUMBER_ID_THAILAND/,
      );
      await assert.rejects(
        sendTemplateMessage({ to: '0501234567', templateName: 'x', country: 'thailand' }),
        /WHATSAPP_PHONE_NUMBER_ID_THAILAND/,
      );
      await assert.rejects(fetchWabaMessageTemplates('thailand'), /WHATSAPP_BUSINESS_ACCOUNT_ID_THAILAND/);
    } finally {
      Object.assign(process.env, saved);
    }
  });
});

describe('inbound webhook country mapping', () => {
  it('matches the configured phone number ids', () => {
    assert.equal(whatsAppCountryFromMetadata({ phone_number_id: 'IN_PHONE_ID' }, ENV), 'india');
    assert.equal(whatsAppCountryFromMetadata({ phone_number_id: 'TH_PHONE_ID' }, ENV), 'thailand');
  });

  it('falls back to the display phone number digits', () => {
    assert.equal(whatsAppCountryFromMetadata({ display_phone_number: '+972 77-231-9007' }, {}), 'india');
    assert.equal(whatsAppCountryFromMetadata({ display_phone_number: '055-309-0593' }, {}), null);
    assert.equal(whatsAppCountryFromMetadata({ display_phone_number: '972533884110' }, {}), 'thailand');
  });

  it('returns null for unknown numbers', () => {
    assert.equal(whatsAppCountryFromMetadata({ phone_number_id: 'OTHER' }, ENV), null);
    assert.equal(whatsAppCountryFromMetadata(undefined, ENV), null);
  });
});

describe('lead country routing', () => {
  it('legacy leads without a country count as india', () => {
    assert.equal(leadEffectiveCountry({}), 'india');
    assert.equal(leadEffectiveCountry({ country: 'thailand' }), 'thailand');
  });

  it('both countries send through the WhatsApp Cloud API, never ManyChat', () => {
    assert.equal(messagingProviderForCountry('india'), 'whatsapp');
    assert.equal(messagingProviderForCountry('thailand'), 'whatsapp');
    assert.equal(messagingProviderForLead({ country: 'thailand' }), 'whatsapp');
  });
});

describe('whatsAppSendCountry', () => {
  const now = new Date('2026-12-17T10:00:00Z');
  const open = '2026-12-17T20:00:00Z';
  const closed = '2026-12-16T10:00:00Z';

  it('answers from the number the customer wrote to while the window is open', () => {
    const lead = { country: 'india', waChannel: 'thailand', conversationWindowOpenUntil: open };
    assert.equal(whatsAppSendCountry(lead, now), 'thailand');
  });

  it('uses the lead country once the window closed or with no known channel', () => {
    assert.equal(whatsAppSendCountry({ country: 'india', waChannel: 'thailand', conversationWindowOpenUntil: closed }, now), 'india');
    assert.equal(whatsAppSendCountry({ country: 'thailand', conversationWindowOpenUntil: open }, now), 'thailand');
    assert.equal(whatsAppSendCountry({}, now), 'india');
  });
});

describe('templates shown per country', () => {
  it('splits shared-WABA templates by the country in the name', () => {
    assert.equal(templateBelongsToCountry('thailand_first_contact', 'thailand'), true);
    assert.equal(templateBelongsToCountry('thailand_first_contact', 'india'), false);
    assert.equal(templateBelongsToCountry('india_reopen_chat_hi', 'india'), true);
    assert.equal(templateBelongsToCountry('india_reopen_chat_hi', 'thailand'), false);
    assert.equal(templateBelongsToCountry('isa_first_contact_india_ml', 'india'), true);
    assert.equal(templateBelongsToCountry('isa_first_contact_india_ml', 'thailand'), false);
  });
  it('keeps templates that name neither country in both', () => {
    assert.equal(templateBelongsToCountry('new_customer_no_answer', 'india'), true);
    assert.equal(templateBelongsToCountry('new_customer_no_answer', 'thailand'), true);
  });
});

describe('same phone in both countries', () => {
  const leads = [{ phoneKey: '501234567', country: 'india' }, { phoneKey: '507777777' }];
  it('blocks a duplicate only inside the same country', () => {
    assert.equal(leadPhoneTaken(leads, '501234567', 'india'), true);
    assert.equal(leadPhoneTaken(leads, '501234567', 'thailand'), false);
  });
  it('treats leads without a country as india', () => {
    assert.equal(leadPhoneTaken(leads, '507777777', 'india'), true);
    assert.equal(leadPhoneTaken(leads, '507777777', 'thailand'), false);
  });
});

describe('inbound location', () => {
  it('builds a maps link from coordinates', () => {
    assert.equal(locationMapsUrl({ latitude: 32.0853, longitude: 34.7818 }), 'https://www.google.com/maps?q=32.0853,34.7818');
    assert.equal(locationMapsUrl({}), '');
  });
});
