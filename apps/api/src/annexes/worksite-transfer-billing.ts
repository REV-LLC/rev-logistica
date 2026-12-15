import { Prisma } from '@prisma/client';
import type { AnnexInput } from './annex-input';
export async function transferBillingContext(
  tx: Prisma.TransactionClient,
  siteId: string,
) {
  return (
    tx.worksiteTransferLine?.findMany({
      where: {
        transfer: {
          status: { in: ['IN_TRANSIT', 'ARRIVED', 'CORRECTED'] },
          OR: [{ originSiteId: siteId }, { destinationSiteId: siteId }],
        },
      },
      include: { transfer: true },
      take: 10001,
    }) ?? []
  );
}
export type TransferBillingContext = Awaited<
  ReturnType<typeof transferBillingContext>
>;
/** Physical dates remain immutable; this projection is exclusively for billing. */
export function transferBillingRows<
  T extends {
    id: string;
    quantity: Prisma.Decimal;
    effectiveAt: Date;
    movementType: string;
  },
>(rows: T[], lines: TransferBillingContext): T[] {
  return rows
    .flatMap((original) => {
      let row = { ...original };
      for (const line of lines) {
        if (
          row.id === line.sourceLedgerId &&
          line.transfer.mode === 'CORRECTION'
        )
          row.quantity =
            row.movementType === 'OUT'
              ? row.quantity.plus(line.quantity)
              : row.quantity.minus(line.quantity);
        if (row.id === line.outboundLedgerId) {
          if (line.transfer.mode === 'CORRECTION' || !line.transfer.arrivedAt)
            return [];
          row = {
            ...row,
            effectiveAt: line.transfer.arrivedAt,
            rentalSourceLedgerId: line.sourceLedgerId,
          } as T;
        }
        if (row.id === line.inboundLedgerId)
          row = { ...row, billingDocumentItemId: line.inboundItemId } as T;
      }
      return row.quantity.isZero() ? [] : [row];
    })
    .sort((a, b) => a.effectiveAt.getTime() - b.effectiveAt.getTime());
}
export function transferBillingDocuments<
  T extends {
    id: string;
    docDate: Date;
    items: Array<{ id: string; quantity: Prisma.Decimal | null }>;
  },
>(documents: T[], lines: TransferBillingContext): T[] {
  return documents.flatMap((original) => {
    let doc = {
      ...original,
      items: original.items.map((item) => ({ ...item })),
    };
    for (const line of lines) {
      if (doc.id === line.transfer.outboundDocumentId) {
        if (line.transfer.mode === 'CORRECTION' || !line.transfer.arrivedAt)
          return [];
        doc.docDate = line.transfer.arrivedAt;
      }
      if (line.transfer.mode === 'CORRECTION')
        doc.items = doc.items.flatMap((item) =>
          item.id !== line.sourceDocumentItemId
            ? [item]
            : new Prisma.Decimal(item.quantity ?? 1).minus(line.quantity).gt(0)
              ? [
                  {
                    ...item,
                    quantity: new Prisma.Decimal(item.quantity ?? 1).minus(
                      line.quantity,
                    ),
                  },
                ]
              : [],
        );
    }
    return [doc as T];
  });
}
export function applyTransferBillingTerms(
  input: AnnexInput,
  lines: TransferBillingContext,
  siteId: string,
  credit = true,
) {
  for (const line of lines.filter(
    (line) =>
      line.transfer.destinationSiteId === siteId && line.inboundLedgerId,
  )) {
    for (const rental of input.rentals.filter(
      (r) =>
        r.id === line.inboundLedgerId ||
        r.source.reference === line.inboundLedgerId ||
        r.id === line.inboundItemId ||
        r.id.startsWith(`${line.inboundItemId}@`) ||
        r.commercialInterval?.rentalId === line.inboundItemId,
    )) {
      rental.billingStartsOn = line.billingStartsOn.toISOString().slice(0, 10);
      if (line.transfer.mode === 'PHYSICAL')
        rental.billingStartExclusive = true;
      if (!credit) continue;
      rental.pricing = structuredClone(
        line.pricingSnapshot,
      ) as AnnexInput['rentals'][number]['pricing'];
      input.policy.minimumDaysByRental ??= {};
      input.policy.minimumDaysByRental[rental.id] = line.minimumDays;
      if (line.transfer.mode === 'PHYSICAL')
        rental.priorBillableDays = new Prisma.Decimal(
          rental.priorBillableDays ?? 0,
        )
          .plus(line.priorBillableDays)
          .toString();
      const rules = line.sourceRules as any[];
      const rule = rules.find(
        (rule) =>
          rule.from === input.period.from && rule.to === input.period.to,
      );
      if (rule && line.transfer.mode === 'CORRECTION') {
        rental.pricing = rule.pricing;
        rental.waivedDays = rule.waivedDays;
        if (rule.dayAdjustments) rental.dayAdjustments = rule.dayAdjustments;
        if (rule.minimumDays !== undefined)
          input.policy.minimumDaysByRental[rental.id] = rule.minimumDays;
      }
    }
  }
}
