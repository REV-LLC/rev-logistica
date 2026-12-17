import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_SERVICE_NAME, resolveServiceName } from './service-brand.ts';

test('the service brand uses FIGO for the old name and preserves custom names', () => {
  assert.equal(DEFAULT_SERVICE_NAME, 'FIGO');
  for (const value of ['finge', ' FINGE ', '']) assert.equal(resolveServiceName(value), 'FIGO');
  assert.equal(resolveServiceName(' REV Logística '), 'REV Logística');
});
