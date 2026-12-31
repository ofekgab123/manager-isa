import test from 'node:test';
import assert from 'node:assert/strict';
import { wantsLabelPage } from './labelPage.js';

test('a browser gets the print page, other clients and ?raw=1 get the file', () => {
  const browser = { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' };
  assert.equal(wantsLabelPage({ query: {}, headers: browser }), true);
  assert.equal(wantsLabelPage({ query: { raw: '1' }, headers: browser }), false);
  assert.equal(wantsLabelPage({ query: {}, headers: { accept: '*/*' } }), false);
  assert.equal(wantsLabelPage({ query: {}, headers: {} }), false);
});
