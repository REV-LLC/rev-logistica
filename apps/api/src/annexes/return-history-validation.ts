import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { inventoryBusinessDay } from '../inventory/business-date-ledger-order';
import { inventoryToAnnex } from './annex-inventory';
import { effectiveAnnexRows } from './annex-ledger-reversals';
import {
  transferBillingContext,
  transferBillingRows,
} from './worksite-transfer-billing';

export const incompleteAnnex = (issues: Array<{ code: string }>) =>
  issues.some((i) =>
    ['RETURN_ALLOCATION_REVIEW', 'INVENTORY_REVIEW'].includes(i.code),
  );

/** Complete effective history, including later returns and commercial cutoffs.
 * Runs under the caller's serializable transaction, after tentative writes and
 * before commit. No external effects may precede this validation.
 */
export async function returnHistoryIssues(
  tx: Prisma.TransactionClient,
  siteId: string,
  documentId?: string,
) {
  const touched = documentId
    ? await tx.stockLedger.findMany({
        where: { refDocumentId: documentId, customerWorksiteId: siteId },
        select: { assetId: true, skuId: true, ownerWarehouseId: true },
      })
    : null;
  if (touched && !touched.length) return [];
  const rows = await tx.stockLedger.findMany({
    where: {
      customerWorksiteId: siteId,
      ...(touched
        ? {
            OR: touched.map((r) => ({
              assetId: r.assetId,
              ...(!r.assetId ? { skuId: r.skuId } : {}),
              ownerWarehouseId: r.ownerWarehouseId,
            })),
          }
        : {}),
    },
    orderBy: [
      { effectiveAt: 'asc' },
      { appendOrder: { sort: 'asc', nulls: 'first' } },
      { createdAt: 'asc' },
      { id: 'asc' },
    ],
    include: {
      sku: true,
      asset: { include: { sku: true } },
      document: { include: { items: true } },
    },
  });
  const context = await transferBillingContext(tx, siteId);
  const effective = transferBillingRows(
    effectiveAnnexRows(rows, rows),
    context,
  ).map((row) => ({
    ...row,
    // Approval has not changed DRAFT -> CONFIRMED yet; only this operation's
    // tentative ledger is admitted. Other draft documents remain incidents.
    document:
      row.document && row.document.id === documentId
        ? { ...row.document, status: 'CONFIRMED' }
        : row.document,
    sku: row.asset?.sku ?? row.sku,
  }));
  const today = inventoryBusinessDay(new Date());
  return inventoryToAnnex(effective, {
    from: today,
    to: today,
    through: today,
  }).issues.filter((i) =>
    ['RETURN_ALLOCATION_REVIEW', 'INVENTORY_REVIEW'].includes(i.code),
  );
}
export async function assertReturnHistory(
  tx: Prisma.TransactionClient,
  siteId: string,
  documentId: string,
) {
  const issues = await returnHistoryIssues(tx, siteId, documentId);
  if (issues.length)
    throw new BadRequestException({
      code: 'RETURN_HISTORY_CONFLICT',
      message: `No se puede confirmar este cambio: ${issues.map((i) => i.message).join(' · ')} Puedes conservar la solicitud como borrador. Revisa la fecha física, el corte comercial y el origen con soporte documental antes de aplicar. Este intento no cambió el inventario.`,
      issues,
    });
}
