import test from 'node:test';
import assert from 'node:assert/strict';
import { invalidPdfUrl, processLabelNotifications } from './labelNotify.js';

const entry = (labelNotify) => ({
  id: 'L1',
  destination: 'kazakhstan',
  request: { orderId: '58727917', destination: 'kazakhstan', pdfUrl: 'https://example.com/label.pdf' },
  outcome: { success: true, taskId: 123 },
  ...(labelNotify ? { labelNotify } : {}),
});

/** Stands in for the pool: returns `pending`, records saved states, and lets the claim succeed or not. */
function fakeDb(pending, { claim = true } = {}) {
  const saved = [];
  return {
    saved,
    async query(sql, params) {
      if (sql.includes('SELECT data')) return { rows: pending.map((data) => ({ data })) };
      saved.push(params[1].state);
      return { rows: claim ? [{ id: params[0] }] : [] };
    },
  };
}

function run(taskStatus, { db = fakeDb([entry()]), send } = {}) {
  const messages = [];
  return processLabelNotifications({
    db,
    env: {},
    fetchTask: async () => ({ ok: true, taskStatus }),
    send: send || (async (m) => (messages.push(m), { waMessageId: 'wamid' })),
  }).then((result) => ({ result, messages, saved: db.saved }));
}

test('a completed pickup sends the driver the label link once', async () => {
  const { result, messages, saved } = await run(3);
  assert.equal(result.sent, 1);
  assert.deepEqual(messages, [{
    to: '0509849586',
    templateName: 'label_print_link',
    language: 'he',
    variables: ['58727917', 'https://example.com/label.pdf'],
    country: 'thailand',
  }]);
  assert.deepEqual(saved, ['sending', 'sent']);
});

test('nothing is sent before completion, and a canceled task is closed', async () => {
  const open = await run(1);
  assert.equal(open.messages.length, 0);
  assert.deepEqual(open.saved, []);
  const canceled = await run(4);
  assert.equal(canceled.messages.length, 0);
  assert.deepEqual(canceled.saved, ['skipped']);
});

test('an entry taken by another run is not sent again', async () => {
  const { result, messages } = await run(3, { db: fakeDb([entry()], { claim: false }) });
  assert.equal(result.sent, 0);
  assert.equal(messages.length, 0);
});

test('a send failure is saved for another attempt', async () => {
  const { result, saved } = await run(3, { send: async () => { throw new Error('template not approved'); } });
  assert.equal(result.failed, 1);
  assert.deepEqual(saved, ['sending', 'failed']);
});

test('pdfUrl must be an https link on a pickup', () => {
  assert.deepEqual(invalidPdfUrl({}), []);
  assert.deepEqual(invalidPdfUrl({ pdfUrl: 'https://example.com/a.pdf', type: 'pickup' }), []);
  assert.equal(invalidPdfUrl({ pdfUrl: 'http://example.com/a.pdf' }).length, 1);
  assert.equal(invalidPdfUrl({ pdfUrl: 'https://example.com/a b.pdf' }).length, 1);
  assert.equal(invalidPdfUrl({ pdfUrl: 'https://example.com/a.pdf', type: 'empty' }).length, 1);
});
