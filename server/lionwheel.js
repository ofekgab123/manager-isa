/**
 * LionWheel REST API — https://github.com/lionwheel/api
 * Two accounts: one per shippingDestination (thailand / india).
 * Env vars:
 *   LIONWHEEL_KEY_THAILAND, LIONWHEEL_COMPANY_ID_THAILAND
 *   LIONWHEEL_KEY_INDIA,    LIONWHEEL_COMPANY_ID_INDIA
 */

const LIONWHEEL_BASE = 'https://members.lionwheel.com/api/v1';
const LIONWHEEL_FETCH_TIMEOUT_MS = 12_000;

/**
 * Returns { key, companyId } for the given shippingDestination.
 * destination: 'thailand' | 'india' (case-insensitive)
 * Returns null if the destination is unknown or the key is not set.
 */
export function getLionWheelCredentials(destination) {
  const dest = String(destination || '').trim().toLowerCase();
  if (dest === 'thailand') {
    const key = (process.env.LIONWHEEL_KEY_THAILAND || '').trim();
    const companyId = parseInt(process.env.LIONWHEEL_COMPANY_ID_THAILAND || '', 10) || null;
    if (!key) return null;
    return { key, companyId };
  }
  if (dest === 'india') {
    const key = (process.env.LIONWHEEL_KEY_INDIA || '').trim();
    const companyId = parseInt(process.env.LIONWHEEL_COMPANY_ID_INDIA || '', 10) || null;
    if (!key) return null;
    return { key, companyId };
  }
  return null;
}

/**
 * Billing/affiliate fields live only on our stored mission — omit from anything we send to LionWheel.
 */
function missionWithoutBillingForLionWheel(mission) {
  if (!mission || typeof mission !== 'object') return mission;
  const { discountAmount: _discountAmount, affiliateName: _affiliateName, ...rest } = mission;
  return rest;
}

/** LionWheel HTTP body is built from this snapshot: no shippingDestination (use country / in-memory pickup fallback only on the full mission for routing). */
function missionForLionWheelPayloadBuild(mission) {
  const b = missionWithoutBillingForLionWheel(mission);
  if (!b || typeof b !== 'object') return b;
  const { shippingDestination: _sd, ...rest } = b;
  return rest;
}

