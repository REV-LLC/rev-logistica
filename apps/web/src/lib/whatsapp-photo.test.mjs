import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { loadTransportModule } from '../components/transport/test-support.cjs';

const { MantineProvider } = createRequire(import.meta.url)('@mantine/core');

test('chat photos download from their original endpoint without opening a preview and can be retried', async () => {
  const dom = new JSDOM('<main></main>', { pretendToBeVisual: true });
  const { window } = dom;
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.requestAnimationFrame = window.requestAnimationFrame.bind(window);
  globalThis.cancelAnimationFrame = window.cancelAnimationFrame.bind(window);
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

  const requestedPaths = [];
  const saved = [];
  const photo = new Blob(['jpeg sample'], { type: 'image/jpeg' });
  const { default: WhatsappPhoto } = loadTransportModule(
    '../../app/customers/whatsapp/WhatsappPhoto.tsx',
    {
      '@/lib/api': {
        apiBlob(path) {
          requestedPaths.push(path);
          if (requestedPaths.length === 1) return Promise.reject(new Error('Disconnected'));
          return Promise.resolve(photo);
        },
      },
      '@/lib/file-download': {
        downloadBlob(blob, filename) { saved.push({ blob, filename }); },
      },
    },
  );
  const root = createRoot(window.document.querySelector('main'));
  function render(props) {
    return act(() => root.render(createElement(MantineProvider, {},
      createElement(WhatsappPhoto, props))));
  }
  const button = (label) => Array.from(window.document.querySelectorAll('button'))
    .find((element) => element.textContent === label);
  const incoming = {
    path: '/chat/messages/photo',
    downloadPath: '/chat/messages/photo?download=1',
    messageId: 'incoming',
  };
  const outgoing = { path: '/chat/office/attachment', messageId: 'office', sent: true };

  try {
    await render(incoming);
    assert.ok(button('Ver foto'));
    await act(async () => button('Descargar foto').click());
    assert.match(window.document.querySelector('[role="alert"]').textContent, /No se pudo descargar/);
    await act(async () => button('Descargar foto').click());
    assert.equal(window.document.querySelector('[role="alert"]'), null);
    assert.equal(window.document.querySelector('img'), null);

    await render(outgoing);
    assert.ok(button('Ver foto enviada'));
    await act(async () => button('Descargar foto').click());
    assert.deepEqual(requestedPaths, [incoming.downloadPath, incoming.downloadPath, outgoing.path]);
    assert.deepEqual(saved, [
      { blob: photo, filename: 'whatsapp-incoming.jpg' },
      { blob: photo, filename: 'whatsapp-office.jpg' },
    ]);

    await render({ ...outgoing, available: false });
    assert.equal(button('Descargar foto'), undefined);
    assert.match(window.document.querySelector('main').textContent, /foto no está disponible/);
  } finally {
    await act(() => root.unmount());
    window.close();
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  }
});
