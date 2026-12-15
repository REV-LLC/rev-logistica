import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { loadTransportModule } from './test-support.cjs';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://rev.example' });
globalThis.window = dom.window; globalThis.document = dom.window.document;
const mounts = [];
afterEach(async () => { for (const { root, element } of mounts.splice(0)) { await act(() => root.unmount()); element.remove(); } window.sessionStorage.clear(); });
class ApiError extends Error { constructor(status, message) { super(message); this.status = status; } }
const request = { requestId: 'request-1', reason: 'El soporte original muestra otra obra.', customerWorksiteId: 'target' };
const preview = { before: {}, after: {}, itemChanges: [], siteChange: null, inventoryEffects: [],
  annexes: [{ draftId: 'annex-1', annexCode: '007111', siteId: 'origin', expectedRevision: 1, newRevision: 2, invoiceNumber: 'FE-QA', beforeTotals: { rentalNet: '1000' }, afterTotals: { rentalNet: '0' } }],
  blockers: [], warnings: [], preserved: { docDate: '2026-09-08T13:37:00Z', files: true, quantities: true }, pdf: { archivePrevious: true }, liveSites: [] };
const envelope = { id: 'correction-1', fingerprint: 'fingerprint-1', expiresAt: '2099-01-01T00:00:00Z', status: 'PREVIEW', confirmedAt: null, preview, request };
const result = { id: 'correction-1', status: 'APPLIED', documentId: 'doc', appliedAt: '2026-12-15T15:00:00Z', pdf: { fileId: 'pdf-new', archivedFileIds: ['pdf-old'] }, annexes: preview.annexes };
const context = { document: { id: 'doc', type: 'REMISSION', status: 'CONFIRMED', consecutive: 'RM-QA', docDate: preview.preserved.docDate, correctionVersion: 0,
 customerWorksiteId: 'origin', customerWorksite: { id: 'origin', alias: null, customer: { id: 'client', name: 'Cliente QA' }, worksite: { name: 'Origen QA' } }, items: [] },
 sites: [{ id: 'origin', alias: null, customer: { id: 'client', name: 'Cliente QA' }, worksite: { name: 'Origen QA' } }, { id: 'target', alias: null, customer: { id: 'client', name: 'Cliente QA' }, worksite: { name: 'Destino QA' } }], history: [] };

async function fixture({ role = 'OFFICE', response } = {}) {
  let state, applied = 0; const calls = [];
  const hook = loadTransportModule('./use-remission-correction.ts', {
    '@/lib/auth': { getCurrentUserRole: () => role, getCurrentUserSession: () => ({ sub: 'actor' }) },
    '@/lib/api': { ApiError, api: async (path, options = {}) => {
      calls.push({ path, method: options.method ?? 'GET', json: options.json });
      if (response) { const answer = await response(path, options, calls); if (answer !== undefined) return structuredClone(answer); }
      if (path.endsWith('/context')) return structuredClone(context);
      if (path.endsWith('/preview')) return structuredClone({ ...envelope, request: options.json });
      if (path.endsWith('/confirm')) return structuredClone(result);
      return structuredClone(envelope);
    } },
    './remission-correction-pdf': { downloadRemissionCorrectionPdf: async () => undefined },
  }).useRemissionCorrection;
  function Harness() { state = hook({ documentId: 'doc', opened: true, onApplied: async () => { applied++; } }); return null; }
  const element = document.createElement('div'); document.body.appendChild(element); const root = createRoot(element); mounts.push({ root, element });
  await act(async () => root.render(React.createElement(Harness)));
  return { get flow() { return state; }, calls, get applied() { return applied; } };
}
async function propose(f) { await act(() => { f.flow.setReason(request.reason); f.flow.setSiteId('target'); }); await act(() => f.flow.preview()); }
async function authorize(f) { await act(() => { f.flow.setAcknowledged(true); f.flow.setInvoicesAcknowledged(true); }); }

test('permissions prevent data loading for drivers and confirmation requires both acknowledgements', async () => {
  const denied = await fixture({ role: 'DRIVER' }); assert.equal(denied.flow.allowed, false); assert.deepEqual(denied.calls, []);
  const f = await fixture(); await propose(f);
  await act(() => f.flow.confirm()); assert.equal(f.calls.filter(call => call.path.endsWith('/confirm')).length, 0);
  await act(() => f.flow.setAcknowledged(true)); await act(() => f.flow.confirm());
  assert.equal(f.calls.filter(call => call.path.endsWith('/confirm')).length, 0);
  await act(() => f.flow.setInvoicesAcknowledged(true)); await act(() => f.flow.confirm());
  assert.equal(f.applied, 1); assert.equal(f.flow.result.id, result.id);
  assert.deepEqual(f.calls.find(call => call.path.endsWith('/confirm')).json, { fingerprint: 'fingerprint-1', acknowledgeInvoicedAnnexes: true });
});

