import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { replaceInventoryLocation } from './inventory-location.ts';

function browser(t, path) {
  const dom = new JSDOM('', { url: `https://rev.example${path}` });
  const previous = globalThis.window;
  globalThis.window = dom.window;
  t.after(() => { globalThis.window = previous; dom.window.close(); });
  return dom.window;
}

test('Bulk/Serial keeps scope, search, other parameters and hash without adding history entries', t => {
  const win = browser(t, '/inventory/warehouse?scope=own&q=bomba&other=keep#inventory');
  const length = win.history.length;
  replaceInventoryLocation({ view: 'serial' });
  assert.equal(win.location.pathname, '/inventory/warehouse');
  assert.equal(win.location.search, '?scope=own&q=bomba&other=keep&view=serial');
  assert.equal(win.location.hash, '#inventory');
  replaceInventoryLocation({ view: 'bulk' });
  assert.equal(new URL(win.location.href).searchParams.get('view'), 'bulk');
  assert.equal(win.history.length, length);
});

test('successive search and view changes use the current URL instead of a stale render snapshot', t => {
  const win = browser(t, '/inventory/warehouse?scope=own');
  replaceInventoryLocation({ q: 'bomba & manguera' });
  replaceInventoryLocation({ view: 'serial' });
  replaceInventoryLocation({ q: 'equipo' });
  let params = new URL(win.location.href).searchParams;
  assert.deepEqual(Object.fromEntries(params), { scope: 'own', q: 'equipo', view: 'serial' });
  replaceInventoryLocation({ q: null });
  params = new URL(win.location.href).searchParams;
  assert.deepEqual(Object.fromEntries(params), { scope: 'own', view: 'serial' });
});

test('provider catalogue/availability and search keep the provider route and stock view', t => {
  const win = browser(t, '/inventory/warehouse/provider/provider-id?view=bulk&q=panel');
  replaceInventoryLocation({ providerView: 'available' });
  assert.equal(win.location.pathname, '/inventory/warehouse/provider/provider-id');
  assert.equal(new URL(win.location.href).searchParams.get('providerView'), 'available');
  replaceInventoryLocation({ providerView: null });
  assert.equal(win.location.search, '?view=bulk&q=panel');
});

test('updates reach the native-history integration without replaying internal router state', t => {
  const win = browser(t, '/inventory/warehouse?scope=own');
  win.history.replaceState({ __NA: true, cachedTree: 'old' }, '', win.location.href);
  const replace = win.history.replaceState.bind(win.history);
  const calls = [];
  t.mock.method(win.history, 'replaceState', (state, title, href) => {
    calls.push({ state, href });
    replace(state, title, href);
  });
  replaceInventoryLocation({ view: 'serial' });
  replaceInventoryLocation({ view: 'serial' });
  assert.deepEqual(calls, [{ state: null, href: '/inventory/warehouse?scope=own&view=serial' }]);
});