function formatPickupAtDdMmYyyy(d = new Date()) {
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

/** LionWheel accepts em dash when street or house number is unknown. */
function lwDestinationStreet(street) {
  const s = String(street ?? '').trim();
  return s || '—';
}

function lwDestinationNumber(houseNumber) {
  const s = String(houseNumber ?? '').trim();
  return s || '—';
}

function recipientNameFromMission(mission) {
  const first = String(mission.firstName || '').trim();
  const last = String(mission.lastName || '').trim();
  const combined = [first, last].filter(Boolean).join(' ').trim();
  if (combined) return combined;
  return String(mission.fullName || '').trim();
}

/** Pickup stores Israel pickup location on senderAddress; empty_box uses address. */
export function missionAddressForLionWheel(mission, missionType) {
  if (!mission) return null;
  if (missionType === 'pickup') {
    return mission.senderAddress || mission.address || null;
  }
  return mission.address || null;
}

/** True when city + name + phone are present — required before calling LionWheel create. */
export function missionHasLionWheelAddress(mission, missionType) {
  const addr = missionAddressForLionWheel(mission, missionType);
  if (!addr || typeof addr !== 'object') return false;
  const city = String(addr.city || '').trim();
  const name = recipientNameFromMission(mission);
  const phone = String(mission.customerPhone || '').trim();
  return !!(city && name && phone);
}

function buildEmptyBoxNotes(mission) {
  const boxes = (mission.boxSelection?.large || 0) + (mission.boxSelection?.small || 0);
  const base = `משלוח ${boxes} ארגזים ריקים`;
  const extra = String(mission.notes || '').trim();
  return extra ? `${base} | ${extra}` : base;
}

function lineItemsFromBoxSelection(boxSelection) {
  const large = boxSelection?.large || 0;
  const small = boxSelection?.small || 0;
  const items = [];
  if (large > 0) {
    items.push({
      name: 'ISA-BOX-70',
      quantity: String(large),
      sku: 'ISA-BOX-70',
      notes: 'Large empty box 45×45×70 cm',
    });
  }
  if (small > 0) {
    items.push({
      name: 'ISA-BOX-35',
      quantity: String(small),
      sku: 'ISA-BOX-35',
      notes: 'Small empty box 45×45×35 cm',
    });
  }
  return items.length ? items : undefined;
}

/** Pickup: packed boxes from customer + optional empty boxes (same SKUs as empty_box flow). */
function lineItemsForPickupMission(mission) {
  const items = [];
  const pickupCount = mission.pickupBoxCount ?? 0;
  if (pickupCount > 0) {
    items.push({
      name: 'ISA-BOX-70',
      quantity: String(pickupCount),
      sku: 'ISA-BOX-70',
      notes: 'Packed boxes — pickup from customer',
    });
  }
  if (mission.bringBoxes) {
    const emptyLines = lineItemsFromBoxSelection(mission.boxSelection);
    if (emptyLines) items.push(...emptyLines);
  }
  return items.length ? items : undefined;
}

/**
 * Build notes string for LionWheel based on type and box counts.
 * type: 'empty' | 'pickup'
 */
function buildNotesFromRequest({ type, boxes = 0, emptyBoxes = 0, notes = '' }) {
  let base;
  if (!type) {
    base = boxes > 0 ? `${boxes} ארגזים` : 'משלוח';
  } else if (type === 'empty') {
    base = `משלוח ${boxes} ארגזים ריקים`;
  } else if (emptyBoxes > 0) {
    base = `איסוף ${boxes} ארגזים + ${emptyBoxes} ארגזים ריקים`;
  } else {
    base = `איסוף ${boxes} ארגזים`;
  }
  const extra = String(notes || '').trim();
  return extra ? `${base} | ${extra}` : base;
}

/**
 * LionWheel account for an integration destination. Only India has its own account;
 * every other destination country is opened in the Thailand account.
 */
export function lionWheelAccountForDestination(destination) {
  return String(destination || '').trim().toLowerCase() === 'india' ? 'india' : 'thailand';
}

/** The courier collects money only for cash, so the amount is written only then. */
function paymentNote(method, amount) {
  if (method === 'credit') return 'תשלום באשראי';
  if (method !== 'cash') return '';
  return Number(amount) > 0 ? `לגבות ₪${Number(amount)} במזומן` : 'תשלום במזומן';
}

function timeWindowNote(from, to) {
  if (from && to) return `להגיע בין ${from} ל-${to}`;
  if (from) return `להגיע החל מ-${from}`;
  if (to) return `להגיע עד ${to}`;
  return '';
}

/**
 * Build a LionWheel tasks/create payload from the POST /api/lionwheel/create request body.
 * @param {{ orderId, type, boxes, emptyBoxes, city, street, number, name, phone, destination }} body
 * destination: 'thailand' | 'india' — determines which API key + company_id to embed
 */
export function buildLionWheelPayloadFromRequest(body) {
  const {
    orderId,
    type,
    boxes = 0,
    emptyBoxes = 0,
    city,
    street,
    number: houseNumber,
    name,
    phone,
    destination,
    pickupDate,
    timeFrom,
    timeTo,
    notes: customerNotes,
    paymentMethod,
    amount,
  } = body;

  const creds = getLionWheelCredentials(lionWheelAccountForDestination(destination));

  const payload = {
    // pickupDate is YYYY-MM-DD; LionWheel takes dd/mm/yyyy and defaults to today
    pickup_at: pickupDate ? String(pickupDate).split('-').reverse().join('/') : formatPickupAtDdMmYyyy(),
    original_order_id: String(orderId ?? '').trim() || `INT-${Date.now()}`,
    destination_city: String(city || '').trim(),
    destination_street: lwDestinationStreet(street),
    destination_number: lwDestinationNumber(houseNumber),
    destination_recipient_name: String(name || '').trim(),
    destination_phone: String(phone || '').trim(),
    // LionWheel drops earliest/latest for our customer tokens, so the courier gets the window in the notes
    notes: buildNotesFromRequest({
      type,
      boxes,
      emptyBoxes,
      notes: [paymentNote(paymentMethod, amount), timeWindowNote(timeFrom, timeTo), String(customerNotes || '').trim()]
        .filter(Boolean)
        .join(' | '),
    }),
  };

  if (creds?.companyId) payload.company_id = creds.companyId;
  if (boxes > 0) payload.packages_quantity = boxes;
  if (timeFrom) payload.earliest = timeFrom;
  if (timeTo) payload.latest = timeTo;

  return payload;
}

/**
 * Send a payload directly to LionWheel and return normalized result.
 * @param {object} payload — already built payload
 * @param {string} destination — 'thailand' | 'india' — selects which API key to use
 */
export async function sendLionWheelCreatePayload(payload, destination) {
  const destNorm = String(destination ?? '').trim().toLowerCase();
  if (destNorm !== 'india' && destNorm !== 'thailand') {
    const got =
      destination == null || String(destination).trim() === '' ? '(none)' : String(destination).trim();
    return {
      skipped: true,
      reason: `Missing or invalid LionWheel destination (india|thailand); got: ${got}`,
    };
  }
  const creds = getLionWheelCredentials(destNorm);
  if (!creds) {
    return { skipped: true, reason: `No LionWheel credentials for destination: ${destNorm}` };
  }
  const { key } = creds;

  const url = `${LIONWHEEL_BASE}/tasks/create?key=${encodeURIComponent(key)}`;
  let res;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), LIONWHEEL_FETCH_TIMEOUT_MS);
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (e) {
    const msg =
      e.name === 'AbortError'
        ? `LionWheel request timed out after ${LIONWHEEL_FETCH_TIMEOUT_MS / 1000}s`
        : e.message || 'LionWheel network error';
    return { ok: false, status: 0, error: msg };
  } finally {
    clearTimeout(timeout);
  }

  const rawText = await res.text();
  let data = null;
  if (rawText) {
    try { data = JSON.parse(rawText); } catch { data = null; }
  }

  if (!res.ok) {
    return { ok: false, status: res.status, error: lionWheelErrorMessage(res.status, data, rawText) };
  }

  const taskIdNum = extractTaskIdFromLionWheelCreateResponse(data);

  return {
    ok: true,
    taskId: taskIdNum,
    publicId: data?.public_id ?? data?.task?.public_id ?? null,
    destinationRegionStr: data?.destination_region_str ?? data?.task?.destination_region_str ?? null,
    label: data?.label ?? data?.task?.label ?? null,
    barcode: data?.barcode ?? data?.task?.barcode ?? null,
    trackingLink: data?.tracking_link ?? data?.task?.tracking_link ?? null,
  };
}

