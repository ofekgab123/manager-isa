import test from 'node:test';
import assert from 'node:assert/strict';
import { extractLionWheelDriver } from './lionwheel.js';

test('reads the driver from a nested task', () => {
  assert.deepEqual(extractLionWheelDriver({ task: { id: 1, driver_id: 7, driver_name: 'Dana' } }), {
    driverId: '7',
    driverName: 'Dana',
  });
});

test('reads a driver object at the root', () => {
  assert.deepEqual(extractLionWheelDriver({ id: 1, driver: { id: 9, first_name: 'Dana', last_name: 'Levi' } }), {
    driverId: '9',
    driverName: 'Dana Levi',
  });
});

test('clears the driver only when the payload says there is none', () => {
  assert.deepEqual(extractLionWheelDriver({ task: { driver_id: null } }), { driverId: null, driverName: null });
  assert.equal(extractLionWheelDriver({ task: { id: 1, status: 'ASSIGNED' } }), null);
});

test('names a known driver when LionWheel sends only the number', () => {
  assert.deepEqual(extractLionWheelDriver({ task: { driver_id: 12834 } }), { driverId: '12834', driverName: 'א. יהונתן רייטן' });
  assert.deepEqual(extractLionWheelDriver({ task: { driver_id: 999999 } }), { driverId: '999999', driverName: null });
});
