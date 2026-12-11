import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { inflateSync } from 'node:zlib';
import { loadTransportModule } from '../components/transport/test-support.cjs';

const { providerBalancePdfData, createProviderBalancePdf, providerBalancePdfFilename } = loadTransportModule('../../lib/provider-balance-pdf.ts');
const provider = { providerId: 'provider', providerName: 'Nombre anterior' };
const branding = { companyName: 'RENTA EQUIPOS DEL VALLE S.A.S.', logoUrl: `data:image/png;base64,${fs.readFileSync(new URL('../../public/branding/rev-logo.png', import.meta.url)).toString('base64')}` };
const base = { itemKey: 'sku:panel', reference: 'PANEL METÁLICO', identification: '', controlType: 'BULK', isImplement: false,
  ownerId: 'provider', ownerName: 'PROVEEDOR PEÑÓN', ownerCategory: 'PROVIDER', ownerWarehouseId: 'origin-1', ownerWarehouseName: 'Origen Norte',
  locationType: 'WORKSITE', locationId: 'site-1', locationName: 'Edificio Central', customerId: 'customer-1', customerName: 'CONSTRUCTORA UNO',
  worksiteName: 'Edificio Central', worksiteAlias: 'TORRE A', quantity: 5, source: 'INVENTORY' };
const report = rows => ({ report: 'providers', title: 'Saldos de proveedores', queriedAt: '2026-12-10T02:00:00Z',
  filters: { customer: null, worksite: null, provider: 'PROVEEDOR PEÑÓN', warehouse: null, ownership: 'PROVIDER' },
  scope: 'Inventario del proveedor en nuestras bodegas, obras y tránsito pendiente de entrega.', warnings: [], rowCount: rows.length, rows });
const fixture = () => report([
  base,
  { ...base, locationId: 'site-2', customerId: 'customer-2', customerName: 'CONSTRUCTORA DOS', quantity: 3 },
  { ...base, locationType: 'WAREHOUSE', locationId: 'own', locationName: 'Nuestra bodega', customerId: null, customerName: '', worksiteName: '', quantity: 2 },
  { ...base, locationType: 'TRANSIT', locationId: null, locationName: 'Pendiente de entrega al proveedor', quantity: 1 },
  { ...base, locationType: 'UNKNOWN', locationId: null, locationName: 'Sin ubicación', quantity: -1 },
  { ...base, itemKey: 'asset:001', reference: 'DEMOLEDOR', identification: '#001 / SERIAL-ABC', controlType: 'SERIAL', quantity: 1 },
  { ...base, ownerWarehouseId: 'origin-2', ownerWarehouseName: 'Origen Sur', quantity: 0.5 },
]);
async function inspect(blob) {
  const raw = Buffer.from(await blob.arrayBuffer()).toString('latin1');
  const streams = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map(match => {
    try { return inflateSync(Buffer.from(match[1], 'latin1')).toString('latin1'); } catch { return match[1]; }
  });
  return { raw, text: streams.join('\n'), pages: streams.filter(stream => stream.includes('Generado con FINGE')) };
}

test('summary reconciles all locations without merging origins or serialized identities', () => {
  const data = providerBalancePdfData(fixture(), provider);
  const summary = data.sections[0].rows;
  assert.equal(summary.length, 3);
  const panels = summary.find(row => row.reference.includes('Origen Norte'));
  assert.deepEqual([panels.warehouseQuantity, panels.worksiteQuantity, panels.transitQuantity, panels.unknownQuantity, panels.quantity], [2, 8, 1, -1, 10]);
  assert.ok(summary.some(row => row.reference.includes('SERIAL-ABC')));
  assert.ok(summary.some(row => row.reference.includes('Origen Sur') && row.quantity === 0.5));
  const sites = data.sections.filter(section => section.title.startsWith('En obra:'));
  assert.equal(sites.length, 2, 'same-name sites under different clients remain separate');
  assert.deepEqual(sites.map(section => section.description), ['Cliente: CONSTRUCTORA DOS', 'Cliente: CONSTRUCTORA UNO']);
  assert.ok(data.warnings.some(warning => warning.includes('negativos')));
  assert.equal(data.identity[0].value, 'PROVEEDOR PEÑÓN', 'snapshot name overrides a stale directory name');
  assert.equal(data.sections.slice(1).flatMap(section => section.rows).length, fixture().rows.length);
});

