import test from 'node:test';
import assert from 'node:assert/strict';
import { invalidPickupSchedule } from './pickupSchedule.js';
import { buildLionWheelPayloadFromRequest, lionWheelAccountForDestination } from './lionwheel.js';
import { invalidPayment } from './payment.js';

const base = { destination: 'india', city: 'Holon', name: 'A', phone: '050', number: '1' };

test('date and time window are sent to LionWheel', () => {
  const p = buildLionWheelPayloadFromRequest({ ...base, pickupDate: '2026-12-24', timeFrom: '10:00', timeTo: '13:00' });
  assert.equal(p.pickup_at, '24/12/2026');
  assert.equal(p.earliest, '10:00');
  assert.equal(p.latest, '13:00');
});

test('the time window is written in the courier notes', () => {
  const full = { ...base, type: 'pickup', boxes: 1, emptyBoxes: 1 };
  const notes = (extra) => buildLionWheelPayloadFromRequest({ ...full, ...extra }).notes;
  assert.equal(notes({ timeFrom: '09:00', timeTo: '12:00' }), 'איסוף 1 ארגזים + 1 ארגזים ריקים | להגיע בין 09:00 ל-12:00');
  assert.equal(notes({ timeFrom: '09:00' }), 'איסוף 1 ארגזים + 1 ארגזים ריקים | להגיע החל מ-09:00');
  assert.equal(notes({ timeTo: '12:00' }), 'איסוף 1 ארגזים + 1 ארגזים ריקים | להגיע עד 12:00');
  assert.equal(notes({}), 'איסוף 1 ארגזים + 1 ארגזים ריקים');
});

test('without schedule fields the task is for today with no window', () => {
  const p = buildLionWheelPayloadFromRequest(base);
  assert.match(p.pickup_at, /^\d{2}\/\d{2}\/\d{4}$/);
  assert.equal('earliest' in p, false);
  assert.equal('latest' in p, false);
});

test('bad schedule values are rejected', () => {
  assert.deepEqual(invalidPickupSchedule({}), []);
  assert.equal(invalidPickupSchedule({ pickupDate: '24/12/2026' }).length, 1);
  assert.equal(invalidPickupSchedule({ pickupDate: '2026-02-30' }).length, 1);
  assert.equal(invalidPickupSchedule({ timeFrom: '9:00', timeTo: '25:00' }).length, 2);
  assert.equal(invalidPickupSchedule({ timeFrom: '13:00', timeTo: '10:00' }).length, 1);
});

test('other destinations use the Thailand account and the note carries only the time window', () => {
  process.env.LIONWHEEL_KEY_THAILAND = 'x';
  process.env.LIONWHEEL_COMPANY_ID_THAILAND = '111';
  process.env.LIONWHEEL_KEY_INDIA = 'y';
  process.env.LIONWHEEL_COMPANY_ID_INDIA = '222';
  assert.equal(lionWheelAccountForDestination('kazakhstan'), 'thailand');
  assert.equal(lionWheelAccountForDestination('India'), 'india');
  const p = buildLionWheelPayloadFromRequest({ ...base, destination: 'kazakhstan', type: 'pickup', boxes: 2, timeFrom: '09:00', timeTo: '12:00' });
  assert.equal(String(p.company_id), '111');
  assert.equal(p.notes, 'איסוף 2 ארגזים | להגיע בין 09:00 ל-12:00');
});

test('free-text notes from the API are appended to the courier notes', () => {
  const p = buildLionWheelPayloadFromRequest({ ...base, type: 'pickup', boxes: 1, notes: 'קומה 3, להתקשר לפני' });
  assert.equal(p.notes, 'איסוף 1 ארגזים | קומה 3, להתקשר לפני');
});

test('payment is written in the courier notes before the time window', () => {
  const notes = (extra) => buildLionWheelPayloadFromRequest({ ...base, type: 'pickup', boxes: 1, ...extra }).notes;
  assert.equal(notes({ paymentMethod: 'cash', amount: 800, timeFrom: '09:00' }), 'איסוף 1 ארגזים | לגבות ₪800 במזומן | להגיע החל מ-09:00');
  assert.equal(notes({ paymentMethod: 'cash' }), 'איסוף 1 ארגזים | תשלום במזומן');
  assert.equal(notes({ paymentMethod: 'credit', amount: 800 }), 'איסוף 1 ארגזים | תשלום באשראי');
});

test('payment fields are validated', () => {
  assert.deepEqual(invalidPayment({}), []);
  assert.deepEqual(invalidPayment({ paymentMethod: 'cash', amount: '800' }), []);
  assert.equal(invalidPayment({ paymentMethod: 'bit' }).length, 1);
  assert.equal(invalidPayment({ paymentMethod: 'cash', amount: -5 }).length, 1);
  assert.equal(invalidPayment({ amount: 800 }).length, 1);
});
