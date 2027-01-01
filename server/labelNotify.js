/**
 * When a pickup opened through the integration API with a label PDF is completed in LionWheel,
 * send the driver one WhatsApp template message with the label: the PDF itself when we host it and
 * the file template is approved, else the link to print it.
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

/** `LABEL_DRIVER_PHONES` is JSON of LionWheel driver number → WhatsApp number. */
function parseDriverPhones(raw) {
  if (!String(raw || '').trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    console.warn('[label-notify] LABEL_DRIVER_PHONES is not valid JSON');
    return {};
  }
}

/** Saved by the driver webhook on the API order's log entry, keyed by the LionWheel task. */
export async function saveApiOrderDriver(db, taskId, driver) {
  const { rowCount } = await db.query(
    `UPDATE lw_integration_logs SET data = jsonb_set(data, '{driver}', $2::jsonb)
     WHERE data->'outcome'->>'taskId' = $1`,
    [String(taskId), JSON.stringify(driver)],
  );
  return rowCount > 0;
}

export function labelNotifyConfig(env = process.env) {
  return {
    // The driver that LionWheel assigns to API orders (Get Packing)
    driverPhones: parseDriverPhones(env.LABEL_DRIVER_PHONES),
    // Used when the assigned driver is unknown or has no number in LABEL_DRIVER_PHONES
    phone: (env.LABEL_DRIVER_PHONE || '').trim() || '0509849586',
    templateName: (env.LABEL_TEMPLATE_NAME || '').trim() || 'label_print_link',
    fileTemplateName: (env.LABEL_FILE_TEMPLATE_NAME || '').trim() || 'label_print_file',
    language: (env.LABEL_TEMPLATE_LANGUAGE || '').trim() || 'he',
  };
}

// Meta's codes for a template that cannot be sent: not approved yet, paused, disabled
const TEMPLATE_UNAVAILABLE = /\b(132001|132015|132016)\b/;

async function sendLabel(send, config, { to, orderId, pdfUrl, country }) {
  const base = { to, language: config.language, country };
  // Only our own label files: Meta fetches the file later, so a bad link would fail after we report "sent"
  if (/\/api\/labels\/[^/?]+\.pdf$/.test(pdfUrl)) {
    try {
      return await send({
        ...base,
        templateName: config.fileTemplateName,
        variables: [orderId],
        document: { link: `${pdfUrl}?raw=1`, filename: `label-${orderId}.pdf` },
      });
    } catch (e) {
      if (!TEMPLATE_UNAVAILABLE.test(e.message || '')) throw e;
    }
  }
  return send({ ...base, templateName: config.templateName, variables: [orderId, pdfUrl] });
}

const PENDING_SQL = `
  SELECT data FROM lw_integration_logs
  WHERE COALESCE(data->'request'->>'pdfUrl', '') <> ''
    AND data->'outcome'->>'success' = 'true'
    AND data->>'receivedAt' > $1
    AND ($3::text IS NULL OR data->'outcome'->>'taskId' = $3)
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
  onlyTaskId = null,
}) {
  const config = labelNotifyConfig(env);
  const since = new Date(now.getTime() - 45 * 24 * 60 * 60 * 1000).toISOString();
  const { rows } = await db.query(PENDING_SQL, [since, LABEL_NOTIFY_MAX_ATTEMPTS, onlyTaskId == null ? null : String(onlyTaskId)]);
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
      const { waMessageId } = await sendLabel(send, config, {
        to: String(config.driverPhones[data.driver?.driverId] || config.phone),
        orderId: data.request.orderId || String(taskId),
        pdfUrl: data.request.pdfUrl,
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