/** LionWheel docs: root `task_id`; some gateways nest under `task`. */
function extractTaskIdFromLionWheelCreateResponse(data) {
  if (data == null || typeof data !== 'object') return undefined;
  const raw =
    data.task_id ??
    data.taskId ??
    data.task?.id ??
    data.task?.task_id;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const n = parseInt(String(raw ?? '').replace(/\s/g, ''), 10);
  return Number.isFinite(n) ? n : undefined;
}


function lionWheelErrorMessage(status, data, rawText) {
  if (data && typeof data === 'object') {
    const msg =
      data.error ||
      data.message ||
      data.errors ||
      (Array.isArray(data.base) ? data.base.join('; ') : null);
    if (typeof msg === 'string' && msg.trim()) return msg.trim();
    try {
      return JSON.stringify(data);
    } catch {
      return rawText || `HTTP ${status}`;
    }
  }
  return (rawText && String(rawText).trim()) || `HTTP ${status}`;
}

/** @param {unknown} raw */
function lionWheelRegionIdFromField(raw) {
  if (raw == null || String(raw).trim() === '') return null;
  const s = String(raw).trim().toLowerCase();
  return s === 'india' || s === 'thailand' ? s : null;
}

/**
 * LionWheel has two API accounts (india | thailand). Region lives on mission.country; shippingDestination is null for storage and must not appear on LW payloads.
 */
