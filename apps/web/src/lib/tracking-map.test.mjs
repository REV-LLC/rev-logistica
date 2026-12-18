import { test } from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { loadTransportModule } from '../components/transport/test-support.cjs';

test('draws unmatched GPS as solid segments and preserves signal gaps', async () => {
  const dom = new JSDOM('<div id="root"></div>');
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class { observe() {} disconnect() {} },
  });

  const data = new Map();
  const paint = new Map();
  class MapStub {
    on(event, callback) { if (event === 'load') queueMicrotask(callback); }
    getStyle() { return { layers: [] }; }
    addSource() {}
    addLayer(layer) { paint.set(layer.id, layer.paint); }
    getSource(id) { return { setData: value => data.set(id, value) }; }
    setPaintProperty(id, key, value) { paint.get(id)[key] = value; }
    setLayoutProperty() {}
    addControl() {}
    remove() {}
  }
  const { default: FleetMap } = loadTransportModule('../tracking/FleetMap.tsx', {
    './mapbox-map-loader': {
      loadMapbox: async () => ({ Map: MapStub, NavigationControl: class {}, FullscreenControl: class {} }),
    },
  });
  const point = (longitude, second) => ({ latitude: 3.45, longitude, reportedAt: new Date(second * 1000).toISOString() });
  const start = point(-76.54, 0), overlap = point(-76.53, 10), end = point(-76.52, 20);
  const resumed = point(-76.51, 300), final = point(-76.50, 310);
  const root = createRoot(document.getElementById('root'));
  try {
    await act(() => root.render(React.createElement(FleetMap, {
      mapboxToken: 'test', selectedId: 3,
      history: { deviceId: 3, segments: [[start, overlap, end], [resumed, final]] },
      mapMatch: { segments: [[start, overlap]], coveredIntervals: [{ from: start.reportedAt, to: overlap.reportedAt }] },
    })));
    assert.deepEqual(data.get('raw').features.map(feature => feature.geometry.coordinates), [
      [[overlap.longitude, overlap.latitude], [end.longitude, end.latitude]],
      [[resumed.longitude, resumed.latitude], [final.longitude, final.latitude]],
    ]);
    assert.equal(paint.get('raw')['line-dasharray'], undefined);
    assert.equal(paint.get('raw')['line-color'], paint.get('matched')['line-color']);
    assert.ok(paint.get('raw')['line-opacity'] < paint.get('matched')['line-opacity']);
  } finally {
    await act(() => root.unmount());
    dom.window.close();
  }
});
