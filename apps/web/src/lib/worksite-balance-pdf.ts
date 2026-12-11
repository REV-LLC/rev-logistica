import type { DocumentBranding } from './document-branding';
import { createInventoryReportPdf } from './inventory-report-pdf';

export const balancePdfColumns = [
  { key: 'type', label: 'Tipo', weight: 20 },
  { key: 'reference', label: 'Referencia', weight: 76 },
  { key: 'identifier', label: 'Identificación', weight: 35 },
  { key: 'owner', label: 'Dueño / procedencia', weight: 42 },
  { key: 'quantity', label: 'Saldo', weight: 20 },
] as const;
export type BalancePdfColumn = (typeof balancePdfColumns)[number]['key'];
export const defaultBalancePdfColumns: BalancePdfColumn[] = ['type', 'reference', 'identifier', 'quantity'];
export type WorksiteBalancePdfData = {
  customerName: string;
  worksiteName: string;
  worksiteAlias?: string | null;
  address?: string | null;
  bulk: { skuId?: string; skuName: string | null; ownerWarehouseName?: string | null; quantity: number }[];
  serial: { serialOrEngine: string | null; description: string | null; skuName?: string | null; ownerWarehouseName?: string | null; quantity: number }[];
};
type BalanceRow = { type: string; reference: string; identifier: string; owner: string; quantity: number };

export function balancePdfRows(data: WorksiteBalancePdfData, showOwner: boolean): BalanceRow[] {
  const bulk = new Map<string, BalanceRow>();
  data.bulk.forEach((item, index) => {
    const key = !showOwner && item.skuId ? item.skuId : `row:${index}`;
    const current = bulk.get(key);
    if (current) current.quantity += item.quantity;
    else bulk.set(key, {
      type: 'Masivo', reference: item.skuName?.trim() || 'Sin referencia', identifier: '-',
      owner: showOwner ? item.ownerWarehouseName?.trim() || 'Sin registrar' : '', quantity: item.quantity,
    });
  });
  return [...bulk.values(), ...data.serial.map(item => ({
    type: 'Equipo', reference: item.description?.trim() || item.skuName?.trim() || 'Equipo sin referencia',
    identifier: item.serialOrEngine?.trim() || '-', owner: showOwner ? item.ownerWarehouseName?.trim() || 'Sin registrar' : '', quantity: item.quantity,
  }))].sort((a, b) => a.reference.localeCompare(b.reference, 'es', { numeric: true }));
}

export function worksiteBalancePdfFilename(data: WorksiteBalancePdfData) {
  const name = (data.worksiteAlias || data.worksiteName).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase();
  return `saldo-obra-${name || 'obra'}.pdf`;
}

export async function createWorksiteBalancePdf(data: WorksiteBalancePdfData, options: {
  columns?: BalancePdfColumn[]; branding?: DocumentBranding; generatedAt?: Date;
} = {}): Promise<Blob> {
  const selected = new Set(options.columns ?? defaultBalancePdfColumns);
  const columns = balancePdfColumns.filter(column => selected.has(column.key));
  if (!columns.length) throw new Error('Selecciona al menos una columna para el PDF.');
  const width = 186;
  const fixed = columns.filter(column => column.key !== 'reference').reduce((sum, column) => sum + column.weight, 0);
  const weight = columns.reduce((sum, column) => sum + column.weight, 0);
  return createInventoryReportPdf({
    title: 'SALDO DE INVENTARIO', documentTitle: `Saldo de inventario - ${data.customerName} - ${data.worksiteName}`,
    subtitle: 'En obra',
    identity: [{ label: 'CLIENTE', value: data.customerName }, { label: 'OBRA', value: data.worksiteAlias ? `${data.worksiteAlias} / ${data.worksiteName}` : data.worksiteName }],
    address: data.address,
    sections: [{
      columns: columns.map(column => ({ key: column.key, label: column.label, numeric: column.key === 'quantity',
        width: selected.has('reference') ? column.key === 'reference' ? width - fixed : column.weight : width * column.weight / weight })),
      rows: balancePdfRows(data, selected.has('owner')),
      emptyText: 'Esta obra no tiene inventario registrado actualmente.',
    }],
    footer: 'Saldo de inventario en obra',
  }, options);
}
