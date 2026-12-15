export type TransferSite = {
  id: string;
  alias: string | null;
  active: boolean;
  customer: { name: string };
  worksite: { name: string; active: boolean };
};
export type TransferLot = {
  openingReviewRequired?: boolean;
  ownerWarehouseId?: string;
  sourceLedgerId: string;
  sourceItemId: string | null;
  assetId: string | null;
  label: string;
  owner: string;
  quantity: string;
  deliveredOn: string;
  documentNumber: string;
  issue: string | null;
};
export type TransferHistory = {
  id: string;
  code: string;
  status: string;
  mode: string;
  reason: string;
  actorLabel: string;
  departedAt: string | null;
  arrivedAt: string | null;
  originSite: TransferSite;
  destinationSite: TransferSite;
  outboundDocumentId: string | null;
  inboundDocumentId: string | null;
  outboundDocument?: {
    id: string;
    consecutive: string;
    files: Array<{ id: string }>;
  } | null;
  inboundDocument?: {
    id: string;
    consecutive: string;
    files: Array<{ id: string }>;
  } | null;
  lines: Array<{
    id: string;
    quantity: string;
    sourceMetadata: { label: string; owner: string };
  }>;
};
export type TransferContext = {
  enabled: boolean;
  site: TransferSite;
  destinations: TransferSite[];
  lots: TransferLot[];
  issues: Array<{ reference: string; message: string }>;
  history: TransferHistory[];
};
export type TransferPreview = {
  code: string;
  mode: string;
  phase: string;
  origin: { id: string; name: string; customer: string };
  destination: { id: string; name: string; customer: string };
  items: Array<{
    sourceLedgerId: string;
    label: string;
    quantity: string;
    owner: string;
    originalDocument: string;
    openingOriginReview?: {
      importedAt: string;
      originalDeliveredOn: string;
      billingStartsOn: string;
      actorLabel: string;
    };
    deliveredOn: string;
    billingStartsOn: string;
    minimumDays: number;
    priorBillableDays: string;
  }>;
  departedAt: string | null;
  arrivedAt: string | null;
  originBillsThrough: string | null;
  destinationBillsFrom: string | null;
  annexes: Array<{
    draftId: string;
    annexCode: string;
    siteId: string;
    period: { from: string; to: string };
    expectedRevision: number;
    newRevision: number;
    invoiceNumber: string | null;
    beforeTotals: { total: string };
    afterTotals: { total: string };
  }>;
  warnings: string[];
  blockers: string[];
  documents: Array<{ id: string; consecutive: string; kind: string }>;
};
export type TransferResult = {
  id: string;
  transferId: string;
  status: "APPLIED";
  code: string;
  documents: TransferPreview["documents"];
  pdfs: Array<{ id: string; documentId: string }>;
};
export type TransferEnvelope = {
  id: string;
  transferId: string;
  status: string;
  fingerprint: string;
  expiresAt: string;
  confirmedAt?: string | null;
  appliedAt: string | null;
  preview: TransferPreview;
  result: TransferResult | null;
  phase: string;
};
export const transferSiteName = (site: TransferSite) =>
  site.alias || site.worksite.name;
export const transferRecoveryKey = (siteId: string, actorId: string) =>
  `rev:transfer:${actorId}:${siteId}`;
export const transferInstant = (value: string) =>
  new Date(`${value}:00-05:00`).toISOString();
export function transferQuantity(value: string, max: string, serial: boolean) {
  return (
    /^\d{1,10}(?:\.\d{1,6})?$/.test(value) &&
    Number(value) > 0 &&
    Number(value) <= Number(max) &&
    (!serial || Number(value) === 1)
  );
}
