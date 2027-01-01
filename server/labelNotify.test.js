import test from 'node:test';
import assert from 'node:assert/strict';
import { processLabelNotifications } from './labelNotify.js';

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

test('the label goes to the assigned driver, else to the default number', async () => {
  const sendTo = async (driver, phones) => {
    const messages = [];
    await processLabelNotifications({
      db: fakeDb([{ ...entry(), ...(driver ? { driver } : {}) }]),
      env: { LABEL_DRIVER_PHONE: 'default', LABEL_DRIVER_PHONES: phones },
      fetchTask: async () => ({ ok: true, taskStatus: 3 }),
      send: async (m) => (messages.push(m), { waMessageId: 'wamid' }),
    });
    return messages[0].to;
  };
  assert.equal(await sendTo({ driverId: '7' }, '{"7":"driver-seven"}'), 'driver-seven');
  assert.equal(await sendTo({ driverId: '8' }, '{"7":"driver-seven"}'), 'default');
  assert.equal(await sendTo(null, '{"7":"driver-seven"}'), 'default');
  assert.equal(await sendTo({ driverId: '7' }, 'not json'), 'default');
});

test('our label file is attached, and the link is sent while the file template is not approved', async () => {
  const pdfUrl = 'https://os.isa-express.com/api/labels/abc.pdf';
  const ours = () => fakeDb([{ ...entry(), request: { orderId: '7', destination: 'india', pdfUrl } }]);

  const attached = await run(3, { db: ours() });
  assert.equal(attached.messages[0].templateName, 'label_print_file');
  assert.deepEqual(attached.messages[0].variables, ['7']);
  assert.deepEqual(attached.messages[0].document, { link: `${pdfUrl}?raw=1`, filename: 'label-7.pdf' });

  const tried = [];
  const pending = await run(3, {
    db: ours(),
    send: async (m) => {
      tried.push(m.templateName);
      if (m.document) throw new Error('WhatsApp API error: (#132001) Template name does not exist in the translation');
      return { waMessageId: 'wamid' };
    },
  });
  assert.deepEqual(tried, ['label_print_file', 'label_print_link']);
  assert.equal(pending.result.sent, 1);

  const broken = await run(3, { db: ours(), send: async () => { throw new Error('WhatsApp API error: (#131000) Something went wrong'); } });
  assert.equal(broken.result.failed, 1);
});
