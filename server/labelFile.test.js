import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_LABEL_PDF_BYTES, parseLabelPdf, readLabelPdf, saveLabelPdf } from './labelFile.js';

const pdf = Buffer.from('%PDF-1.4 test label');
const base64 = pdf.toString('base64');

test('accepts a base64 PDF, with or without a data: prefix', () => {
  for (const pdfFile of [base64, `data:application/pdf;base64,${base64}`]) {
    const { errors, buffer } = parseLabelPdf({ pdfFile, type: 'pickup' });
    assert.deepEqual(errors, []);
    assert.deepEqual(buffer, pdf);
  }
  assert.deepEqual(parseLabelPdf({}), { errors: [], buffer: null });
});

test('rejects anything else', () => {
  const tooBig = Buffer.concat([pdf, Buffer.alloc(MAX_LABEL_PDF_BYTES)]).toString('base64');
  const notPdf = Buffer.from('hello').toString('base64');
  for (const pdfFile of [notPdf, tooBig, 'https://example.com/a.pdf', 123]) {
    assert.equal(parseLabelPdf({ pdfFile }).errors.length, 1);
  }
  assert.match(parseLabelPdf({ pdfFile: base64, type: 'empty' }).errors[0], /pickup/);
});

test('saves the file and reads it back through its link', async () => {
  const files = new Map();
  const db = {
    async query(sql, params) {
      if (sql.includes('INSERT')) files.set(params[0], { order_id: params[1], pdf: params[2] });
      if (sql.includes('SELECT')) return { rows: files.has(params[0]) ? [files.get(params[0])] : [] };
      return { rows: [] };
    },
  };
  const url = await saveLabelPdf(db, pdf, '58727917', {});
  assert.match(url, /^https:\/\/os\.isa-express\.com\/api\/labels\/[A-Za-z0-9_-]{32}\.pdf$/);
  assert.deepEqual(await readLabelPdf(db, url.split('/').pop()), { pdf, orderId: '58727917' });
  assert.equal(await readLabelPdf(db, `${'a'.repeat(32)}.pdf`), null);
  assert.equal(await readLabelPdf(db, '../etc'), null);
});