test('wrong supplier, incomplete snapshots, invalid amounts and cutoff dates cannot produce a report', () => {
  for (const data of [
    { ...fixture(), report: 'general' }, { ...fixture(), rowCount: 500 },
    report([{ ...base, ownerId: 'other-provider' }]), report([{ ...base, quantity: NaN }]),
    { ...fixture(), queriedAt: 'invalid-date' }, { ...fixture(), filters: { ...fixture().filters, provider: null } },
  ]) assert.throws(() => providerBalancePdfData(data, provider));
});

test('PDF includes summary, each client/worksite, all locations, signed balances, warning and cutoff', async () => {
  const data = fixture(); data.warnings.push('Revisar entrega pendiente.');
  const pdf = await inspect(await createProviderBalancePdf(data, provider, { branding }));
  for (const value of ['SALDOS CON PROVEEDOR', 'CONSTRUCTORA UNO', 'CONSTRUCTORA DOS', 'TORRE A', 'SERIAL-ABC', 'Origen Norte', 'Origen Sur', 'Nuestra bodega', 'confirmar', 'Revisar entrega pendiente.', '2026']) {
    assert.ok(pdf.text.includes(value), value);
  }
  assert.ok(pdf.text.includes('-1'));
  assert.ok(pdf.raw.includes('/Subtype /Image'));
  for (const value of ['sku:panel', 'asset:001', 'Nombre anterior']) assert.ok(!pdf.text.includes(value));
  assert.equal(providerBalancePdfFilename(data), 'REV-saldos-proveedor-proveedor-penon-2026-12-09.pdf');
});

test('large reports include the final reference, repeat provider/location context and number every page', async () => {
  const rows = Array.from({ length: 180 }, (_, index) => ({ ...base, itemKey: `sku:${index}`, reference: `REFERENCIA ${String(index).padStart(3, '0')}`, quantity: index + 1 }));
  const data = report(rows);
  assert.equal(providerBalancePdfData(data, provider).sections[0].rows.length, 180);
  const pdf = await inspect(await createProviderBalancePdf(data, provider, { branding }));
  assert.ok(pdf.pages.length > 6);
  assert.ok(pdf.text.includes('REFERENCIA 179'));
  for (const page of pdf.pages) assert.ok(page.includes('PROVEEDOR PE'), 'provider repeated on every page');
  assert.equal((pdf.text.match(/Generado con FINGE/g) ?? []).length, pdf.pages.length);
  const sitePages = pdf.pages.filter(page => page.includes('CONSTRUCTORA UNO'));
  assert.ok(sitePages.length > 2);
  for (const page of sitePages) assert.ok(page.includes('Identificaci'), 'location table headings repeated');
});

test('long descriptions and an empty balance produce complete readable documents', async () => {
  const empty = await inspect(await createProviderBalancePdf(report([]), provider, { branding }));
  assert.ok(empty.text.includes('Este proveedor no tiene saldos pendientes'));
  const long = report([{ ...base, reference: `${'DESCRIPCION EXTENSA '.repeat(400)}MARCADOR-FINAL`, quantity: 12345 }]);
  const pdf = await inspect(await createProviderBalancePdf(long, provider, { branding }));
  assert.ok(pdf.pages.length > 2);
  assert.equal((pdf.text.match(/MARCADOR-FINAL/g) ?? []).length, 2, 'reference appears completely in summary and detail');
  await assert.rejects(createProviderBalancePdf(fixture(), provider, { branding: { companyName: 'Test', logoUrl: 'data:text/plain,invalid' } }));
});

test('export requests a fresh provider-wide snapshot without inheriting screen filters', async () => {
  const calls = [], downloads = [];
  const { exportProviderBalancePdf } = loadTransportModule('../../lib/provider-balance-export.ts', {
    './balance-export': { getBalanceReport: async query => { calls.push(query); return fixture(); } },
    './provider-balance-pdf': { createProviderBalancePdf: async () => new Blob(['pdf']), providerBalancePdfFilename: () => 'provider.pdf' },
    './pdf-download': { downloadPdfBlob: (blob, filename) => downloads.push({ size: blob.size, filename }) },
  });
  await exportProviderBalancePdf(provider);
  assert.deepEqual(calls, [{ report: 'providers', providerId: 'provider' }]);
  assert.deepEqual(downloads, [{ size: 3, filename: 'provider.pdf' }]);
});