export function lionWheelDestinationFromMission(mission) {
  if (!mission) return null;
  return (
    lionWheelRegionIdFromField(mission.shippingDestination) ??
    lionWheelRegionIdFromField(mission.country)
  );
}

/** Real API returns status as string enum (e.g. ASSIGNED); README lists numeric codes. */
const LIONWHEEL_API_STATUS_STRING = {
  UNASSIGNED: 0,
  ASSIGNED: 1,
  ACTIVE: 2,
  COMPLETED: 3,
  CANCELED: 4,
  CANCELLED: 4,
  ROUNDTRIP_DELIVERED: 5,
  IN_INVENTORY: 6,
  OUT_INVENTORY: 7,
  FAILED: 8,
  FINAL_FAILED: 9,
  IN_TRANSFER: 10,
};

/** Maps LionWheel numeric or string status (e.g. ASSIGNED) to internal 0–10 code. Exported for Make webhook handler. */
export function lionWheelApiStatusToNum(raw) {
  if (raw == null) return NaN;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const s = String(raw).trim().toUpperCase();
  if (Object.prototype.hasOwnProperty.call(LIONWHEEL_API_STATUS_STRING, s)) {
    return LIONWHEEL_API_STATUS_STRING[s];
  }
  const n = parseInt(raw, 10);
  return Number.isFinite(n) ? n : NaN;
}

/** LionWheel `tasks/show` numeric status when the task is completed (README / API). */
export const LIONWHEEL_TASK_STATUS_COMPLETED = 3;

/** Unlikely to change — skipped by bulk sync unless `includeTerminal`. */
export const LIONWHEEL_TERMINAL_TASK_STATUSES = new Set([3, 4, 5, 9]);

/** LionWheel task status → label (tasks/show response per README). */
export function lionWheelTaskStatusLabel(status) {
  const labels = {
    0: 'Unassigned',
    1: 'Assigned',
    2: 'Active',
    3: 'Completed',
    4: 'Canceled',
    5: 'Roundtrip delivered',
    6: 'In inventory',
    7: 'Out inventory',
    8: 'Failed',
    9: 'Final failed',
    10: 'In transfer',
  };
  if (typeof status !== 'number' || !Number.isFinite(status)) return '—';
  return labels[status] ?? `Status ${status}`;
}

function extractTaskStatusFromShowPayload(data) {
  if (data == null) return NaN;
  if (Array.isArray(data)) {
    for (const row of data) {
      if (row && typeof row === 'object') {
        const n = extractTaskStatusFromShowPayload(row);
        if (Number.isFinite(n)) return n;
      }
    }
    return NaN;
  }
  if (typeof data !== 'object') return NaN;
  if (data.task && typeof data.task === 'object' && data.task.status != null) {
    const n = lionWheelApiStatusToNum(data.task.status);
    if (Number.isFinite(n)) return n;
  }
  if (Array.isArray(data.tasks)) {
    const n = extractTaskStatusFromShowPayload(data.tasks);
    if (Number.isFinite(n)) return n;
  }
  const candidates = [
    data.status,
    data.task_status,
    data.delivery_status,
    data.task?.status,
    data.delivery?.status,
    data.attributes?.status,
    data.data?.status,
    data.meta?.status,
  ];
  for (const raw of candidates) {
    if (raw == null) continue;
    const n = lionWheelApiStatusToNum(raw);
    if (Number.isFinite(n)) return n;
  }
  return NaN;
}

