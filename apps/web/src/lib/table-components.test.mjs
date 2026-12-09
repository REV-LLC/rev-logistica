import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import React, { act, createRef, forwardRef } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { MantineProvider, Popover } = require("@mantine/core");
import { loadTransportModule } from "../components/transport/test-support.cjs";

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost",
  pretendToBeVisual: true,
});
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  Node: dom.window.Node,
  SVGElement: dom.window.SVGElement,
  HTMLElement: dom.window.HTMLElement,
  Element: dom.window.Element,
  getComputedStyle: dom.window.getComputedStyle,
});
window.matchMedia = () => ({
  matches: false,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
});
globalThis.requestAnimationFrame = window.requestAnimationFrame.bind(window);
globalThis.cancelAnimationFrame = window.cancelAnimationFrame.bind(window);
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;
const Link = forwardRef(({ children, prefetch, ...props }, ref) =>
  h("a", { ...props, ref }, children),
);
const { default: TableRowActions, TableActionButton } = loadTransportModule(
  "../TableRowActions.tsx",
  { "next/link": Link },
);
const { EntityTable } = loadTransportModule("../tables/EntityTable.tsx");
const mounts = [];
async function render(child) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounts.push({ root, container });
  await act(() =>
    root.render(
      h(MantineProvider, { env: "test", forceColorScheme: "dark" }, child),
    ),
  );
  return container;
}
afterEach(async () => {
  for (const { root, container } of mounts.splice(0)) {
    await act(() => root.unmount());
    container.remove();
  }
});

test("row actions keep their destinations, labels, handlers and disabled state with canonical icons", async () => {
  let edits = 0,
    deletes = 0;
  const box = await render(
    h(TableRowActions, {
      actions: [
        {
          key: "view",
          kind: "view",
          label: "Ver documento",
          href: "/documents/example",
          prefetch: false,
        },
        {
          key: "edit",
          kind: "edit",
          label: "Editar documento",
          onClick: () => edits++,
        },
        {
          key: "delete",
          kind: "delete",
          label: "Eliminar documento",
          disabled: true,
          onClick: () => deletes++,
        },
      ],
    }),
  );
  assert.equal(
    box.querySelector("a").getAttribute("href"),
    "/documents/example",
  );
  assert.ok(box.querySelector('[aria-label="Ver documento"] .tabler-icon-eye'));
  assert.ok(
    box.querySelector('[aria-label="Editar documento"] .tabler-icon-pencil'),
  );
  assert.ok(
    box.querySelector('[aria-label="Eliminar documento"] .tabler-icon-trash'),
  );
  await act(() => box.querySelector('[aria-label="Editar documento"]').click());
  await act(() =>
    box.querySelector('[aria-label="Eliminar documento"]').click(),
  );
  assert.equal(edits, 1);
  assert.equal(deletes, 0);
  assert.equal(
    box.querySelector('[aria-label="Eliminar documento"]').disabled,
    true,
  );
});

test("expanded row actions preserve accessibility and loading does not invoke the operation", async () => {
  let calls = 0;
  const box = await render(
    h(TableRowActions, {
      actions: [
        {
          key: "config",
          kind: "settings",
          label: "Configurar equipo",
          expanded: true,
          controls: "parts",
          active: true,
        },
        {
          key: "download",
          kind: "download",
          label: "Descargar",
          loading: true,
          onClick: () => calls++,
        },
      ],
    }),
  );
  const config = box.querySelector('[aria-label="Configurar equipo"]');
  assert.equal(config.getAttribute("aria-expanded"), "true");
  assert.equal(config.getAttribute("aria-controls"), "parts");
  assert.equal(config.getAttribute("data-active"), "true");
  await act(() => box.querySelector('[aria-label="Descargar"]').click());
  assert.equal(calls, 0);
});

test("shared action forwards its ref and works as a popover trigger", async () => {
  const ref = createRef();
  const box = await render(
    h(
      Popover,
      { withinPortal: false, transitionProps: { duration: 0 } },
      h(
        Popover.Target,
        null,
        h(TableActionButton, {
          ref,
          kind: "receipt",
          label: "Asignar factura",
        }),
      ),
      h(Popover.Dropdown, null, "Formulario de factura"),
    ),
  );
  assert.equal(ref.current.tagName, "BUTTON");
  assert.equal(ref.current.getAttribute("aria-label"), "Asignar factura");
  await act(() => ref.current.click());
  assert.match(box.textContent, /Formulario de factura/);
});

test("compound tables keep captions, editable cells, row actions, scrolling and refs", async () => {
  const ref = createRef();
  let opened = 0;
  const box = await render(
    h(
      EntityTable.ScrollContainer,
      { minWidth: 600 },
      h(
        EntityTable,
        {
          ref,
          stickyHeader: true,
          className: "domain-table",
          "aria-label": "Tabla de prueba",
        },
        h(EntityTable.Caption, null, "Detalle de movimientos"),
        h(
          EntityTable.Thead,
          null,
          h(
            EntityTable.Tr,
            null,
            h(EntityTable.Th, null, "Cantidad"),
            h(EntityTable.Th, null, "Acciones"),
          ),
        ),
        h(
          EntityTable.Tbody,
          null,
          h(
            EntityTable.Tr,
            null,
            h(
              EntityTable.Td,
              null,
              h("input", {
                type: "number",
                defaultValue: 7,
                "aria-label": "Cantidad",
              }),
            ),
            h(
              EntityTable.Td,
              null,
              h(TableActionButton, {
                kind: "view",
                label: "Abrir",
                onClick: () => opened++,
              }),
            ),
          ),
        ),
      ),
    ),
  );
  assert.equal(ref.current.tagName, "TABLE");
  assert.ok(ref.current.classList.contains("domain-table"));
  assert.equal(
    box.querySelector("caption").textContent,
    "Detalle de movimientos",
  );
  assert.equal(box.querySelector("input").value, "7");
  await act(() => box.querySelector('[aria-label="Abrir"]').click());
  assert.equal(opened, 1);
});

test("application tables use the shared foundation rather than importing another Mantine table", async () => {
  const { readdir, readFile } = await import("node:fs/promises");
  const ts = require("typescript");
  const src = new URL("../", import.meta.url);
  const importers = [];
  async function visit(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = new URL(entry.name + (entry.isDirectory() ? "/" : ""), dir);
      if (entry.isDirectory()) await visit(path);
      else if (entry.name.endsWith(".tsx")) {
        const text = await readFile(path, "utf8");
        const ast = ts.createSourceFile(
          path.pathname,
          text,
          ts.ScriptTarget.Latest,
          true,
          ts.ScriptKind.TSX,
        );
        for (const node of ast.statements) {
          if (
            !ts.isImportDeclaration(node) ||
            node.moduleSpecifier.text !== "@mantine/core"
          )
            continue;
          const names = node.importClause?.namedBindings;
          if (
            names &&
            ts.isNamedImports(names) &&
            names.elements.some(
              (item) => (item.propertyName ?? item.name).text === "Table",
            )
          )
            importers.push(path.pathname.slice(src.pathname.length));
        }
      }
    }
  }
  await visit(src);
  assert.deepEqual(importers, ["components/tables/EntityTable.tsx"]);
});
