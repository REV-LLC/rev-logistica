import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { correctionAssetLabel } from '../documents/remission-correction.contract';
import { inventoryBusinessDay } from '../inventory/business-date-ledger-order';

export const transferSiteSelect = {
  id: true,
  alias: true,
  active: true,
  correctionVersion: true,
  customerId: true,
  customer: { select: { id: true, name: true, active: true } },
  worksite: { select: { id: true, name: true, active: true } },
} satisfies Prisma.CustomerWorksiteSelect;
export const transferSourceInclude = {
  sku: true,
  asset: { include: { sku: true, warehouseOwner: true } },
  ownerWarehouse: true,
  document: {
    include: { items: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } },
  },
  worksiteTransferOutbound: { select: { sourceLedgerId: true } },
  worksiteTransferInbound: { select: { inboundItemId: true } },
} satisfies Prisma.StockLedgerInclude;
export type TransferSourceRow = Prisma.StockLedgerGetPayload<{
  include: typeof transferSourceInclude;
}>;
export const isReviewableOpening = (row: TransferSourceRow) =>
  row.document?.type === 'CUTOVER' &&
  !row.worksiteTransferId &&
  ['OUT', 'ON_SITE'].includes(row.movementType) &&
  !row.document.items.some(
    (item) =>
      (row.assetId
        ? item.assetId === row.assetId
        : item.skuId === row.skuId &&
          (!item.condition || item.condition === row.ownerWarehouseId)) &&
      (item.accessoryId ||
        item.parentCompositionNodeId ||
        item.parentSourceDocumentItemId ||
        item.parentLegacyOriginId ||
        item.componentParentAssetId),
  );
export type TransferLot = {
  row: TransferSourceRow;
  sourceItem:
    | NonNullable<TransferSourceRow['document']>['items'][number]
    | null;
  remaining: Prisma.Decimal;
  label: string;
  issue: string | null;
};
export const transferMovementOrder = (
  a: {
    effectiveAt: Date;
    appendOrder: number | null;
    createdAt: Date;
    id: string;
  },
  b: typeof a,
) =>
  a.effectiveAt.getTime() - b.effectiveAt.getTime() ||
  (a.appendOrder ?? 0) - (b.appendOrder ?? 0) ||
  a.createdAt.getTime() - b.createdAt.getTime() ||
  a.id.localeCompare(b.id);

