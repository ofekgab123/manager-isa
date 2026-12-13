import crypto from 'crypto';
import { whatsAppRecipientDigits } from './whatsapp.js';

const API_BASE = 'https://api.manychat.com';
const MIN_GAP_MS = 120;

let lastCallAt = 0;
let customFieldCache = { at: 0, fields: null };

export function manychatConfigured() {
  return Boolean((process.env.MANYCHAT_API_KEY || '').trim());
}

export function normalizeManyChatFlowNs(value) {
  const flowNs = String(value || '').trim();
  if (!flowNs) return '';
  if (flowNs.length > 200 || /\s/.test(flowNs)) {
    throw new Error('ManyChat flow ns looks wrong. Copy it from the flow URL, after /flow/.');
  }
  return flowNs;
}

function consentPhrase() {
  return (process.env.MANYCHAT_CONSENT_PHRASE || 'Agreed to receive WhatsApp messages').trim();
}

export function buildCreateSubscriberBody(lead, phoneDigits) {
  const full = String(lead?.fullName || '').trim();
  const fullParts = full.split(/\s+/).filter(Boolean);
  const first = String(lead?.firstName || '').trim() || fullParts[0] || 'Customer';
  const last = String(lead?.lastName || '').trim() || fullParts.slice(1).join(' ') || '-';
  return {
    first_name: first.slice(0, 80),
    last_name: last.slice(0, 80),
    phone: phoneDigits,
    whatsapp_phone: phoneDigits,
    has_opt_in_sms: true,
    consent_phrase: consentPhrase(),
  };
}

export function matchCustomFields(customFields, values) {
  const byName = new Map();
  for (const field of customFields || []) {
    const name = String(field?.name || '').trim().toLowerCase();
    if (!name || field?.id == null) continue;
    byName.set(name, field.id);
  }
  const updates = [];
  const missing = [];
  for (const [key, raw] of Object.entries(values || {})) {
    const name = String(key || '').trim();
    if (!name) continue;
    const fieldId = byName.get(name.toLowerCase());
    if (fieldId == null) {
      missing.push(name);
      continue;
    }
    updates.push({
      field_id: fieldId,
      field_value: String(raw ?? '').slice(0, 1000),
    });
  }
  return { updates, missing };
}

export function parseManyChatInbound(body) {
  const src = body && typeof body === 'object' ? body : {};
  const nested = src.data && typeof src.data === 'object' ? src.data : {};
  const flat = { ...src, ...nested };
  const firstName = String(flat.first_name || flat.firstName || '').trim();
  const lastName = String(flat.last_name || flat.lastName || '').trim();
  const fullName = String(flat.full_name || flat.fullName || '').trim()
    || [firstName, lastName].filter(Boolean).join(' ');
  const subscriberRaw = flat.subscriber_id ?? flat.subscriberId ?? flat.id ?? null;
  return {
    phone: String(flat.phone || flat.whatsapp_phone || flat.whatsappPhone || flat.wa_id || '').trim(),
    text: String(flat.text || flat.last_input_text || flat.last_input || flat.message || '').trim(),
    subscriberId: subscriberRaw == null || subscriberRaw === '' ? null : String(subscriberRaw),
    firstName,
    lastName,
    fullName,
    externalId: String(flat.message_id || flat.messageId || '').trim() || null,
    referral: {
      ctwa_clid: flat.ctwa_clid || flat.ctwaClid || '',
      source_id: flat.source_id || flat.waSourceId || '',
      source_type: flat.source_type || '',
      source_url: flat.source_url || '',
      headline: flat.headline || '',
    },
  };
}

