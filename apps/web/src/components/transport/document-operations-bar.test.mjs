import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadTransportModule } from './test-support.cjs';

const { default: DocumentOperationsBar } = loadTransportModule('./DocumentOperationsBar.tsx', {
  '@/components/PageTransitionLink': ({ children, ...props }) => createElement('a', props, children),
});

function operationsFor(role) {
  const html = renderToStaticMarkup(createElement(DocumentOperationsBar, { role }));
  const { document } = new JSDOM(html).window;
  return document.querySelector('nav[aria-label="Operaciones de documentos"]');
}

test('Solicitudes presenta los cuatro destinos documentales a los roles operativos', () => {
  for (const role of ['ADMIN', 'OFFICE', 'DRIVER']) {
    const links = [...operationsFor(role).querySelectorAll('a')];
    assert.deepEqual(links.map((link) => [link.textContent, link.getAttribute('href')]), [
      ['Generar documento', '/transport/generate'],
      ['Guías', '/mobility-guides'],
      ['Entregas', '/inventory/provider-returns'],
      ['Recogidas', '/inventory/provider-pickups'],
    ]);
    assert.ok(links.every((link) => link.querySelector('svg[aria-hidden="true"]')));
  }
});

test('la tableta conserva solo Generar documento y los demás roles no reciben accesos', () => {
  assert.deepEqual(
    [...operationsFor('WAREHOUSE_TABLET').querySelectorAll('a')].map((link) => link.getAttribute('href')),
    ['/transport/generate'],
  );
  assert.equal(operationsFor('OPERATOR'), null);
  assert.equal(operationsFor(null), null);
});
