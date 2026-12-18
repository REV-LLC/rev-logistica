import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { loadTransportModule } from '../components/transport/test-support.cjs';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost' });
Object.assign(globalThis, {
  window: dom.window, document: dom.window.document,
  HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true,
});
const h = React.createElement;
const { default: Touch } = loadTransportModule('../tracking/TouchTrackingWorkspace.tsx', {
  'next/link': ({ children, ...props }) => h('a', props, children),
});
const { TrackingJourneyControls, TrackingVehicleSelector } = loadTransportModule('../tracking/TrackingMapControls.tsx');
const date = '2026-12-17T12:30:00.000Z';
const device = {
  id: 3, name: 'Camión 03', position: { reportedAt: date, speedKph: 12, batteryPercent: 100 },
  latestReport: { batteryPercent: null }, knownPlaces: [],
};
const journey = (id) => ({ id, startedAt: date, status: 'closed' });
const buttons = (box) => [...box.querySelectorAll('button')];
const button = (box, name) => buttons(box).find(item => (item.getAttribute('aria-label') || item.textContent) === name);
const mounts = [];
async function render(element) {
  const box = document.createElement('div');
  document.body.append(box);
  const root = createRoot(box);
  mounts.push({ root, box });
  await act(() => root.render(element));
  return box;
}
afterEach(async () => {
  for (const { root, box } of mounts.splice(0)) {
    await act(() => root.unmount());
    box.remove();
  }
});

test('route controls enter from the map button, announce the current route, and stop at the ends', async () => {
  const changes = [];
  const journeys = ['first', 'second', 'third'].map(journey);
  function Demo() {
    const [open, setOpen] = React.useState(false);
    const [index, setIndex] = React.useState(2);
    return h(TrackingJourneyControls, {
      available: true, open, journeys, selectedIndex: index, status: 'Sin recorridos',
      onToggle: () => setOpen(value => !value),
      onSelect: id => { changes.push(id); setIndex(journeys.findIndex(item => item.id === id)); },
    });
  }
  const box = await render(h(Demo));
  assert.equal(buttons(box).length, 1);
  assert.ok(button(box, 'Ver recorridos').classList.contains('button'));
  await act(() => button(box, 'Ver recorridos').click());
  assert.equal(button(box, 'Ocultar recorridos').getAttribute('aria-expanded'), 'true');
  for (const label of ['Recorrido anterior', 'Recorrido siguiente']) {
    assert.ok(button(box, label).classList.contains('button'));
    assert.ok(button(box, label).classList.contains('iconOnly'));
  }
  assert.match(box.querySelector('[role=status]').textContent, /Recorrido 3 de 3/);
  assert.equal(button(box, 'Recorrido siguiente').disabled, true);
  await act(() => button(box, 'Recorrido anterior').click());
  assert.match(box.querySelector('[role=status]').textContent, /Recorrido 2 de 3/);
  await act(() => button(box, 'Recorrido anterior').click());
  assert.equal(button(box, 'Recorrido anterior').disabled, true);
  await act(() => button(box, 'Recorrido siguiente').click());
  assert.deepEqual(changes, ['second', 'first', 'second']);
  await act(() => button(box, 'Ocultar recorridos').click());
  assert.equal(buttons(box).length, 1);
});

test('route controls show empty periods with disabled arrows', async () => {
  const box = await render(h(TrackingJourneyControls, {
    open: true, available: true, journeys: [], selectedIndex: -1,
    status: 'Sin recorridos en este período', onToggle() {}, onSelect() { assert.fail(); },
  }));
  assert.match(box.querySelector('[role=status]').textContent, /Sin recorridos/);
  assert.ok(button(box, 'Recorrido anterior').disabled);
  assert.ok(button(box, 'Recorrido siguiente').disabled);
  assert.equal(button(box, 'Ocultar recorridos').disabled, false);
});

test('mobile leaves the truck selector and route navigation above the map and keeps the details accessible', async () => {
  const selected = [];
  const controls = h(React.Fragment, null,
    h(TrackingVehicleSelector, { devices: [device, { ...device, id: 4, name: 'Camión 04' }], selectedId: 3, onSelect: id => selected.push(id) }),
    h(TrackingJourneyControls, {
      open: true, available: true, journeys: [journey('one')], selectedIndex: 0,
      status: '', onToggle() {}, onSelect() {},
    }));
  const expansions = [];
  const box = await render(h(Touch, {
    fleet: { devices: [device] }, device, clock: Date.parse(date), liveView: false, compactRoute: true, controls,
    fleetError: false, invalidSelection: false, expanded: false, map: h('div', { 'data-map': true }, 'Mapa'),
    history: h('div', null, 'Historial de recorridos'), advanced: null,
    onExpand: value => expansions.push(value), onRetry() {},
  }));
  const area = box.querySelector('[aria-label="Área del mapa"]');
  const navigation = box.querySelector('[aria-label="Recorridos en el mapa"]');
  assert.ok(navigation.compareDocumentPosition(area) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
  assert.equal(button(box, 'Camión 03').getAttribute('aria-pressed'), 'true');
  assert.ok(button(box, 'Camión 03').classList.contains('button'));
  await act(() => button(box, 'Camión 04').click());
  assert.deepEqual(selected, [4]);
  assert.equal(box.querySelector('[role=tablist]'), null);
  assert.match(box.textContent, /Batería —/);
  await act(() => button(box, 'Abrir detalles de seguimiento').click());
  assert.deepEqual(expansions, [true]);
});