test('network/storage failure retains the same ID/fingerprint and blocks editing until safe retry', async () => {
  let confirms = 0;
  const f = await fixture({ response: path => { if (path.endsWith('/confirm') && ++confirms === 1) throw new ApiError(503, 'Almacenamiento no disponible'); } });
  await propose(f); await authorize(f); await act(() => f.flow.confirm());
  assert.equal(f.flow.uncertain, true); assert.equal(f.flow.envelope.id, 'correction-1'); assert.equal(f.flow.invalidate(), false);
  assert.equal(window.sessionStorage.getItem('rev.remission-correction:actor:doc'), 'correction-1');
  await act(() => f.flow.confirm());
  assert.equal(f.applied, 1); assert.equal(f.flow.result.status, 'APPLIED');
  const attempts = f.calls.filter(call => call.path.endsWith('/confirm'));
  assert.equal(attempts.length, 2); assert.equal(attempts[0].path, attempts[1].path); assert.deepEqual(attempts[0].json, attempts[1].json);
  assert.equal(f.calls.filter(call => call.path.endsWith('/preview')).length, 1);
  assert.equal(window.sessionStorage.length, 0);
});

test('conflict invalidates the preview and requires a new server preview rather than confirming blindly', async () => {
  const f = await fixture({ response: path => { if (path.endsWith('/confirm')) throw new ApiError(409, 'El documento cambió.'); } });
  await propose(f); await authorize(f); await act(() => f.flow.confirm());
  assert.equal(f.flow.envelope, null); assert.equal(f.flow.canConfirm, false); assert.equal(f.flow.uncertain, false);
  assert.match(f.flow.error, /nueva vista previa/); assert.equal(window.sessionStorage.length, 0);
  await act(() => f.flow.confirm()); assert.equal(f.calls.filter(call => call.path.endsWith('/confirm')).length, 1);
  await act(() => f.flow.preview()); assert.equal(f.calls.filter(call => call.path.endsWith('/preview')).length, 2);
});

test('recovery after a lost response reads the applied operation without replaying a mutation', async () => {
  window.sessionStorage.setItem('rev.remission-correction:actor:doc', 'correction-1');
  const f = await fixture({ response: path => path.endsWith('/correction-1') ? { ...envelope, status: 'APPLIED', result, confirmedAt: result.appliedAt } : undefined });
  assert.equal(f.flow.result.status, 'APPLIED'); assert.equal(f.applied, 1);
  assert.ok(f.calls.some(call => call.path.endsWith('/correction-1')));
  assert.ok(f.calls.every(call => call.method === 'GET')); assert.equal(window.sessionStorage.length, 0);
});

test('confirmed recovery remains locked and a double confirmation produces one request', async () => {
  window.sessionStorage.setItem('rev.remission-correction:actor:doc', 'correction-1');
  let resolveConfirm;
  const pending = new Promise(resolve => { resolveConfirm = resolve; });
  const f = await fixture({ response: path => path.endsWith('/correction-1') ? { ...envelope, confirmedAt: '2026-12-15T15:00:00Z' } : path.endsWith('/confirm') ? pending : undefined });
  assert.equal(f.flow.uncertain, true); assert.equal(f.flow.reason, request.reason); assert.equal(f.flow.invalidate(), false);
  await authorize(f);
  await act(async () => { const first = f.flow.confirm(); const second = f.flow.confirm(); resolveConfirm(result); await Promise.all([first, second]); });
  assert.equal(f.calls.filter(call => call.path.endsWith('/confirm')).length, 1); assert.equal(f.applied, 1);
});

test('preview retry reuses its intent requestId after network failure but later refresh is a new intent', async () => {
  let previews = 0;
  const f = await fixture({ response: path => { if (path.endsWith('/preview') && ++previews === 1) throw new Error('Load failed'); } });
  await propose(f); assert.equal(f.flow.envelope, null);
  await act(() => f.flow.preview());
  let calls = f.calls.filter(call => call.path.endsWith('/preview'));
  assert.equal(calls[0].json.requestId, calls[1].json.requestId);
  await act(() => f.flow.preview()); calls = f.calls.filter(call => call.path.endsWith('/preview'));
  assert.notEqual(calls[1].json.requestId, calls[2].json.requestId);
});


test('failed recovery locks editing and preserves the pending ID until the server result can be checked', async () => {
  window.sessionStorage.setItem('rev.remission-correction:actor:doc', 'correction-1');
  let unavailable = true;
  const f = await fixture({ response: path => {
    if (path.endsWith('/correction-1')) { if (unavailable) throw new Error('Network unavailable'); return { ...envelope, status: 'APPLIED', result }; }
  } });
  assert.equal(f.flow.uncertain, true); assert.equal(f.flow.pendingCorrectionId, 'correction-1');
  assert.equal(f.flow.invalidate(), false); assert.equal(f.flow.envelope, null);
  await act(() => f.flow.preview()); assert.equal(f.calls.filter(call => call.path.endsWith('/preview')).length, 0);
  unavailable = false; await act(() => f.flow.recover(f.flow.pendingCorrectionId));
  assert.equal(f.flow.result.status, 'APPLIED'); assert.equal(f.flow.pendingCorrectionId, null); assert.equal(f.applied, 1);
});


test('a conflict while checking a pending operation clears its preview before another confirmation', async () => {
  const f = await fixture({ response: path => { if (path.endsWith('/correction-1')) throw new ApiError(409, 'La propuesta cambió.'); } });
  await propose(f); await authorize(f); await act(() => f.flow.recover('correction-1'));
  assert.equal(f.flow.envelope, null); assert.equal(f.flow.pendingCorrectionId, null); assert.equal(f.flow.uncertain, false);
  assert.equal(f.flow.canConfirm, false); assert.match(f.flow.error, /nueva vista previa/); assert.equal(window.sessionStorage.length, 0);
  await act(() => f.flow.confirm()); assert.equal(f.calls.filter(call => call.path.endsWith('/confirm')).length, 0);
});