/**
 * Normalize Make.com / LionWheel webhook JSON → task id + numeric status for mission merge.
 * Supports root-level `id` / `status` (e.g. `{ id: 123, status: "ACTIVE" }`) when `task` is absent.
 */
export function extractLionWheelWebhookFields(body) {
  const b = body && typeof body === 'object' ? body : {};
  const nested = b.task || b.data || b.payload || {};

  const taskIdRaw =
    b.task_id ??
    b.taskId ??
    nested.task_id ??
    nested.id ??
    nested.task?.id ??
    b.id;

  const tid =
    typeof taskIdRaw === 'number' && Number.isFinite(taskIdRaw)
      ? taskIdRaw
      : parseInt(String(taskIdRaw ?? '').replace(/\s/g, ''), 10);

  const statusRaw =
    nested.status ??
    nested.task?.status ??
    b.task?.status ??
    b.status;

  let taskStatusNum = lionWheelApiStatusToNum(statusRaw);
  if (!Number.isFinite(taskStatusNum)) {
    taskStatusNum = extractTaskStatusFromShowPayload(b);
  }

  const orderIdCoerced =
    nested.order_id != null && String(nested.order_id).trim()
      ? String(nested.order_id).trim()
      : b.order_id != null && String(b.order_id).trim()
        ? String(b.order_id).trim()
        : null;

  const missionIdHint =
    (typeof b.original_order_id === 'string' && b.original_order_id.trim()) ||
    (typeof b.wp_order_id === 'string' && b.wp_order_id.trim()) ||
    (typeof nested.wp_order_id === 'string' && nested.wp_order_id.trim()) ||
    (typeof b.mission_id === 'string' && b.mission_id.trim()) ||
    orderIdCoerced;

  return {
    taskId: Number.isFinite(tid) ? tid : null,
    taskStatusNum: Number.isFinite(taskStatusNum) ? taskStatusNum : null,
    missionIdHint,
  };
}

/**
 * LionWheel sends only the driver number. Names copied from the Get Packing driver list on
 * 2026-12-31; a driver added later shows as a number until added here.
 */
const LIONWHEEL_DRIVER_NAMES = {
  7709: 'שמעון אפרת',
  11887: 'שרון דוידיאן',
  11888: 'לירן פלד',
  12088: 'ואדים טין',
  12834: 'א. יהונתן רייטן',
  20395: 'איגור פורץ',
  20479: 'שלומי סלמן',
  22344: 'ISA-EXPRESS',
  30194: 'אסף מייזיליק',
  30399: 'נבו באקו',
  31311: 'אמרי שחר',
  33530: 'מישקה zaytzev',
  40701: 'מרינה טימופיי',
};

/**
 * Assigned driver as sent by a LionWheel webhook. Returns null when the payload says nothing about
 * the driver, and `{ driverId: null, driverName: null }` when it says the delivery has none.
 */
export function extractLionWheelDriver(body) {
  const b = body && typeof body === 'object' ? body : {};
  const sources = [b.task, b.data?.task, b.data, b.payload, b].filter((o) => o && typeof o === 'object');
  const text = (v) => (v == null ? null : String(v).trim().slice(0, 120) || null);
  let mentioned = false;
  for (const o of sources) {
    if (!['driver_id', 'driver_name', 'driver'].some((k) => k in o)) continue;
    mentioned = true;
    const d = o.driver && typeof o.driver === 'object' ? o.driver : {};
    const fullName = [d.first_name, d.last_name].filter(Boolean).join(' ');
    const driverId = text(o.driver_id ?? d.id);
    const driverName = text(o.driver_name ?? d.name ?? d.full_name ?? (fullName || null) ?? (typeof o.driver === 'string' ? o.driver : null));
    if (driverId || driverName) return { driverId, driverName: driverName || LIONWHEEL_DRIVER_NAMES[driverId] || null };
  }
  return mentioned ? { driverId: null, driverName: null } : null;
}