export function manyChatWebhookAuthorized(headers, body, secret) {
  const expected = String(secret || '').trim();
  if (!expected) return false;
  const h = headers || {};
  const headerSecret = String(h['x-manychat-secret'] || h['x-webhook-secret'] || '').trim();
  const auth = String(h.authorization || h.Authorization || '');
  const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  const bodySecret = String(body?.secret || body?.token || '').trim();
  const provided = headerSecret || bearer || bodySecret;
  if (!provided || provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
}

function apiKey() {
  const key = (process.env.MANYCHAT_API_KEY || '').trim();
  if (!key) throw new Error('ManyChat is not configured (MANYCHAT_API_KEY)');
  return key;
}

function errorText(data, status) {
  if (typeof data?.message === 'string' && data.message.trim()) return data.message.trim();
  if (typeof data?.error === 'string' && data.error.trim()) return data.error.trim();
  return `ManyChat API error (${status})`;
}

function isNotFound(data) {
  const msg = String(data?.message || data?.error || '').toLowerCase();
  return msg.includes('not found')
    || msg.includes('does not exist')
    || msg.includes('no subscriber')
    || msg.includes('could not find')
    || msg.includes("couldn't find");
}

async function manychatRequest(path, { method = 'GET', query, body } = {}) {
  const wait = MIN_GAP_MS - (Date.now() - lastCallAt);
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastCallAt = Date.now();

  const url = new URL(path, API_BASE);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value != null && value !== '') url.searchParams.set(key, String(value));
    }
  }
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${apiKey()}`,
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.status === 'error') {
    const err = new Error(errorText(data, res.status));
    err.notFound = isNotFound(data);
    err.payload = data;
    throw err;
  }
  return data;
}

function subscriberIdValue(id) {
  const n = Number(id);
  return Number.isSafeInteger(n) && String(n) === String(id).trim() ? n : id;
}

async function getCustomFields() {
  if (customFieldCache.fields && Date.now() - customFieldCache.at < 60_000) {
    return customFieldCache.fields;
  }
  const data = await manychatRequest('/fb/page/getCustomFields');
  const fields = Array.isArray(data?.data) ? data.data : [];
  customFieldCache = { at: Date.now(), fields };
  return fields;
}

async function findSubscriberByPhone(phoneDigits) {
  try {
    const data = await manychatRequest('/fb/subscriber/findBySystemField', {
      query: { phone: phoneDigits },
    });
    const row = Array.isArray(data?.data) ? data.data[0] : data?.data;
    return row?.id ?? null;
  } catch (err) {
    if (err.notFound) return null;
    throw err;
  }
}

async function createSubscriber(lead, phoneDigits) {
  const data = await manychatRequest('/fb/subscriber/createSubscriber', {
    method: 'POST',
    body: buildCreateSubscriberBody(lead, phoneDigits),
  });
  const id = data?.data?.id;
  if (id == null) throw new Error('ManyChat did not return a subscriber id');
  return id;
}

export async function ensureManyChatSubscriber(lead) {
  const phoneDigits = whatsAppRecipientDigits(lead?.phone);
  if (!phoneDigits) throw new Error('Invalid recipient phone');
  if (lead?.manychatSubscriberId) return lead.manychatSubscriberId;
  const existing = await findSubscriberByPhone(phoneDigits);
  if (existing != null) return existing;
  try {
    return await createSubscriber(lead, phoneDigits);
  } catch (err) {
    const again = await findSubscriberByPhone(phoneDigits);
    if (again != null) return again;
    const detail = JSON.stringify(err.payload?.details || '');
    if (/already exists/i.test(detail)) {
      throw new Error(
        'This number already exists in ManyChat, but its contact ID is unknown to the system. It links automatically when the customer next messages (ManyChat webhook), or send from ManyChat Live Chat.',
      );
    }
    throw err;
  }
}

async function applyCustomFields(subscriberId, fields) {
  const entries = Object.entries(fields || {}).filter(([key]) => String(key || '').trim());
  if (entries.length === 0) return;
  const customFields = await getCustomFields();
  const { updates, missing } = matchCustomFields(customFields, Object.fromEntries(entries));
  if (missing.length) {
    throw new Error(
      `ManyChat custom field${missing.length === 1 ? '' : 's'} ${missing.map((name) => `"${name}"`).join(', ')} not found. Create ${missing.length === 1 ? 'it' : 'them'} in ManyChat with the same name as the template variable.`,
    );
  }
  const id = subscriberIdValue(subscriberId);
  for (const update of updates) {
    await manychatRequest('/fb/subscriber/setCustomField', {
      method: 'POST',
      body: { subscriber_id: id, ...update },
    });
  }
}

export async function sendManyChatFlow({ subscriberId, flowNs }) {
  const ns = normalizeManyChatFlowNs(flowNs);
  if (!ns) throw new Error('ManyChat flow ns is required');
  const data = await manychatRequest('/fb/sending/sendFlow', {
    method: 'POST',
    body: {
      subscriber_id: subscriberIdValue(subscriberId),
      flow_ns: ns,
    },
  });
  return { subscriberId, raw: data };
}

export async function sendManyChatText({ subscriberId, text }) {
  const body = String(text || '').trim();
  if (!body) throw new Error('Message text is required');
  const data = await manychatRequest('/fb/sending/sendContent', {
    method: 'POST',
    body: {
      subscriber_id: subscriberIdValue(subscriberId),
      data: {
        version: 'v2',
        content: {
          messages: [{ type: 'text', text: body.slice(0, 2000) }],
        },
      },
    },
  });
  return { subscriberId, raw: data };
}

async function withSubscriber(lead, run) {
  let subscriberId = await ensureManyChatSubscriber(lead);
  try {
    return await run(subscriberId);
  } catch (err) {
    if (!err.notFound || !lead?.manychatSubscriberId) throw err;
    const phoneDigits = whatsAppRecipientDigits(lead.phone);
    subscriberId = await findSubscriberByPhone(phoneDigits);
    if (subscriberId == null) subscriberId = await createSubscriber(lead, phoneDigits);
    return run(subscriberId);
  }
}

export async function deliverManyChatFlow(lead, { flowNs, fields }) {
  return withSubscriber(lead, async (subscriberId) => {
    await applyCustomFields(subscriberId, fields);
    await sendManyChatFlow({ subscriberId, flowNs });
    return { subscriberId: String(subscriberId) };
  });
}

export async function deliverManyChatText(lead, text) {
  return withSubscriber(lead, async (subscriberId) => {
    await sendManyChatText({ subscriberId, text });
    return { subscriberId: String(subscriberId) };
  });
}
