import type { AppRole } from '@/lib/auth';

export type CorrectionAsset = {
  id: string; description?: string | null; internalNumber?: string | number | null; serialOrEngine?: string | null;
  sku?: { id?: string; name: string } | null; warehouseOwner?: { id: string; name: string } | null; active?: boolean;
};
export type CorrectionSite = { id: string; alias: string | null; active?: boolean; customer: { id: string; name: string }; worksite: { name: string } };
export type CorrectionDocument = {
  id: string; consecutive: string | null; status: string; type: string; docDate: string; correctionVersion: number;
  customerWorksiteId: string | null; customerWorksite: CorrectionSite | null;
  items: { id: string; assetId: string | null; skuId: string | null; quantity: string | number | null; sourceWarehouseId?: string | null;
    condition?: string | null; accessoryId?: string | null; accessoryName?: string | null; componentParentAssetId?: string | null;
    asset?: CorrectionAsset | null; sku?: { name: string } | null; ownerWarehouseName?: string | null; sourceWarehouseName?: string | null }[];
};
export type CorrectionRequest = { requestId: string; reason: string; customerWorksiteId?: string; replacements?: { itemId: string; assetId: string }[] };
export type CorrectionIdentity = { label: string; assetId?: string | null; skuId?: string | null; ownerWarehouseId?: string | null;
  sourceWarehouseId?: string | null; ownerWarehouseName?: string | null; sourceWarehouseName?: string | null };
export type CorrectionAnnex = {
  draftId: string; annexCode: string; siteId: string; siteName?: string; siteLabel?: string;
  expectedRevision: number; newRevision: number; invoiceNumber: string | null;
  beforeTotals: Record<string, string | number>; afterTotals: Record<string, string | number>;
};
export type CorrectionPreview = {
  before: Record<string, unknown>; after: Record<string, unknown>;
  itemChanges: { itemId: string; before: CorrectionIdentity; after: CorrectionIdentity; quantity: string | number }[];
  siteChange: { before: { id: string; label: string; customer: string }; after: { id: string; label: string; customer: string } } | null;
  inventoryEffects: { label: string; before: string; after: string; effectiveAt: string }[];
  annexes: CorrectionAnnex[]; blockers: string[]; warnings: string[];
  preserved: { docDate: string; files: boolean; quantities: boolean }; pdf: { archivePrevious: boolean }; liveSites: string[];
};
export type CorrectionResult = { id: string; status: 'APPLIED'; documentId: string; appliedAt: string;
  pdf: { fileId: string; archivedFileIds: string[] }; annexes: CorrectionAnnex[] };
export type CorrectionEnvelope = { id: string; fingerprint: string; expiresAt: string; status: 'PREVIEW' | 'BLOCKED' | 'APPLIED';
  confirmedAt?: string | null; preview: CorrectionPreview; request?: CorrectionRequest; result?: CorrectionResult | null };
export type CorrectionHistory = { id: string; status: string; reason: string; actorLabel: string; createdBy?: string; createdAt: string;
  appliedAt?: string | null; result?: CorrectionResult | null; requestId?: string };
export type CorrectionContext = { document: CorrectionDocument; sites: CorrectionSite[]; history: CorrectionHistory[] };
export type CorrectionSelection = Record<string, { assetId: string; label: string }>;

export function canCorrectRemission(document: { type: string; status: string } | null | undefined, role: AppRole | null) {
  return (role === 'ADMIN' || role === 'OFFICE') && document?.type === 'REMISSION' && document.status === 'CONFIRMED';
}
export function correctionAssetLabel(asset: CorrectionAsset) {
  const name = asset.sku?.name?.trim() || asset.description?.trim() || 'Equipo sin descripción';
  return `${name}${asset.internalNumber != null ? ` #${asset.internalNumber}` : ''}${asset.serialOrEngine ? ` / ${asset.serialOrEngine}` : ''}`;
}
export function correctionSiteLabel(site?: CorrectionSite | null) {
  if (!site) return 'Sin obra registrada';
  return `${site.alias ? `${site.alias} / ` : ''}${site.worksite.name}`;
}
export function correctionDocumentItemLabel(item: CorrectionDocument['items'][number]) {
  return item.asset ? correctionAssetLabel(item.asset) : item.sku?.name || item.accessoryName || 'Elemento registrado';
}
export function correctionRequest(document: CorrectionDocument, reason: string, siteId: string, selected: CorrectionSelection, requestId: string): CorrectionRequest {
  const trimmed = reason.trim();
  if (trimmed.length < 10 || trimmed.length > 2000) throw new Error('Describe el motivo con entre 10 y 2000 caracteres.');
  const replacements = document.items.flatMap(item => {
    const target = selected[item.id];
    return item.assetId && target && target.assetId !== item.assetId ? [{ itemId: item.id, assetId: target.assetId }] : [];
  });
  const changedSite = Boolean(siteId && siteId !== document.customerWorksiteId);
  if (!changedSite && !replacements.length) throw new Error('Selecciona una obra distinta o un equipo que necesites corregir.');
  return { requestId, reason: trimmed, ...(changedSite ? { customerWorksiteId: siteId } : {}), ...(replacements.length ? { replacements } : {}) };
}
export function correctionSelection(envelope: CorrectionEnvelope): CorrectionSelection {
  return Object.fromEntries((envelope.request?.replacements ?? []).map(item => [item.itemId, {
    assetId: item.assetId, label: envelope.preview.itemChanges.find(change => change.itemId === item.itemId)?.after.label || 'Equipo seleccionado en la vista previa',
  }]));
}
export function correctionDate(value?: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return 'Sin fecha registrada';
  return new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}
export const correctionMoney = new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 2 });

/** Only an opaque server ID is retained; proposals and billing data stay on the server. */
export function correctionRecoveryKey(documentId: string, actorId: string) {
  return `rev.remission-correction:${actorId}:${documentId}`;
}
export function readCorrectionRecovery(key: string): string | null {
  try { return window.sessionStorage.getItem(key); } catch { return null; }
}
export function saveCorrectionRecovery(key: string, id: string | null) {
  try { if (id) window.sessionStorage.setItem(key, id); else window.sessionStorage.removeItem(key); } catch { /* Retry remains possible from audit history. */ }
}
