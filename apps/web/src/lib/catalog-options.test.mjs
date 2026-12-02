import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTransportModule } from '../components/transport/test-support.cjs';
const { selectCatalogOptions } = loadTransportModule('../../lib/catalog-options.ts');
const rows = [
  { groupKey: 'A', value: 'SECOND', label: 'Otra etiqueta', active: true, sortOrder: 20 },
  { groupKey: 'A', value: 'FIRST', label: 'Primera', active: true, sortOrder: 10 },
  { groupKey: 'A', value: 'OLD', label: 'Antigua', active: false, sortOrder: 30 },
  { groupKey: 'B', value: 'OTHER', label: 'Ajena', active: true, sortOrder: 1 },
];
test('select options use saved labels, order, visibility and group without introducing defaults', () => {
  assert.deepEqual(selectCatalogOptions(rows, 'A'), [{ value: 'FIRST', label: 'Primera' }, { value: 'SECOND', label: 'Otra etiqueta' }]);
  assert.deepEqual(selectCatalogOptions(rows, 'missing'), []);
});
test('editing an old record retains its selection and saved label without reactivating it for new records', () => {
  assert.deepEqual(selectCatalogOptions(rows, 'A', 'OLD').at(-1), { value: 'OLD', label: 'Antigua' });
  assert.equal(selectCatalogOptions(rows, 'A').some(option => option.value === 'OLD'), false);
  assert.deepEqual(selectCatalogOptions([], 'A', 'LEGACY'), [{ value: 'LEGACY', label: 'LEGACY' }]);
});
