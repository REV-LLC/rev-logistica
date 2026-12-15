import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import { loadTransportModule } from "./test-support.cjs";
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://qa.invalid",
});
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.localStorage = dom.window.localStorage;
const mounts = [];
afterEach(async () => {
  for (const { root, element } of mounts.splice(0)) {
    await act(() => root.unmount());
    element.remove();
  }
  localStorage.clear();
});
class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const envelope = {
  id: "command-qa",
  transferId: "transfer-qa",
  status: "PREVIEW",
  fingerprint: "a".repeat(64),
  expiresAt: "2099-01-01",
  preview: {
    mode: "PHYSICAL",
    items: [],
    annexes: [{ invoiceNumber: "QA-FACTURA" }],
    blockers: [],
  },
  result: null,
};
const result = {
  id: envelope.id,
  transferId: envelope.transferId,
  status: "APPLIED",
  documents: [],
  pdfs: [],
};
async function fixture(response,opening=false) {
  let state,
    applied = 0;
  const calls = [];
  const use = loadTransportModule("../worksites/use-worksite-transfer.ts", {
    "@/lib/auth": { getCurrentUserSession: () => ({ sub: "actor" }) },
    "@/lib/api": {
      ApiError,
      api: async (path, options = {}) => {
        calls.push({ path, ...options });
        const custom = await response?.(path, options, calls);
        if (custom !== undefined) return custom;
        return path.endsWith("/confirm") ? result : envelope;
      },
    },
  }).useWorksiteTransfer;
  function Harness() {
    state = use({
      siteId: "site",
      opened: true,
      context: {lots:[{sourceLedgerId:'ledger',openingReviewRequired:opening,ownerWarehouseId:'owner'}]},
      receiving: null,
      onApplied: async () => {
        applied++;
      },
    });
    return null;
  }
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  mounts.push({ root, element });
  await act(() => root.render(React.createElement(Harness)));
  return {
    get flow() {
      return state;
    },
    calls,
    get applied() {
      return applied;
    },
  };
}
async function propose(f) {
  await act(() => {
    f.flow.setDestination("dest");
    f.flow.setReason("Solicitado por cliente");
    f.flow.setDeparture("2026-12-10T10:00");
    f.flow.setSelected({ ledger: "1" });
  });
  await act(() => f.flow.preview());
}
async function ack(f) {
  await act(() => {
    f.flow.setAck(true);
    f.flow.setInvoiceAck(true);
  });
}
test("uses the JSON API contract and requires explicit effects and invoice acknowledgements", async () => {
  const f = await fixture();
  await propose(f);
  const preview = f.calls.find((c) => c.path.endsWith("/preview"));
  assert.equal(preview.json.departedAt, "2026-12-10T15:00:00.000Z");
  assert.deepEqual(preview.json.items, [
    { sourceLedgerId: "ledger", quantity: "1" },
  ]);
  await act(() => f.flow.confirm());
  assert.equal(f.applied, 0);
  await act(() => f.flow.setAck(true));
  await act(() => f.flow.confirm());
  assert.equal(f.applied, 0);
  await ack(f);
  await act(() => f.flow.confirm());
  assert.equal(f.applied, 1);
  assert.deepEqual(f.calls.find((c) => c.path.endsWith("/confirm")).json, {
    fingerprint: envelope.fingerprint,
    acknowledgeInvoicedAnnexes: true,
  });
});
test("a PDF failure locks editing and retries exactly the same command", async () => {
  let attempts = 0;
  const f = await fixture((path) => {
    if (path.endsWith("/confirm") && ++attempts === 1)
      throw new ApiError(503, "PDF no disponible");
    if (path.includes("/commands/") && !path.endsWith("/confirm"))
      return { ...envelope, confirmedAt: "2026-12-15T10:00:00Z" };
  });
  await propose(f);
  await ack(f);
  await act(() => f.flow.confirm());
  assert.equal(f.flow.uncertain, true);
  assert.equal(f.flow.invalidate(), false);
  assert.equal(localStorage.getItem("rev:transfer:actor:site"), envelope.id);
  await ack(f);
  await act(() => Promise.all([f.flow.confirm(), f.flow.confirm()]));
  assert.equal(f.applied, 1);
  assert.equal(f.calls.filter((c) => c.path.endsWith("/confirm")).length, 2);
  assert.equal(f.calls.filter((c) => c.path.endsWith("/preview")).length, 1);
});
test("stale inventory discards the proposal before another confirmation", async () => {
  const f = await fixture((path) => {
    if (path.endsWith("/confirm")) throw new ApiError(409, "Inventario cambió");
  });
  await propose(f);
  await ack(f);
  await act(() => f.flow.confirm());
  assert.equal(f.flow.proposal, null);
  assert.equal(f.flow.uncertain, false);
  assert.equal(localStorage.length, 0);
  await act(() => f.flow.confirm());
  assert.equal(f.calls.filter((c) => c.path.endsWith("/confirm")).length, 1);
});
test("restores a lost successful confirmation through a read without another mutation", async () => {
  localStorage.setItem("rev:transfer:actor:site", envelope.id);
  const f = await fixture(() => ({ ...envelope, status: "APPLIED", result }));
  assert.equal(f.applied, 1);
  assert.ok(f.calls.every((c) => !c.method));
  assert.equal(localStorage.length, 0);
});
test("quantity and Colombia datetime helpers validate serials and preserve six decimal quantities", () => {
  const helpers = loadTransportModule("../worksites/worksite-transfer.ts");
  assert.equal(
    helpers.transferInstant("2026-12-10T23:30"),
    "2026-12-11T04:30:00.000Z",
  );
  assert.equal(helpers.transferQuantity("0.123456", "1", false), true);
  assert.equal(helpers.transferQuantity("2", "3", true), false);
  assert.equal(helpers.transferQuantity("1.1", "1", false), false);
});

test('opening confirmation carries original civil dates, destination and owner without inventing a departure date',async()=>{const f=await fixture(undefined,true);await act(()=>{f.flow.setMode('CORRECTION');f.flow.setOpeningReviews({ledger:{originalDeliveredOn:'2026-07-01',billingStartsOn:'2026-07-02',acknowledgeImportedDate:true}});});await propose(f);const payload=f.calls.find(c=>c.path.endsWith('/preview')).json;assert.equal(payload.departedAt,undefined);assert.deepEqual(payload.items[0].openingReview,{originalDeliveredOn:'2026-07-01',billingStartsOn:'2026-07-02',acknowledgeImportedDate:true,destinationSiteId:'dest',ownerWarehouseId:'owner'});});
