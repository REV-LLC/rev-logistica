import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { loadTransportModule } from './test-support.cjs';

const { canCorrectRemission, correctionRequest, correctionSelection, correctionRecoveryKey, saveCorrectionRecovery, readCorrectionRecovery } = loadTransportModule('./remission-correction.ts');
const document = { id: 'doc', type: 'REMISSION', status: 'CONFIRMED', customerWorksiteId: 'origin', docDate: '2026-09-08T13:37:00.000Z',
  items: [{ id: 'serial', assetId: 'wrong', skuId: null, quantity: null, sourceWarehouseId: 'original-source' }, { id: 'bulk', assetId: null, skuId: 'sku', quantity: '28' }] };

test('only office/admin confirmed remissions expose historical correction', () => {
  for (const role of ['ADMIN', 'OFFICE']) assert.equal(canCorrectRemission(document, role), true);
  for (const role of ['DRIVER', 'EMPLOYEE', 'OPERATOR', 'WAREHOUSE_TABLET', null]) assert.equal(canCorrectRemission(document, role), false);
  for (const change of [{ status: 'DRAFT' }, { status: 'VOID' }, { type: 'RETURN' }, { type: 'ADJUSTMENT' }]) assert.equal(canCorrectRemission({ ...document, ...change }, 'ADMIN'), false);
});

test('request changes only the chosen site/assets, never dates, quantities, origins or actor', () => {
  const selected = { serial: { assetId: 'correct', label: 'Vibrocompactador QA' }, bulk: { assetId: 'not-serial', label: 'No disponible' }, unknown: { assetId: 'other', label: 'Extra' } };
  const request = correctionRequest(document, '  Error de selección según soporte original.  ', 'target', selected, 'request');
  assert.deepEqual(request, { requestId: 'request', reason: 'Error de selección según soporte original.', customerWorksiteId: 'target', replacements: [{ itemId: 'serial', assetId: 'correct' }] });
  assert.equal(document.items[0].sourceWarehouseId, 'original-source');
  assert.equal(document.items[1].quantity, '28');
  assert.equal(document.docDate, '2026-09-08T13:37:00.000Z');
  assert.deepEqual(correctionRequest(document, 'Solo se corrige la obra.', 'target', {}, 'r'), { requestId: 'r', reason: 'Solo se corrige la obra.', customerWorksiteId: 'target' });
});

test('empty/no-op proposals and incomplete reasons cannot be previewed', () => {
  for (const reason of ['', 'corto', 'a'.repeat(2001)]) assert.throws(() => correctionRequest(document, reason, 'target', {}, 'r'));
  assert.throws(() => correctionRequest(document, 'Motivo suficientemente largo.', 'origin', { serial: { assetId: 'wrong', label: 'Original' } }, 'r'));
  const selected = correctionSelection({ request: { replacements: [{ itemId: 'serial', assetId: 'correct' }] }, preview: { itemChanges: [{ itemId: 'serial', after: { label: 'Equipo correcto' } }] } });
  assert.deepEqual(selected, { serial: { assetId: 'correct', label: 'Equipo correcto' } });
});

test('recovery stores only an opaque ID and is scoped by actor and document', t => {
  const dom = new JSDOM('', { url: 'https://rev.example' });
  const previous = globalThis.window; globalThis.window = dom.window;
  t.after(() => { globalThis.window = previous; dom.window.close(); });
  const key = correctionRecoveryKey('doc', 'actor-a');
  saveCorrectionRecovery(key, 'correction-id');
  assert.equal(readCorrectionRecovery(key), 'correction-id');
  assert.equal(readCorrectionRecovery(correctionRecoveryKey('doc', 'actor-b')), null);
  assert.equal(readCorrectionRecovery(correctionRecoveryKey('other-document', 'actor-a')), null);
  assert.deepEqual(Object.values(dom.window.sessionStorage), ['correction-id']);
  saveCorrectionRecovery(key, null); assert.equal(readCorrectionRecovery(key), null);
});

test('official correction PDF uses the authenticated file route and refuses missing metadata', async () => {
  const paths = [], files = [];
  const { downloadRemissionCorrectionPdf } = loadTransportModule('./remission-correction-pdf.ts', {
    '@/lib/api': { apiBlob: async path => { paths.push(path); return new Blob(['pdf']); } },
    '@/lib/pdf-download': { downloadPdfBlob: (blob, filename) => files.push({ size: blob.size, filename }) },
  });
  await downloadRemissionCorrectionPdf('official-pdf', 'RM-QA-001');
  await downloadRemissionCorrectionPdf('old-pdf', 'RM-QA-001', true);
  assert.deepEqual(paths, ['/files/official-pdf/download', '/files/old-pdf/download']);
  assert.deepEqual(files.map(file => file.filename), ['RM-QA-001-corregida.pdf', 'RM-QA-001-anterior.pdf']);
  await assert.rejects(downloadRemissionCorrectionPdf(null, 'RM-QA'), /PDF oficial/);
  assert.equal(paths.length, 2);
});
