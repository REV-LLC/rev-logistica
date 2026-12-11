import { summarizeBalances, type BalanceReport, type BalanceReportRow } from './balance-report';
import { createInventoryReportPdf, type InventoryPdfData, type InventoryPdfOptions, type InventoryPdfSection } from './inventory-report-pdf';

export type ProviderBalanceIdentity = { providerId: string; providerName: string };
const order = { WORKSITE: 0, WAREHOUSE: 1, TRANSIT: 2, UNKNOWN: 3 };

/** Use the complete transactional snapshot, independently of the directory's filters. */
export function providerBalancePdfData(report: BalanceReport, provider: ProviderBalanceIdentity): InventoryPdfData {
  if (report.report !== 'providers' || !provider.providerId || !report.filters.provider) {
    throw new Error('Selecciona un proveedor para generar su PDF de saldos.');
  }
  if (report.rowCount !== report.rows.length) throw new Error('El reporte está incompleto. No se generó el PDF.');
  if (report.rows.some(row => !Number.isFinite(row.quantity))) throw new Error('El reporte contiene una cantidad inválida.');
  if (report.rows.some(row => row.ownerId !== provider.providerId)) throw new Error('El reporte contiene saldos de otro proveedor. Intenta nuevamente.');
  if (!Number.isFinite(new Date(report.queriedAt).getTime())) throw new Error('La fecha de corte del reporte no es válida.');
  const sections: InventoryPdfSection[] = [{
    title: 'Resumen pendiente de devolución',
    columns: [
      { key: 'reference', label: 'Equipo / material y origen', width: 81 },
      { key: 'warehouseQuantity', label: 'En bodega', width: 21, numeric: true },
      { key: 'worksiteQuantity', label: 'En obra', width: 21, numeric: true },
      { key: 'transitQuantity', label: 'En tránsito', width: 21, numeric: true },
      { key: 'unknownQuantity', label: 'Sin confirmar', width: 21, numeric: true },
      { key: 'quantity', label: 'Total', width: 21, numeric: true },
    ],
    rows: summarizeBalances(report).map(row => ({ ...row, reference: `${row.type}: ${row.reference}\nOrigen: ${row.ownerWarehouse}` })),
    emptyText: 'Este proveedor no tiene saldos pendientes de devolución en las ubicaciones consultadas.',
  }];
  const locations = new Map<string, BalanceReportRow[]>();
  for (const row of report.rows) {
    const key = JSON.stringify([row.locationType, row.customerId, row.locationId ?? row.locationName]);
    const rows = locations.get(key) ?? [];
    rows.push(row); locations.set(key, rows);
  }
  const groups = [...locations.values()].sort((a, b) => order[a[0].locationType] - order[b[0].locationType]
    || a[0].customerName.localeCompare(b[0].customerName, 'es')
    || a[0].locationName.localeCompare(b[0].locationName, 'es'));
  for (const rows of groups) {
    const location = rows[0];
    const site = location.worksiteName || location.locationName;
    const title = location.locationType === 'WORKSITE'
      ? `En obra: ${location.worksiteAlias ? `${location.worksiteAlias} / ` : ''}${site}`
      : location.locationType === 'WAREHOUSE' ? `En nuestra bodega: ${location.locationName}`
        : location.locationType === 'TRANSIT' ? `En tránsito: ${location.locationName}` : `Ubicación sin confirmar: ${location.locationName}`;
    sections.push({
      title,
      description: location.locationType === 'WORKSITE' ? `Cliente: ${location.customerName || 'Sin cliente identificado'}` : undefined,
      columns: [
        { key: 'reference', label: 'Equipo / material', width: 88 },
        { key: 'identification', label: 'Identificación', width: 30 },
        { key: 'origin', label: 'Bodega de origen del proveedor', width: 47 },
        { key: 'quantity', label: 'Saldo', width: 21, numeric: true },
      ],
      rows: rows.map(row => ({ reference: `${row.controlType === 'SERIAL' ? 'Equipo' : 'Por cantidad'}: ${row.reference}${row.isImplement ? ' (implemento)' : ''}`,
        identification: row.identification || '-', origin: row.ownerWarehouseName, quantity: row.quantity })),
      emptyText: 'Sin saldos en esta ubicación.',
    });
  }
  const warnings = [...report.warnings];
  if (report.rows.some(row => row.quantity < 0) && !warnings.some(warning => warning.includes('negativos'))) {
    warnings.push('El reporte contiene saldos negativos; requieren revisión de inventario.');
  }
  return {
    title: 'SALDOS CON PROVEEDOR', documentTitle: `Saldos pendientes - ${report.filters.provider}`,
    subtitle: 'Corte de inventario',
    identity: [{ label: 'PROVEEDOR', value: report.filters.provider }, { label: 'REPORTE', value: 'Equipos y materiales pendientes de devolución' }],
    notes: ['Detalle físico para conciliar facturas de alquiler.', report.scope], warnings, sections,
    footer: 'Conciliación de inventario del proveedor',
  };
}

export function providerBalancePdfFilename(report: BalanceReport) {
  const name = (report.filters.provider || 'proveedor').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80).toLowerCase();
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(report.queriedAt));
  return `REV-saldos-proveedor-${name}-${date}.pdf`;
}

export function createProviderBalancePdf(report: BalanceReport, provider: ProviderBalanceIdentity, options: InventoryPdfOptions = {}) {
  const data = providerBalancePdfData(report, provider);
  return createInventoryReportPdf(data, { ...options, generatedAt: new Date(report.queriedAt) });
}
