/**
 * Label PDFs sent through the integration API as `pdfFile` (base64).
 * The file is kept in the database and served from a link with an unguessable token.
 */
import { randomBytes } from 'crypto';

// Vercel rejects request bodies over 4.5 MB, and base64 adds a third
export const MAX_LABEL_PDF_BYTES = 3 * 1024 * 1024;

const NOT_A_PDF = 'pdfFile (a PDF file as base64, up to 3 MB) if provided';

/** @returns {{ errors: string[], buffer: Buffer|null }} */
export function parseLabelPdf({ pdfFile, type } = {}) {
  const fail = (message) => ({ errors: [message], buffer: null });
  if (pdfFile == null || pdfFile === '') return { errors: [], buffer: null };
  if (type === 'empty') return fail('pdfFile (only for a pickup, not for type empty)');
  if (typeof pdfFile !== 'string') return fail(NOT_A_PDF);

  const base64 = pdfFile.replace(/^data:application\/pdf;base64,/, '').replace(/\s/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return fail(NOT_A_PDF);

  const buffer = Buffer.from(base64, 'base64');
  if (buffer.length > MAX_LABEL_PDF_BYTES || buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
    return fail(NOT_A_PDF);
  }
  return { errors: [], buffer };
}

let tableReady = null;

function ensureTable(db) {
  tableReady ??= db
    .query(`
      CREATE TABLE IF NOT EXISTS label_files (
        token TEXT PRIMARY KEY,
        order_id TEXT,
        pdf BYTEA NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      ALTER TABLE label_files ENABLE ROW LEVEL SECURITY;
    `)
    .catch((e) => {
      tableReady = null;
      throw e;
    });
  return tableReady;
}

/** Stores the file and returns its public link. */
export async function saveLabelPdf(db, buffer, orderId, env = process.env) {
  await ensureTable(db);
  const token = randomBytes(24).toString('base64url');
  await db.query('INSERT INTO label_files (token, order_id, pdf) VALUES ($1, $2, $3)', [
    token,
    String(orderId ?? '').trim() || null,
    buffer,
  ]);
  const base = (env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '') || 'https://os.isa-express.com';
  return `${base}/api/labels/${token}.pdf`;
}

/** @returns {Promise<{ pdf: Buffer, orderId: string|null }|null>} */
export async function readLabelPdf(db, fileName) {
  const token = /^([A-Za-z0-9_-]{32})\.pdf$/.exec(String(fileName || ''))?.[1];
  if (!token) return null;
  await ensureTable(db);
  const { rows } = await db.query('SELECT pdf, order_id FROM label_files WHERE token = $1', [token]);
  return rows[0] ? { pdf: rows[0].pdf, orderId: rows[0].order_id } : null;
}
