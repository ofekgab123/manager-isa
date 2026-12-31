/**
 * When a pickup opened through the integration API with a `pdfUrl` is completed in LionWheel,
 * send the driver one WhatsApp template message with the link to print the label.
 * State is kept on the integration log entry (`data.labelNotify`).
 */
import {
  LIONWHEEL_TASK_STATUS_COMPLETED,
  LIONWHEEL_TERMINAL_TASK_STATUSES,
  fetchLionWheelTaskShow,
  lionWheelAccountForDestination,
} from './lionwheel.js';
import { sendTemplateMessage } from './whatsapp.js';

export const LABEL_NOTIFY_MAX_ATTEMPTS = 5;

export function invalidPdfUrl({ pdfUrl, type } = {}) {
  if (pdfUrl == null || pdfUrl === '') return [];
  const ok = typeof pdfUrl === 'string' && pdfUrl.length <= 1000 && /^https:\/\/[^\s]+$/.test(pdfUrl);
  if (!ok) return ['pdfUrl (https link, up to 1000 characters) if provided'];
  if (type === 'empty') return ['pdfUrl (only for a pickup, not for type empty)'];
  return [];
}

export function labelNotifyConfig(env = process.env) {
  return {
    // The driver that LionWheel assigns to API orders (Get Packing)
    phone: (env.LABEL_DRIVER_PHONE || '').trim() || '0509849586',
    templateName: (env.LABEL_TEMPLATE_NAME || '').trim() || 'label_print_link',
    language: (env.LABEL_TEMPLATE_LANGUAGE || '').trim() || 'he',
  };
}

const PENDING_SQL = `
  SELECT data FROM lw_integration_logs
  WHERE COALESCE(data->'request'->>'pdfUrl', '') <> ''
    AND data->'outcome'->>'success' = 'true'
    AND data->>'receivedAt' > $1
    AND (data->'labelNotify' IS NULL
      OR (data->'labelNotify'->>'state' = 'failed' AND (data->'labelNotify'->>'attempts')::int < $2))
  ORDER BY data->>'receivedAt'
  LIMIT 100
`;

// Only one run can move an entry to `sending`, so overlapping runs do not send twice
const CLAIM_SQL = `
  UPDATE lw_integration_logs
  SET data = jsonb_set(data, '{labelNotify}', $2::jsonb)
  WHERE id = $1
    AND (data->'labelNotify' IS NULL OR data->'labelNotify'->>'state' = 'failed')
  RETURNING id
`;

const SAVE_SQL = `UPDATE lw_integration_logs SET data = jsonb_set(data, '{labelNotify}', $2::jsonb) WHERE id = $1`;

export async function processLabelNotifications({
  db,
  fetchTask = fetchLionWheelTaskShow,
  send = sendTemplateMessage,
  env = process.env,
  now = new Date(),
}) {
  const config = labelNotifyConfig(env);
  const since = new Date(now.getTime() - 45 * 24 * 60 * 60 * 1000).toISOString();
  const { rows } = await db.query(PENDING_SQL, [since, LABEL_NOTIFY_MAX_ATTEMPTS]);
  const result = { checked: 0, sent: 0, failed: 0, skipped: 0 };

  for (const { data } of rows) {
    const taskId = data.outcome?.taskId;
    if (!taskId) continue;
    const account = lionWheelAccountForDestination(data.request?.destination || data.destination);
    const task = await fetchTask(taskId, account);
    result.checked += 1;
    if (!task.ok) continue;

    const at = now.toISOString();
    if (task.taskStatus !== LIONWHEEL_TASK_STATUS_COMPLETED) {
      // Canceled or finally failed: there is no label to print
      if (LIONWHEEL_TERMINAL_TASK_STATUSES.has(task.taskStatus)) {
        await db.query(SAVE_SQL, [data.id, { state: 'skipped', taskStatus: task.taskStatus, at }]);
        result.skipped += 1;
      }
      continue;
    }

    const attempts = (data.labelNotify?.attempts || 0) + 1;
    const claim = await db.query(CLAIM_SQL, [data.id, { state: 'sending', attempts, at }]);
    if (!claim.rows.length) continue;

    try {
      const { waMessageId } = await send({
        to: config.phone,
        templateName: config.templateName,
        language: config.language,
        variables: [data.request.orderId || String(taskId), data.request.pdfUrl],
        country: account,
      });
      await db.query(SAVE_SQL, [data.id, { state: 'sent', attempts, at, waMessageId }]);
      result.sent += 1;
    } catch (e) {
      await db.query(SAVE_SQL, [data.id, { state: 'failed', attempts, at, error: String(e.message || e).slice(0, 300) }]);
      console.warn('[label-notify]', data.id, e.message || e);
      result.failed += 1;
    }
  }
  return result;
}