/** Exact ledger lots, linked returns first and legacy FIFO otherwise. */
export function replayTransferSources(
  rows: TransferSourceRow[],
): TransferLot[] {
  const lots: TransferLot[] = [];
  const usedReturnItems = new Map<string, Prisma.Decimal>();
  const same = (lot: TransferLot, row: TransferSourceRow) =>
    lot.row.ownerWarehouseId === row.ownerWarehouseId &&
    (row.assetId
      ? lot.row.assetId === row.assetId
      : !lot.row.assetId && lot.row.skuId === row.skuId);
  for (const row of [...rows].sort(transferMovementOrder)) {
    if (
      row.reversedByDocumentId ||
      (row.document?.status !== 'CONFIRMED' && row.document)
    )
      throw new BadRequestException(
        `El historial de ${row.document?.consecutive ?? row.id} requiere conciliar una anulación o documento pendiente.`,
      );
    if (!['OUT', 'ON_SITE', 'IN', 'TRANSIT', 'LOSS'].includes(row.movementType))
      throw new BadRequestException(
        `El movimiento ${row.document?.consecutive ?? row.id} requiere conciliar su ajuste antes de trasladar.`,
      );
    if (['OUT', 'ON_SITE'].includes(row.movementType)) {
      const count =
        row.movementType === 'OUT' ? row.quantity.negated() : row.quantity;
      if (
        count.lte(0) ||
        (row.assetId &&
          (!count.eq(1) ||
            lots.some((lot) => same(lot, row) && lot.remaining.gt(0))))
      )
        throw new BadRequestException(
          'Las cantidades del historial no corresponden a una entrega válida.',
        );
      const candidates =
        row.document?.items.filter((item) =>
          row.worksiteTransferInbound?.inboundItemId
            ? item.id === row.worksiteTransferInbound.inboundItemId
            : row.assetId
              ? item.assetId === row.assetId
              : !item.assetId &&
                item.skuId === row.skuId &&
                (!item.condition || item.condition === row.ownerWarehouseId),
        ) ?? [];
      const sourceItem =
        !isReviewableOpening(row) && candidates.length === 1
          ? candidates[0]
          : null;
      lots.push({
        row,
        sourceItem,
        remaining: count,
        label: row.asset
          ? correctionAssetLabel(row.asset)
          : (row.sku?.name ?? 'Material'),
        issue: isReviewableOpening(row)
          ? 'Saldo inicial importado: requiere confirmar obra y fechas originales.'
          : !row.document
            ? 'La entrega no tiene una remisión documental para comprobar sus condiciones.'
            : candidates.length !== 1
              ? 'El saldo no tiene un renglón documental único; requiere conciliación.'
              : sourceItem?.accessoryId ||
                  sourceItem?.componentParentAssetId ||
                  sourceItem?.parentCompositionNodeId ||
                  sourceItem?.parentSourceDocumentItemId ||
                  sourceItem?.parentLegacyOriginId
                ? 'El equipo pertenece a un conjunto o composición vinculada.'
                : null,
      });
      continue;
    }
    if (row.quantity.lte(0))
      throw new BadRequestException(
        'Hay una salida de obra con cantidad no válida.',
      );
    let pending = row.quantity;
    const consume = (
      quantity: Prisma.Decimal,
      sourceItemId?: string | null,
      sourceLedgerId?: string,
    ) => {
      let remaining = quantity;
      for (const lot of lots.filter(
        (lot) =>
          same(lot, row) &&
          (!sourceItemId || lot.sourceItem?.id === sourceItemId) &&
          (!sourceLedgerId || lot.row.id === sourceLedgerId),
      )) {
        const take = Prisma.Decimal.min(lot.remaining, remaining);
        if (take.lte(0)) continue;
        lot.remaining = lot.remaining.minus(take);
        remaining = remaining.minus(take);
        if (remaining.isZero()) break;
      }
      if (remaining.gt(0))
        throw new BadRequestException(
          `El documento ${row.document?.consecutive ?? row.id} consume unidades sin saldo de origen identificable.`,
        );
    };
    if (row.worksiteTransferOutbound) {
      consume(pending, null, row.worksiteTransferOutbound.sourceLedgerId);
      continue;
    }
    const lines =
      row.document?.type === 'RETURN'
        ? row.document.items.filter((item) =>
            row.assetId
              ? item.assetId === row.assetId
              : !item.assetId &&
                item.skuId === row.skuId &&
                (!item.condition || item.condition === row.ownerWarehouseId),
          )
        : [];
    for (const line of lines) {
      const used = usedReturnItems.get(line.id) ?? new Prisma.Decimal(0);
      const take = Prisma.Decimal.min(
        new Prisma.Decimal(line.assetId ? 1 : (line.quantity ?? 0)).minus(used),
        pending,
      );
      if (take.lte(0)) continue;
      consume(take, line.sourceDocumentItemId);
      usedReturnItems.set(line.id, used.plus(take));
      pending = pending.minus(take);
      if (pending.isZero()) break;
    }
    if (pending.gt(0)) consume(pending);
  }
  return lots;
}
export async function loadTransferSources(
  tx: Prisma.TransactionClient,
  siteId: string,
) {
  const rows = await tx.stockLedger.findMany({
    where: { customerWorksiteId: siteId },
    include: transferSourceInclude,
    orderBy: [
      { effectiveAt: 'asc' },
      { appendOrder: { sort: 'asc', nulls: 'first' } },
      { createdAt: 'asc' },
      { id: 'asc' },
    ],
    take: 50001,
  });
  if (rows.length > 50000)
    throw new BadRequestException(
      'El historial supera 50.000 movimientos; requiere conciliación por lotes.',
    );
  const groups = new Map<string, TransferSourceRow[]>();
  for (const row of rows) {
    const key = `${row.assetId ?? row.skuId}:${row.ownerWarehouseId}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const lots: TransferLot[] = [];
  const issues: Array<{ reference: string; message: string }> = [];
  for (const [reference, group] of groups) {
    try {
      lots.push(...replayTransferSources(group));
    } catch (error) {
      if (!(error instanceof BadRequestException)) throw error;
      issues.push({ reference, message: error.message });
    }
  }
  for (const lot of lots) {
    if (
      lot.row.assetId &&
      lot.sourceItem?.quantity &&
      !lot.sourceItem.quantity.eq(1)
    )
      lot.issue =
        'El renglón serial tiene una cantidad distinta de una unidad.';
    if (
      !lot.row.assetId &&
      lot.sourceItem &&
      rows.some(
        (row) =>
          row.id !== lot.row.id &&
          row.refDocumentId === lot.row.refDocumentId &&
          row.skuId === lot.row.skuId &&
          ['OUT', 'ON_SITE'].includes(row.movementType),
      )
    )
      lot.issue =
        'La entrega tiene varios movimientos para el mismo renglón. Requiere conciliar su propietario y lote antes de un traslado parcial.';
  }
  return { rows, lots, issues };
}
export function transferLotView(lot: TransferLot) {
  return {
    sourceLedgerId: lot.row.id,
    sourceItemId: lot.sourceItem?.id ?? null,
    assetId: lot.row.assetId,
    skuId: lot.row.asset?.skuId ?? lot.row.skuId,
    ownerWarehouseId: lot.row.ownerWarehouseId,
    owner: lot.row.ownerWarehouse.name,
    label: lot.label,
    quantity: lot.remaining.toString(),
    deliveredAt: lot.row.effectiveAt.toISOString(),
    deliveredOn: inventoryBusinessDay(lot.row.effectiveAt),
    documentId: lot.row.refDocumentId,
    documentNumber: lot.row.document?.consecutive ?? 'Entrega histórica',
    openingReviewRequired: isReviewableOpening(lot.row),
    issue: lot.issue,
  };
}
