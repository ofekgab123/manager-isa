import test from 'node:test';
import assert from 'node:assert/strict';
import { invalidPickupSchedule } from './pickupSchedule.js';
import { buildLionWheelPayloadFromRequest } from './lionwheel.js';

const base = { destination: 'india', city: 'Holon', name: 'A', phone: '050', number: '1' };

test('date and time window are sent to LionWheel', () => {
  const p = buildLionWheelPayloadFromRequest({ ...base, pickupDate: '2026-12-24', timeFrom: '10:00', timeTo: '13:00' });
  assert.equal(p.pickup_at, '24/12/2026');
  assert.equal(p.earliest, '10:00');
  assert.equal(p.latest, '13:00');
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
