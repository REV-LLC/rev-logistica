import { civilDate } from '../common/civil-date';
import { isReviewableOpening } from './worksite-transfer-sources';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AnnexSourceService } from '../annexes/annex-source.service';
import { CorrectionAnnexesService } from '../annexes/correction-annexes.service';
import { annexInputSchema } from '../annexes/annex-input';
import { DocumentPdfSnapshotService } from '../documents/document-pdf-snapshot.service';
import { inventoryBusinessDay } from '../inventory/business-date-ledger-order';
import { lockBulkStock } from '../inventory/bulk-stock-lock';
import {
  loadTransferSources,
  transferSiteSelect,
  type TransferLot,
} from './worksite-transfer-sources';
import {
  transferUuid,
  transferCode,
  transferHash,
  jsonValue,
  nextTransferDay,
  type DispatchTransferRequest,
  type ReceiveTransferRequest,
  type TransferPlan,
  type TransferPreview,
} from './worksite-transfer.contract';
const cut = (day: string) => {
  const n = Number(day.slice(8));
  return {
    from: day.slice(0, 8) + (n <= 15 ? '01' : '16'),
    to:
      n <= 15
        ? day.slice(0, 8) + '15'
        : new Date(
            Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0),
          )
            .toISOString()
            .slice(0, 10),
  };
};
const include = {
  lines: true,
  originSite: { select: transferSiteSelect },
  destinationSite: { select: transferSiteSelect },
} satisfies Prisma.WorksiteTransferInclude;
@Injectable()
export class WorksiteTransferPlanner {
  constructor(
    private readonly source: AnnexSourceService,
    private readonly annexes: CorrectionAnnexesService,
    private readonly pdf: DocumentPdfSnapshotService,
  ) {}
  async plan(
    tx: Prisma.TransactionClient,
    commandId: string,
  ): Promise<TransferPlan> {
    const command = await tx.worksiteTransferCommand.findUniqueOrThrow({
      where: { id: commandId },
    });
    const transfer = await tx.worksiteTransfer.findUniqueOrThrow({
      where: { id: command.transferId },
      include,
    });
    const receiving = command.phase === 'RECEIVE';
    if (transfer.status !== (receiving ? 'IN_TRANSIT' : 'DRAFT'))
      throw new ConflictException(
        'El estado del traslado cambió. Vuelve a consultar.',
      );
    const req = command.request as unknown as DispatchTransferRequest &
      ReceiveTransferRequest;
    const sites = [transfer.originSiteId, transfer.destinationSiteId].sort();
    await tx.$queryRaw(
      Prisma.sql`SELECT id FROM "CustomerWorksite" WHERE id IN (${Prisma.join(sites)}) ORDER BY id FOR UPDATE`,
    );
    const { originSite: origin, destinationSite: destination } = transfer;
    if (
      origin.id === destination.id ||
      origin.customerId !== destination.customerId
    )
      throw new BadRequestException(
        'El origen y destino deben ser obras distintas del mismo cliente.',
      );
    if (
      transfer.mode === 'PHYSICAL' &&
      (!origin.active ||
        !destination.active ||
        !origin.worksite.active ||
        !destination.worksite.active ||
        !origin.customer.active)
    )
      throw new BadRequestException(
        'El cliente y ambas obras deben estar activos para un traslado físico.',
      );
    const loaded = await loadTransferSources(tx, origin.id);
    const selected: Array<{ lot: TransferLot; quantity: Prisma.Decimal }> = [];
    if (!receiving) {
      if (
        new Set(req.items.map((item) => item.sourceLedgerId)).size !==
        req.items.length
      )
        throw new BadRequestException('No repitas un lote de origen.');
      for (const item of req.items) {
        const lot = loaded.lots.find(
          (lot) => lot.row.id === item.sourceLedgerId,
        );
        const quantity = new Prisma.Decimal(item.quantity);
        if (!lot || lot.remaining.lt(quantity))
          throw new BadRequestException(
            'El lote seleccionado ya no tiene suficiente saldo en origen.',
          );
        if (isReviewableOpening(lot.row)) {
          if (transfer.mode !== 'CORRECTION' || !item.openingReview)
            throw new BadRequestException(
              'Este saldo inicial requiere confirmar obra, propietario, entrega e inicio de cobro en el modo Error de oficina.',
            );
          const review = item.openingReview;
          civilDate(review.originalDeliveredOn);
          civilDate(review.billingStartsOn);
          if (
            review.destinationSiteId !== destination.id ||
            review.ownerWarehouseId !== lot.row.ownerWarehouseId
          )
            throw new BadRequestException(
              'La confirmación del origen no coincide con la obra o el propietario seleccionado.',
            );
          if (
            review.originalDeliveredOn >
              inventoryBusinessDay(lot.row.effectiveAt) ||
            review.billingStartsOn < review.originalDeliveredOn ||
            review.billingStartsOn > inventoryBusinessDay(new Date())
          )
            throw new BadRequestException(
              'La entrega confirmada debe ser anterior o igual al corte; el inicio de cobro debe ser igual o posterior a la entrega y no puede ser futuro.',
            );
          if (
            await tx.documentItem.count({
              where: {
                document: {
                  customerWorksiteId: origin.id,
                  status: { in: ['DRAFT', 'IN_PROGRESS'] },
                },
                ...(lot.row.assetId
                  ? { assetId: lot.row.assetId }
                  : {
                      skuId: lot.row.skuId,
                      assetId: null,
                      OR: [
                        { condition: lot.row.ownerWarehouseId },
                        { condition: null },
                      ],
                    }),
              },
            })
          )
            throw new BadRequestException(
              'El saldo inicial tiene documentos pendientes para ese material y propietario. Resuélvelos antes de conciliar.',
            );
          const reviewDocId = transferUuid(
            transfer.id,
            `opening-document:${lot.row.id}`,
          );
          await tx.document.create({
            data: {
              id: reviewDocId,
              type: 'CUTOVER',
              status: 'CONFIRMED',
              createdBy: command.createdBy,
              createdAt: transfer.createdAt,
              docDate: new Date(`${review.originalDeliveredOn}T05:00:00Z`),
              customerWorksiteId: origin.id,
              consecutive: `OR-${transferCode(transfer.number)}-${req.items.indexOf(item) + 1}`,
              notes: `ORIGEN HISTÓRICO REVISADO. Lote ${lot.row.id}. Carga ${lot.row.effectiveAt.toISOString()}. Entrega confirmada ${review.originalDeliveredOn}; cobro ${review.billingStartsOn}. Obra correcta ${destination.id}. Actor ${command.actorLabel}. Motivo ${command.reason}. No es remisión física ni firma de recepción.`,
            },
          });
          lot.sourceItem = await tx.documentItem.create({
            data: {
              id: transferUuid(transfer.id, `opening-item:${lot.row.id}`),
              documentId: reviewDocId,
              skuId: lot.row.assetId ? null : lot.row.skuId,
              assetId: lot.row.assetId,
              quantity,
              condition: lot.row.ownerWarehouseId,
              createdAt: transfer.createdAt,
            },
          });
          lot.issue = null;
        } else if (item.openingReview)
          throw new BadRequestException(
            'La confirmación de saldo inicial no permite desbloquear una remisión normal ambigua.',
          );
        if (
          lot.sourceItem?.commercialSnapshot &&
          !Array.isArray((lot.sourceItem.commercialSnapshot as any).parts)
        )
          throw new BadRequestException(
            `${lot.label}: su instantánea comercial histórica es ilegible; requiere revisión antes de trasladar.`,
          );
        if (lot.issue)
          throw new BadRequestException(`${lot.label}: ${lot.issue}`);
        if (!lot.sourceItem || (lot.row.assetId && !quantity.eq(1)))
          throw new BadRequestException(
            'Selecciona una unidad por equipo serial.',
          );
        if (
          (lot.row.asset?.kind !== 'STANDARD' && lot.row.assetId) ||
          lot.row.asset?.isImplement
        )
          throw new BadRequestException(
            'Los conjuntos e implementos requieren revisar sus componentes antes de trasladar.',
          );
        if (lot.row.worksiteTransferId && transfer.mode === 'CORRECTION')
          throw new BadRequestException(
            'Este lote procede de otro traslado. Revisa primero el traslado anterior para corregir su atribución histórica.',
          );
        if (
          await tx.documentItem.count({
            where: {
              parentSourceDocumentItemId: lot.sourceItem.id,
              document: { status: 'CONFIRMED' },
            },
          })
        )
          throw new BadRequestException(
            `${lot.label}: tiene componentes entregados posteriormente; revisa su composición antes de trasladar.`,
          );
        const delivered =
          lot.row.movementType === 'OUT'
            ? lot.row.quantity.negated()
            : lot.row.quantity;
        if (
          transfer.mode === 'CORRECTION' &&
          lot.remaining.lt(delivered) &&
          loaded.lots.some(
            (other) =>
              other.row.id !== lot.row.id &&
              other.row.skuId === lot.row.skuId &&
              other.row.ownerWarehouseId === lot.row.ownerWarehouseId,
          )
        )
          throw new BadRequestException(
            `${lot.label}: tiene devoluciones y varios lotes del mismo material. Requiere conciliar la asignación histórica antes de corregir una parte.`,
          );
        const dependencies = await tx.documentItem.count({
          where: {
            OR: [
              { sourceDocumentItemId: lot.sourceItem.id },
              { parentSourceDocumentItemId: lot.sourceItem.id },
              { componentParentAssetId: lot.row.assetId ?? '__none__' },
            ],
            document: { status: { in: ['DRAFT', 'IN_PROGRESS'] } },
          },
        });
        if (dependencies)
          throw new BadRequestException(
            `${lot.label}: tiene documentos pendientes. Resuélvelos antes del traslado.`,
          );
        if (
          await tx.documentItem.count({
            where: {
              documentId: lot.row.refDocumentId!,
              OR: [
                { parentSourceDocumentItemId: lot.sourceItem.id },
                {
                  parentCompositionNodeId:
                    lot.sourceItem.compositionNodeId ?? '__none__',
                },
                { componentParentAssetId: lot.row.assetId ?? '__none__' },
              ],
            },
          })
        )
          throw new BadRequestException(
            `${lot.label}: tiene accesorios o componentes vinculados; requiere conciliarlos antes de trasladar.`,
          );
        selected.push({ lot, quantity });
      }
      if (
        new Set(
          selected.map(
            ({ lot }) =>
              `${lot.row.assetId ?? lot.row.skuId}:${lot.row.ownerWarehouseId}`,
          ),
        ).size !== selected.length
      )
        throw new BadRequestException(
          'Selecciona un solo lote por referencia y propietario en cada traslado.',
        );
      if (
        transfer.mode === 'CORRECTION' &&
        new Set(selected.map(({ lot }) => lot.row.refDocumentId)).size !== 1
      )
        throw new BadRequestException(
          'Corrige una remisión original a la vez para conservar sus fechas y trazabilidad.',
        );
    }
    const skuIds = [
      ...new Set(
        receiving
          ? transfer.lines.flatMap((l) =>
              l.assetId || !l.skuId ? [] : [l.skuId],
            )
          : selected.flatMap(({ lot }) =>
              lot.row.assetId || !lot.row.skuId ? [] : [lot.row.skuId],
            ),
      ),
    ];
    const assetIds = [
      ...new Set(
        receiving
          ? transfer.lines.flatMap((l) => (l.assetId ? [l.assetId] : []))
          : selected.flatMap(({ lot }) =>
              lot.row.assetId ? [lot.row.assetId] : [],
            ),
      ),
    ].sort();
    await lockBulkStock(tx, skuIds);
    if (assetIds.length)
      await tx.$queryRaw(
        Prisma.sql`SELECT id FROM "Asset" WHERE id IN (${Prisma.join(assetIds)}) ORDER BY id FOR UPDATE`,
      );
    const historical = transfer.mode === 'CORRECTION';
    const departure = receiving
      ? transfer.departedAt!
      : historical
        ? selected[0].lot.row.effectiveAt
        : new Date(req.departedAt!);
    const arrival = historical
      ? departure
      : req.arrivedAt
        ? new Date(req.arrivedAt)
        : null;
    if (
      departure.getTime() > Date.now() ||
      (arrival && (arrival < departure || arrival.getTime() > Date.now()))
    )
      throw new BadRequestException(
        'Las fechas deben ser reales, no futuras, y la llegada no puede ser anterior a la salida.',
      );
    const code = transferCode(transfer.number),
      outDoc = transferUuid(transfer.id, 'out-document'),
      inDoc = transferUuid(transfer.id, 'in-document');
    const warnings = [
      'La operación no envía correos ni WhatsApp. Las facturas externas no se modifican.',
    ];
    const preview: TransferPreview = {
      code,
      mode: transfer.mode,
      phase: command.phase,
      origin: {
        id: origin.id,
        name: origin.alias ?? origin.worksite.name,
        customer: origin.customer.name,
      },
      destination: {
        id: destination.id,
        name: destination.alias ?? destination.worksite.name,
        customer: destination.customer.name,
      },
      items: [],
      departedAt: departure.toISOString(),
      arrivedAt: arrival?.toISOString() ?? null,
      originBillsThrough:
        !historical && arrival ? inventoryBusinessDay(arrival) : null,
      destinationBillsFrom:
        !historical && arrival
          ? nextTransferDay(inventoryBusinessDay(arrival))
          : null,
      annexes: [],
      warnings,
      blockers: [],
      documents: [],
    };
    const sourceDocs = [
      ...new Set(
        (receiving
          ? transfer.lines.map(
              (line) =>
                loaded.rows.find((row) => row.id === line.sourceLedgerId)
                  ?.refDocumentId,
            )
          : selected.map(({ lot }) => lot.row.refDocumentId)
        ).filter((id): id is string => Boolean(id)),
      ),
    ];
    const evidence = await tx.fileObject.findMany({
      where: {
        documentId: { in: sourceDocs },
        fileType: {
          in: [
            'SIGNATURE_RECEIVED',
            'PHOTO_EVIDENCE',
            'GENERATED_DOCUMENT_PDF',
          ],
        },
      },
      orderBy: { id: 'asc' },
    });
    if (evidence.some((file) => file.deletionPendingAt))
      throw new ConflictException(
        'Hay evidencias de origen pendientes de eliminación. Revisa su estado antes de continuar.',
      );
    const before = jsonValue({
      transfer,
      evidence,
      rows: loaded.rows,
      sites: [origin, destination],
    });
    if (!receiving) {
      await tx.document.create({
        data: {
          id: outDoc,
          type: 'RETURN',
          status: 'CONFIRMED',
          consecutive: `${code}-S`,
          customerWorksiteId: origin.id,
          docDate: departure,
          createdAt: transfer.createdAt,
          createdBy: command.createdBy,
          notes: `${historical ? 'RECTIFICACIÓN HISTÓRICA' : 'TRASLADO ENTRE OBRAS'} ${code}. ${origin.worksite.name} a ${destination.worksite.name}. Motivo: ${command.reason}. ${historical ? 'Conserva el inicio de cobro original. No es un traslado físico.' : 'Origen cobra hasta la llegada inclusive; destino desde el día siguiente.'}`,
        },
      });
      for (const { lot, quantity } of selected) {
        if (departure < lot.row.effectiveAt)
          throw new BadRequestException(
            `${lot.label}: la salida es anterior a su entrega.`,
          );
        // A later dependency needs its own correction; never rewrite it silently.
        if (
          !historical &&
          loaded.rows.some(
            (row) =>
              row.effectiveAt > departure &&
              (lot.row.assetId
                ? row.assetId === lot.row.assetId
                : row.skuId === lot.row.skuId &&
                  row.ownerWarehouseId === lot.row.ownerWarehouseId),
          )
        )
          throw new BadRequestException(
            `${lot.label}: hay movimientos posteriores a la salida elegida; revisa esas dependencias antes de trasladar.`,
          );
        if (lot.row.assetId) {
          const latest = await tx.stockLedger.findFirst({
            where: { assetId: lot.row.assetId },
            orderBy: [
              { effectiveAt: 'desc' },
              { appendOrder: { sort: 'desc', nulls: 'last' } },
              { createdAt: 'desc' },
              { id: 'desc' },
            ],
          });
          if (latest?.id !== lot.row.id)
            throw new BadRequestException(
              `${lot.label}: su ubicación o historial posterior cambió.`,
            );
        }
        const day = inventoryBusinessDay(
            historical ? lot.row.effectiveAt : (arrival ?? departure),
          ),
          period = cut(day);
        const source = await this.source.prepareInTransaction(
          tx,
          origin.id,
          period.from,
          period.to,
          day,
          false,
        );
        const rental = source.input.rentals.find(
          (r) =>
            r.id === lot.row.id ||
            r.source.reference === lot.row.id ||
            r.id === lot.sourceItem!.id ||
            r.commercialInterval?.rentalId === lot.sourceItem!.id,
        );
        if (
          !rental ||
          rental.metering ||
          (rental.commercial?.mode && rental.commercial.mode.unit !== 'DAY')
        )
          throw new BadRequestException(
            `${lot.label}: su modalidad o lote de cobro no se puede trasladar automáticamente; requiere revisar el anexo de origen.`,
          );
        if (rental.dayAdjustments?.length && !quantity.eq(lot.remaining))
          throw new BadRequestException(
            `${lot.label}: tiene un ajuste manual de días; revisa el ajuste antes de dividir el lote.`,
          );
        if (rental.commercial?.status === 'REVIEW')
          warnings.push(
            `${lot.label}: revisión comercial pendiente. ${rental.commercial.reason ?? 'No se inventará una tarifa.'}`,
          );
        const saved = await tx.annexDraft.findMany({
          where: {
            customerWorksiteId: origin.id,
            periodTo: {
              gte: new Date(inventoryBusinessDay(lot.row.effectiveAt)),
            },
          },
          include: { revisions: { orderBy: { revision: 'desc' }, take: 1 } },
          take: 61,
        });
        if (saved.length > 60)
          throw new BadRequestException(
            'Hay más de 60 cortes de origen por revisar.',
          );
        const rules = saved.flatMap((draft) => {
          const parsed = annexInputSchema.safeParse(draft.revisions[0]?.input);
          if (!parsed.success)
            throw new BadRequestException(
              'Un anexo de origen tiene reglas ilegibles.',
            );
          const old = parsed.data.rentals.find(
            (r) =>
              r.id === rental.id ||
              r.source.reference === lot.row.id ||
              r.id === lot.sourceItem!.id,
          );
          if (!old) return [];
          if (old.dayAdjustments?.length && !quantity.eq(lot.remaining))
            throw new BadRequestException(
              'No se puede dividir un lote con días ajustados sin revisar ese acuerdo.',
            );
          return [
            {
              from: parsed.data.period.from,
              to: parsed.data.period.to,
              pricing: old.pricing,
              waivedDays: old.waivedDays,
              dayAdjustments: old.dayAdjustments,
              minimumDays: parsed.data.policy.minimumDaysByRental?.[old.id],
            },
          ];
        });
        const min =
          source.input.policy.minimumDaysByRental?.[rental.id] ??
          source.input.policy.minimumDaysBySku?.[rental.skuId] ??
          0;
        const billed = source.result.lines
          .filter(
            (line) =>
              line.kind === 'DAY' &&
              !line.waived &&
              line.key.startsWith(`${rental.id}:`),
          )
          .reduce(
            (n, line) => n.plus(line.billableUnits),
            new Prisma.Decimal(rental.priorBillableDays ?? 0),
          );
        const id = transferUuid(transfer.id, lot.row.id),
          outItem = transferUuid(id, 'out-item'),
          outLedger = transferUuid(id, 'out-ledger');
        const openingReview = req.items.find(
          (item) => item.sourceLedgerId === lot.row.id,
        )?.openingReview;
        const starts = openingReview
          ? openingReview.billingStartsOn
          : historical
            ? (rental.billingStartsOn ?? rental.deliveredOn)
            : arrival
              ? nextTransferDay(inventoryBusinessDay(arrival))
              : nextTransferDay(day);
        await tx.documentItem.create({
          data: {
            conditionNote: `${openingReview ? `SALDO INICIAL REVISADO. Lote ${lot.row.id}. Carga ${inventoryBusinessDay(lot.row.effectiveAt)} (no acredita entrega). Entrega confirmada ${openingReview.originalDeliveredOn}; cobro ${openingReview.billingStartsOn}; obra correcta ${destination.worksite.name}. ` : ''}Propietario: ${lot.row.ownerWarehouse.name}. Documento de origen: ${lot.row.document!.consecutive}. ${openingReview?'Fecha de carga':'Entrega original'}: ${inventoryBusinessDay(lot.row.effectiveAt)}.`,
            id: outItem,
            documentId: outDoc,
            assetId: lot.row.assetId,
            skuId: lot.row.assetId ? null : lot.row.skuId,
            quantity,
            condition: lot.row.ownerWarehouseId,
            sourceDocumentItemId: lot.sourceItem!.id,
            continuesRental: !historical,
            billingCutoffDate: arrival ?? departure,
            createdAt: transfer.createdAt,
          },
        });
        await tx.stockLedger.create({
          data: {
            id: outLedger,
            customerWorksiteId: origin.id,
            assetId: lot.row.assetId,
            skuId: lot.row.assetId ? null : lot.row.skuId,
            ownerWarehouseId: lot.row.ownerWarehouseId,
            quantity,
            movementType: 'TRANSIT',
            effectiveAt: historical ? lot.row.effectiveAt : departure,
            createdAt: transfer.createdAt,
            createdBy: command.createdBy,
            refDocumentId: outDoc,
            refDocumentType: 'RETURN',
            worksiteTransferId: transfer.id,
          },
        });
        await tx.worksiteTransferLine.create({
          data: {
            id,
            transferId: transfer.id,
            ...(openingReview
              ? {
                  openingOriginReview: jsonValue({
                    ...openingReview,
                    sourceLedgerId: lot.row.id,
                    importedAt: lot.row.effectiveAt.toISOString(),
                    sourceDocumentId: lot.row.refDocumentId,
                    reviewDocumentId: lot.sourceItem!.documentId,
                    quantity: quantity.toString(),
                    originalSiteId: origin.id,
                    actorId: command.createdBy,
                    actorLabel: command.actorLabel,
                    reason: command.reason,
                    reviewedAt: command.createdAt.toISOString(),
                  }) as Prisma.InputJsonValue,
                }
              : {}),
            sourceLedgerId: lot.row.id,
            sourceDocumentItemId: lot.sourceItem!.id,
            skuId: lot.row.asset?.skuId ?? lot.row.skuId,
            assetId: lot.row.assetId,
            ownerWarehouseId: lot.row.ownerWarehouseId,
            quantity,
            originalEffectiveAt: lot.row.effectiveAt,
            billingStartsOn: new Date(starts),
            minimumDays: min,
            priorBillableDays: historical ? 0 : billed,
            commercialSnapshot:
              jsonValue(
                rental.commercial ?? lot.sourceItem!.commercialSnapshot,
              ) ?? Prisma.DbNull,
            pricingSnapshot: jsonValue(rental.pricing) as Prisma.InputJsonValue,
            sourceRules: jsonValue(rules) as Prisma.InputJsonValue,
            sourceMetadata: jsonValue({
              label: lot.label,
              owner: lot.row.ownerWarehouse.name,
              originalDocument: lot.row.document!.consecutive,
              deliveredOn: rental.deliveredOn,
            }) as Prisma.InputJsonValue,
            outboundItemId: outItem,
            outboundLedgerId: outLedger,
          },
        });
      }
    }
    let lines = await tx.worksiteTransferLine.findMany({
      where: { transferId: transfer.id },
      orderBy: { id: 'asc' },
    });
    if (arrival) {
      await tx.document.create({
        data: {
          id: inDoc,
          type: 'REMISSION',
          status: 'CONFIRMED',
          consecutive: `${code}-E`,
          customerWorksiteId: destination.id,
          docDate: historical
            ? new Date(
                Math.min(
                  ...lines.map((line) =>
                    line.openingOriginReview
                      ? Date.parse(
                          `${(line.openingOriginReview as any).originalDeliveredOn}T05:00:00Z`,
                        )
                      : arrival.getTime(),
                  ),
                ),
              )
            : arrival,
          createdAt: transfer.createdAt,
          createdBy: command.createdBy,
          notes: `${historical ? 'RECTIFICACIÓN HISTÓRICA' : 'LLEGADA DE TRASLADO'} ${code}. ${origin.worksite.name} a ${destination.worksite.name}. Motivo: ${command.reason}. ${historical ? 'Inicio de cobro original conservado.' : 'Origen cobra hasta ' + inventoryBusinessDay(arrival) + ' inclusive. Destino cobra desde ' + nextTransferDay(inventoryBusinessDay(arrival)) + '.'}`,
        },
      });
      for (const line of lines) {
        if (receiving && line.assetId) {
          const latest = await tx.stockLedger.findFirst({
            where: { assetId: line.assetId },
            orderBy: [
              { effectiveAt: 'desc' },
              { appendOrder: { sort: 'desc', nulls: 'last' } },
              { createdAt: 'desc' },
              { id: 'desc' },
            ],
          });
          if (latest?.id !== line.outboundLedgerId)
            throw new BadRequestException(
              'El equipo tiene otro movimiento después de salir. Revisa su ubicación antes de recibir.',
            );
        }
        const itemId = transferUuid(line.id, 'in-item'),
          ledgerId = transferUuid(line.id, 'in-ledger');
        let credit = line.priorBillableDays;
        if (receiving) {
          const period = cut(inventoryBusinessDay(arrival));
          const prepared = await this.source.prepareInTransaction(
            tx,
            origin.id,
            period.from,
            period.to,
            inventoryBusinessDay(arrival),
            false,
          );
          const rental = prepared.input.rentals.find(
            (r) =>
              r.id === line.sourceLedgerId ||
              r.source.reference === line.sourceLedgerId ||
              r.id === line.sourceDocumentItemId ||
              r.commercialInterval?.rentalId === line.sourceDocumentItemId,
          );
          if (!rental)
            throw new BadRequestException(
              'No se pudo reconstruir la continuidad de cobro del equipo de origen.',
            );
          credit = prepared.result.lines
            .filter(
              (l) =>
                l.kind === 'DAY' &&
                !l.waived &&
                l.key.startsWith(`${rental.id}:`),
            )
            .reduce(
              (n, l) => n.plus(l.billableUnits),
              new Prisma.Decimal(rental.priorBillableDays ?? 0),
            );
        }
        const starts = historical
          ? line.billingStartsOn
          : new Date(nextTransferDay(inventoryBusinessDay(arrival)));
        await tx.documentItem.create({
          data: {
            conditionNote: `${line.openingOriginReview ? `Lote ${(line.openingOriginReview as any).sourceLedgerId}. Origen revisado por ${(line.openingOriginReview as any).actorLabel}; entrega confirmada ${(line.openingOriginReview as any).originalDeliveredOn}; carga ${(line.openingOriginReview as any).importedAt}. ` : ''}Propietario: ${(line.sourceMetadata as any).owner}. Documento de origen: ${(line.sourceMetadata as any).originalDocument}. Inicio de cobro: ${starts.toISOString().slice(0, 10)}.`,
            id: itemId,
            documentId: inDoc,
            assetId: line.assetId,
            skuId: line.assetId ? null : line.skuId,
            quantity: line.quantity,
            condition: line.ownerWarehouseId,
            commercialSnapshot: line.commercialSnapshot ?? Prisma.DbNull,
            compositionNodeId: itemId,
            createdAt: transfer.createdAt,
          },
        });
        await tx.stockLedger.create({
          data: {
            id: ledgerId,
            customerWorksiteId: destination.id,
            assetId: line.assetId,
            skuId: line.assetId ? null : line.skuId,
            ownerWarehouseId: line.ownerWarehouseId,
            quantity: line.quantity.negated(),
            movementType: 'OUT',
            effectiveAt: historical
              ? line.openingOriginReview
                ? new Date(
                    `${(line.openingOriginReview as any).originalDeliveredOn}T05:00:00Z`,
                  )
                : line.originalEffectiveAt
              : arrival,
            createdAt: transfer.createdAt,
            createdBy: command.createdBy,
            refDocumentId: inDoc,
            refDocumentType: 'REMISSION',
            worksiteTransferId: transfer.id,
          },
        });
        await tx.worksiteTransferLine.update({
          where: { id: line.id },
          data: {
            inboundItemId: itemId,
            inboundLedgerId: ledgerId,
            billingStartsOn: starts,
            priorBillableDays: credit,
          },
        });
        await tx.documentItem.update({
          where: { id: line.outboundItemId },
          data: {
            billingCutoffDate: historical ? line.originalEffectiveAt : arrival,
          },
        });
      }
      if (receiving)
        await tx.document.update({
          where: { id: outDoc },
          data: {
            correctionVersion: { increment: 1 },
            notes: `TRASLADO ${code}. Llegada registrada ${arrival.toISOString()}. Origen cobra hasta ${inventoryBusinessDay(arrival)} inclusive; destino desde ${nextTransferDay(inventoryBusinessDay(arrival))}. ${command.reason}`,
          },
        });
    }
    await tx.worksiteTransfer.update({
      where: { id: transfer.id },
      data: {
        status: historical ? 'CORRECTED' : arrival ? 'ARRIVED' : 'IN_TRANSIT',
        departedAt: departure,
        arrivedAt: arrival,
        outboundDocumentId: outDoc,
        ...(arrival
          ? {
              inboundDocumentId: inDoc,
              receivedBy: command.createdBy,
              receivedAt: command.createdAt,
            }
          : {}),
      },
    });
    // Validate physical histories after writing, before committing any document.
    for (const siteId of sites) {
      const replay = await loadTransferSources(tx, siteId);
      if (arrival && siteId === destination.id)
        for (const line of lines) {
          const arrivedLot = replay.lots.find(
            (lot) => lot.row.id === transferUuid(line.id, 'in-ledger'),
          );
          if (!arrivedLot || !arrivedLot.remaining.eq(line.quantity))
            throw new BadRequestException(
              'La obra destino tiene devoluciones anteriores que consumirían el lote trasladado sin un vínculo documental único. Revisa esas devoluciones antes de registrar una llegada retroactiva.',
            );
        }

      const identities = new Set([
        ...selected.map(
          ({ lot }) =>
            `${lot.row.assetId ?? lot.row.skuId}:${lot.row.ownerWarehouseId}`,
        ),
        ...lines.map((l) => `${l.assetId ?? l.skuId}:${l.ownerWarehouseId}`),
      ]);
      const issue = replay.issues.find((i) => identities.has(i.reference));
      if (issue) throw new BadRequestException(issue.message);
    }
    lines = await tx.worksiteTransferLine.findMany({
      where: { transferId: transfer.id },
      orderBy: { id: 'asc' },
    });
    preview.items = lines.map((line) => {
      const metadata = line.sourceMetadata as any;
      return {
        sourceLedgerId: line.sourceLedgerId,
        label: metadata.label,
        quantity: line.quantity.toString(),
        owner: metadata.owner,
        originalDocument: metadata.originalDocument,
        deliveredOn: metadata.deliveredOn,
        ...(line.openingOriginReview
          ? { openingOriginReview: line.openingOriginReview }
          : {}),
        billingStartsOn: line.billingStartsOn.toISOString().slice(0, 10),
        minimumDays: line.minimumDays,
        priorBillableDays: line.priorBillableDays.toString(),
      };
    });
    if (arrival)
      preview.annexes = await this.annexes.rebuild(tx, {
        siteIds: sites,
        fromDate: historical
          ? new Date(
              Math.min(
                ...lines.map((l) =>
                  l.openingOriginReview
                    ? Date.parse(
                        `${(l.openingOriginReview as any).originalDeliveredOn}T05:00:00Z`,
                      )
                    : l.originalEffectiveAt.getTime(),
                ),
              ),
            )
          : arrival,
        documentId: outDoc,
        ledgerIds: lines.flatMap((l) => [
          l.sourceLedgerId,
          l.outboundLedgerId,
          ...(l.inboundLedgerId ? [l.inboundLedgerId] : []),
        ]),
        documentItemIds: lines.flatMap((l) => [
          ...(l.sourceDocumentItemId ? [l.sourceDocumentItemId] : []),
          l.outboundItemId,
          ...(l.inboundItemId ? [l.inboundItemId] : []),
        ]),
        wholeDocument: false,
        preserveCommercialHistory: true,
        reason: command.reason,
        actorId: command.createdBy,
        correctionId: command.id,
      });
    await tx.fileObject.updateMany({
      where: { id: { in: evidence.map((file) => file.id) } },
      data: { historicalEvidence: true },
    });
    await tx.customerWorksite.updateMany({
      where: { id: { in: sites } },
      data: { correctionVersion: { increment: 1 } },
    });
    const docIds = [outDoc, ...(arrival ? [inDoc] : [])];
    const documents = await Promise.all(
      docIds.map((id) => this.pdf.loadDocument(id, tx)),
    );
    preview.documents = documents.map((d) => ({
      id: d.id,
      consecutive: d.consecutive!,
      kind: d.type,
    }));
    const after = jsonValue({
      status: historical ? 'CORRECTED' : arrival ? 'ARRIVED' : 'IN_TRANSIT',
      lines,
      annexes: preview.annexes,
    });
    // Exclude generated appendOrder values and wall clock audit dates from the replay fingerprint.
    return {
      preview,
      fingerprint: transferHash({
        request: command.request,
        before,
        after,
        documents,
      }),
      pdfDocuments: documents,
      beforeState: before,
      afterState: after,
      warehouseIds: [...new Set(lines.map((l) => l.ownerWarehouseId))],
      siteIds: sites,
    };
  }
}