function companyQuerySuffix(companyId) {
  return companyId != null && companyId !== '' ? `&company_id=${encodeURIComponent(String(companyId))}` : '';
}

/**
 * LionWheel "Receiving delivery" (github.com/lionwheel/api README):
 *   Method: GET
 *   Url:    https://members.lionwheel.com/api/v1/tasks/show/?key=XXXXXX
 *   Payload: json  → identifies the task; use LionWheel task_id (integer returned from tasks/create).
 * In practice many clients send task_id as JSON body (POST) or as query task_id= on GET.
 *
 * Response fields include status (0–10), task_id, driver_id, …
 *
 * @param {string|number} taskId — LionWheel task_id from create response
 * @param {string} destination — india | thailand (selects API key / company_id)
 * @param {{ originalOrderId?: string }} [options] — optional fallback GET …/tasks/by_order_id/:order_id
 */
export async function fetchLionWheelTaskShow(taskId, destination, options = {}) {
  const { originalOrderId } = options || {};
  const creds = getLionWheelCredentials(destination);
  if (!creds) {
    return { ok: false, skipped: true, reason: 'No LionWheel credentials for destination' };
  }
  const key = encodeURIComponent(creds.key);
  const cq = companyQuerySuffix(creds.companyId);
  const tidStr = String(taskId).trim();
  const tidEnc = encodeURIComponent(tidStr);
  const numericId = parseInt(tidStr, 10);
  const baseQ = `key=${key}${cq}`;

  const taskIdPayload = JSON.stringify({
    task_id: Number.isFinite(numericId) ? numericId : tidStr,
    ...(creds.companyId != null ? { company_id: creds.companyId } : {}),
  });

  /** Live API: GET /tasks/{id}?key=&company_id= returns { task: { status: "ASSIGNED", ... } }. */
  const attempts = [
    { method: 'GET', url: `${LIONWHEEL_BASE}/tasks/show/${tidEnc}?${baseQ}` },
    { method: 'POST', url: `${LIONWHEEL_BASE}/tasks/show/?${baseQ}`, body: taskIdPayload },
    { method: 'POST', url: `${LIONWHEEL_BASE}/tasks/show?${baseQ}`, body: taskIdPayload },
    { method: 'GET', url: `${LIONWHEEL_BASE}/tasks/show/?${baseQ}&task_id=${tidEnc}` },
    { method: 'GET', url: `${LIONWHEEL_BASE}/tasks/show?${baseQ}&task_id=${tidEnc}` },
  ];

  const oid = originalOrderId != null ? String(originalOrderId).trim() : '';
  if (oid) {
    attempts.push({
      method: 'GET',
      url: `${LIONWHEEL_BASE}/tasks/by_order_id/${encodeURIComponent(oid)}?${baseQ}`,
    });
  }

  let lastFail = null;

  for (const a of attempts) {
    let res;
    try {
      res = await fetch(a.url, {
        method: a.method,
        headers: {
          Accept: 'application/json',
          ...(a.body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(a.body ? { body: a.body } : {}),
      });
    } catch (e) {
      lastFail = { ok: false, error: e.message || 'LionWheel network error' };
      continue;
    }
    const rawText = await res.text();
    let data = null;
    if (rawText) {
      try {
        data = JSON.parse(rawText);
      } catch {
        data = null;
      }
    }
    if (!res.ok) {
      lastFail = { ok: false, status: res.status, error: lionWheelErrorMessage(res.status, data, rawText) };
      continue;
    }
    const taskStatus = extractTaskStatusFromShowPayload(data);
    if (Number.isFinite(taskStatus)) {
      return { ok: true, taskStatus };
    }
    const hint = data && typeof data === 'object' ? JSON.stringify(data).slice(0, 220) : String(rawText || '').slice(0, 220);
    lastFail = { ok: false, error: `Missing status in LionWheel response (${a.method} ${a.url.split('?')[0]}) ${hint}` };
  }

  return lastFail || { ok: false, error: 'LionWheel tasks/show failed' };
}

/**
 * JSON body for POST /api/v1/tasks/create for an empty_box mission.
 * company_id and API key are chosen from destination (see lionWheelDestinationFromMission); shippingDestination is never sent to LionWheel.
 */
export function buildLionWheelCreatePayloadForEmptyBox(mission) {
  const dest = lionWheelDestinationFromMission(mission);
  const m = missionForLionWheelPayloadBuild(mission);
  const addr = m.address || {};
  const city = String(addr.city || '').trim();
  const street = lwDestinationStreet(addr.street);
  const destination_number = lwDestinationNumber(addr.houseNumber);
  const recipient = recipientNameFromMission(m);
  const phone = String(m.customerPhone || '').trim();

  const creds = getLionWheelCredentials(dest);
  const boxes = (m.boxSelection?.large || 0) + (m.boxSelection?.small || 0);

  const payload = {
    pickup_at: formatPickupAtDdMmYyyy(),
    original_order_id: m.id,
    destination_city: city,
    destination_street: street,
    destination_number,
    destination_recipient_name: recipient,
    destination_phone: phone,
    notes: buildEmptyBoxNotes(m),
  };

  if (creds?.companyId) payload.company_id = creds.companyId;
  if (boxes > 0) payload.packages_quantity = boxes;

  const lineItems = lineItemsFromBoxSelection(m.boxSelection);
  if (lineItems) payload.line_items = lineItems;

  const apt = addr.apartment != null && String(addr.apartment).trim() !== '' ? String(addr.apartment).trim() : '';
  if (apt) payload.destination_apartment = apt;
  const floor = addr.floor != null && String(addr.floor).trim() !== '' ? String(addr.floor).trim() : '';
  if (floor) payload.destination_floor = floor;

  const zipFromDisplay = String(addr.displayAddress || '').match(/\b(\d{5,7})\b/);
  if (zipFromDisplay) payload.destination_zip_code = zipFromDisplay[1];

  const lat = addr.lat != null ? Number(addr.lat) : NaN;
  const lng = addr.lng != null ? Number(addr.lng) : NaN;
  if (!Number.isNaN(lat) && !Number.isNaN(lng)) {
    payload.destination_latitude = lat;
    payload.destination_longitude = lng;
  }

  return payload;
}

/**
 * Create a LionWheel task for an empty_box mission (destination = customer delivery address).
 * @param {object} mission — stored mission with id, fullName, customerPhone, address, boxSelection
 * @returns {Promise<{ skipped?: true, reason?: string } | { ok: true, taskId, publicId, trackingLink, barcode, label, destinationRegionStr } | { ok: false, status: number, error: string }>}
 */
export async function createLionWheelTaskForEmptyBoxMission(mission) {
  const payload = buildLionWheelCreatePayloadForEmptyBox(mission);
  if (
    !payload.destination_city ||
    !payload.destination_recipient_name ||
    !payload.destination_phone
  ) {
    return {
      ok: false,
      status: 400,
      error: 'Missing required mission fields for LionWheel (city, name, phone)',
    };
  }
  return sendLionWheelCreatePayload(payload, lionWheelDestinationFromMission(mission));
}

/**
 * Create a LionWheel task for a pickup mission.
 * Uses the customer's address (mission.address) as the pickup/destination point,
 * same structure as empty_box missions.
 */
export async function createLionWheelTaskForPickupMission(mission) {
  const destination = lionWheelDestinationFromMission(mission);
  const m = missionForLionWheelPayloadBuild(mission);
  const addr = m.senderAddress || m.address || {};
  const city = String(addr.city || '').trim();
  const street = lwDestinationStreet(addr.street);
  const recipient = recipientNameFromMission(m);
  const phone = String(m.customerPhone || '').trim();

  if (!city || !recipient || !phone) {
    return { ok: false, status: 400, error: 'Missing pickup mission fields for LionWheel (city, name, phone)' };
  }

  const pickupBoxes = m.pickupBoxCount ?? 0;
  const emptyBoxes = m.bringBoxes
    ? (m.boxSelection?.large || 0) + (m.boxSelection?.small || 0)
    : 0;
  const creds = getLionWheelCredentials(destination);

  const payload = {
    pickup_at: formatPickupAtDdMmYyyy(),
    original_order_id: m.id,
    destination_city: city,
    destination_street: street,
    destination_number: lwDestinationNumber(addr.houseNumber),
    destination_recipient_name: recipient,
    destination_phone: phone,
    notes: buildNotesFromRequest({
      type: 'pickup',
      boxes: pickupBoxes,
      emptyBoxes,
      notes: m.notes,
    }),
  };

  if (creds?.companyId) payload.company_id = creds.companyId;
  if (pickupBoxes > 0) payload.packages_quantity = pickupBoxes;

  const lineItems = lineItemsForPickupMission(m);
  if (lineItems) payload.line_items = lineItems;

  const apt = addr.apartment != null && String(addr.apartment).trim() !== '' ? String(addr.apartment).trim() : '';
  if (apt) payload.destination_apartment = apt;
  const floor = addr.floor != null && String(addr.floor).trim() !== '' ? String(addr.floor).trim() : '';
  if (floor) payload.destination_floor = floor;

  const zipFromDisplay = String(addr.displayAddress || '').match(/\b(\d{5,7})\b/);
  if (zipFromDisplay) payload.destination_zip_code = zipFromDisplay[1];

  const lat = addr.lat != null ? Number(addr.lat) : NaN;
  const lng = addr.lng != null ? Number(addr.lng) : NaN;
  if (!Number.isNaN(lat) && !Number.isNaN(lng)) {
    payload.destination_latitude = lat;
    payload.destination_longitude = lng;
  }

  return sendLionWheelCreatePayload(payload, destination);
}

/**
 * Fetch current LionWheel task status and merge into mission.lionwheel when changed.
 * @returns {Promise<{ ok: true, changed: boolean, mission: object, prevStatus?: number, taskStatus: number, taskStatusLabel: string } | { ok: false, reason: string, error?: string }>}
 */
export async function refreshMissionLionWheelTaskStatus(mission) {
  const taskId = mission?.lionwheel?.taskId;
  if (taskId == null) return { ok: false, reason: 'no_task_id' };

  const destination = lionWheelDestinationFromMission(mission);
  if (!destination) return { ok: false, reason: 'no_destination' };

  const prevStatus = mission.lionwheel?.taskStatus;
  const result = await fetchLionWheelTaskShow(taskId, destination, { originalOrderId: mission.id });
  if (!result.ok) {
    return {
      ok: false,
      reason: 'fetch_failed',
      error: result.error || result.reason || 'LionWheel fetch failed',
    };
  }

  const taskStatus = result.taskStatus;
  const taskStatusLabel = lionWheelTaskStatusLabel(taskStatus);
  const changed = prevStatus !== taskStatus;
  const missionNext = changed
    ? {
        ...mission,
        lionwheel: {
          ...mission.lionwheel,
          taskStatus,
          taskStatusLabel,
          taskStatusFetchedAt: new Date().toISOString(),
          taskStatusFetchError: undefined,
          lastStatusSyncSource: 'api-sync',
        },
      }
    : mission;

  return { ok: true, changed, mission: missionNext, prevStatus, taskStatus, taskStatusLabel };
}
