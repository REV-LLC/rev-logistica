import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { documentCommercialSnapshots } from '../commercial-profiles/commercial-history';
import {
  inventoryBusinessDay,
  inventoryEffectiveLowerBound,
} from '../inventory/business-date-ledger-order';
import { lockBulkStock } from '../inventory/bulk-stock-lock';
import { resolveLatestSerializedMovements } from '../inventory/serialized-ledger-location';
import { CorrectionAnnexesService } from '../annexes/correction-annexes.service';
import { DocumentPdfSnapshotService } from './document-pdf-snapshot.service';
import { validateDeliveryFuel } from './document-delivery-fuel';
import {
  correctionAssetLabel,
  correctionHash,
  correctionSiteLabel,
  jsonValue,
  type CorrectionPlan,
  type CorrectionPreview,
  type CorrectionRequest,
} from './remission-correction.contract';

export const correctionSiteSelect = {
  id: true,
  correctionVersion: true,
  alias: true,
  active: true,
  customerId: true,
  customer: { select: { id: true, name: true } },
  worksite: { select: { name: true } },
} satisfies Prisma.CustomerWorksiteSelect;
const assetInclude = {
  sku: true,
  warehouseOwner: true,
} satisfies Prisma.AssetInclude;
const documentInclude = {
  items: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: {
      asset: { include: assetInclude },
      sku: true,
      sourceWarehouse: true,
    },
  },
  customerWorksite: { select: correctionSiteSelect },
  files: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
  ledger: {
    orderBy: [
      { effectiveAt: 'asc' },
      { appendOrder: { sort: 'asc', nulls: 'first' } },
      { createdAt: 'asc' },
      { id: 'asc' },
    ],
  },
} satisfies Prisma.DocumentInclude;
type Document = Prisma.DocumentGetPayload<{ include: typeof documentInclude }>;
type Asset = Prisma.AssetGetPayload<{ include: typeof assetInclude }>;
const movementOrder = (a: any, b: any) =>
  a.effectiveAt.getTime() - b.effectiveAt.getTime() ||
  (a.appendOrder ?? -1) - (b.appendOrder ?? -1) ||
  a.createdAt.getTime() - b.createdAt.getTime() ||
  a.id.localeCompare(b.id);
const arrival = (row: { movementType: string; quantity: Prisma.Decimal }) =>
  row.movementType === 'OUT' ? row.quantity.negated() : row.quantity;

@Injectable()
export class RemissionCorrectionPlanner {
  constructor(
    private readonly pdf: DocumentPdfSnapshotService,
    private readonly annexes: CorrectionAnnexesService,
  ) {}

  async load(tx: Prisma.TransactionClient, documentId: string) {
    const doc = await tx.document.findUnique({
      where: { id: documentId },
      include: documentInclude,
    });
    if (!doc) throw new NotFoundException('No se encontró la remisión.');
    return doc;
  }
  private itemView(item: Document['items'][number]) {
    return {
      id: item.id,
      assetId: item.assetId,
      skuId: item.asset?.skuId ?? item.skuId,
      label: item.asset
        ? correctionAssetLabel(item.asset)
        : (item.sku?.name ?? item.requestedTag ?? 'Elemento'),
      quantity: item.assetId ? '1' : (item.quantity?.toString() ?? '0'),
      ownerWarehouseId: item.condition,
      ownerWarehouseName: item.asset?.warehouseOwner.name ?? '',
      sourceWarehouseId: item.sourceWarehouseId,
      sourceWarehouseName: item.sourceWarehouse?.name ?? '',
    };
  }
  private documentView(doc: Document) {
    return {
      id: doc.id,
      consecutive: doc.consecutive,
      docDate: doc.docDate.toISOString(),
      correctionVersion: doc.correctionVersion,
      customerWorksiteId: doc.customerWorksiteId,
      siteLabel: doc.customerWorksite
        ? correctionSiteLabel(doc.customerWorksite)
        : '',
      evidenceIds: doc.files.map((file) => file.id),
      items: doc.items.map((item) => this.itemView(item)),
    };
  }

  /** The caller either rolls this transaction back (preview) or commits all effects. */
  async plan(
    tx: Prisma.TransactionClient,
    documentId: string,
    request: CorrectionRequest,
    actorId: string,
    correctionId: string,
  ): Promise<CorrectionPlan> {
    await tx.$queryRaw(
      Prisma.sql`SELECT id FROM "Document" WHERE id=${documentId} FOR UPDATE`,
    );
    const doc = await this.load(tx, documentId);
    if (
      await tx.worksiteTransfer.count({
        where: {
          OR: [
            { outboundDocumentId: documentId },
            { inboundDocumentId: documentId },
            {
              lines: { some: { sourceLedger: { refDocumentId: documentId } } },
            },
          ],
        },
      })
    )
      throw new BadRequestException(
        'Esta remisión participa en un traslado entre obras. Revisa su historial de traslados antes de modificarla.',
      );
    if (doc.status !== 'CONFIRMED' || doc.type !== 'REMISSION')
      throw new BadRequestException(
        'Solo se pueden corregir remisiones aprobadas.',
      );
    const targetId = request.customerWorksiteId ?? doc.customerWorksiteId;
    if (!doc.customerWorksiteId || !targetId || !doc.customerWorksite)
      throw new BadRequestException('La remisión no tiene una obra válida.');
    const siteIds = [...new Set([doc.customerWorksiteId, targetId])].sort();
    await tx.$queryRaw(
      Prisma.sql`SELECT id FROM "CustomerWorksite" WHERE id IN (${Prisma.join(siteIds)}) ORDER BY id FOR UPDATE`,
    );
    const target = await tx.customerWorksite.findUnique({
      where: { id: targetId },
      select: correctionSiteSelect,
    });
    if (!target)
      throw new BadRequestException(
        'No se encontró la obra destino ni su cliente.',
      );
    const siteChanged = target.id !== doc.customerWorksiteId;
    const before = this.documentView(doc);
    const preview: CorrectionPreview = {
      before,
      after: {
        ...before,
        customerWorksiteId: target.id,
        siteLabel: correctionSiteLabel(target),
        correctionVersion: doc.correctionVersion + 1,
      },
      siteChange: siteChanged
        ? {
            before: {
              id: doc.customerWorksiteId,
              label: correctionSiteLabel(doc.customerWorksite),
              customer: doc.customerWorksite.customer.name,
            },
            after: {
              id: target.id,
              label: correctionSiteLabel(target),
              customer: target.customer.name,
            },
          }
        : null,
      itemChanges: [],
      inventoryEffects: [],
      annexes: [],
      blockers: [],
      warnings: [],
      preserved: {
        docDate: doc.docDate.toISOString(),
        files: true,
        quantities: true,
        ledgerDates: doc.ledger.map((row) => ({
          id: row.id,
          effectiveAt: row.effectiveAt.toISOString(),
        })),
      },
      pdf: {
        archivePrevious: true,
        originalPhotos: doc.files.filter(
          (file) => file.fileType === 'PHOTO_EVIDENCE',
        ).length,
        originalSignature: doc.files.some(
          (file) => file.fileType === 'SIGNATURE_RECEIVED',
        ),
      },
      liveSites: siteIds.map((id) =>
        id === target.id
          ? correctionSiteLabel(target)
          : correctionSiteLabel(doc.customerWorksite!),
      ),
    };
    const plan: CorrectionPlan = {
      preview,
      fingerprint: '',
      cache: { siteIds, warehouseIds: [] },
    };
    const finish = (extra: unknown = {}) => {
      plan.fingerprint = correctionHash({
        request,
        before: doc,
        target,
        preview,
        extra,
      });
      return plan;
    };
    if (doc.files.some((file) => file.deletionPendingAt))
      preview.blockers.push(
        'Hay una eliminación de evidencia en curso. Completa o reintenta esa eliminación antes de corregir.',
      );
    if (!target.active)
      preview.warnings.push(
        'La obra destino está inactiva actualmente; se corregirá exclusivamente el historial original.',
      );
    const itemIds = new Set(doc.items.map((item) => item.id));
    if (
      new Set(request.replacements.map((item) => item.itemId)).size !==
      request.replacements.length
    )
      preview.blockers.push(
        'El mismo renglón no puede reemplazarse dos veces.',
      );
    if (request.replacements.some((item) => !itemIds.has(item.itemId)))
      preview.blockers.push(
        'Uno de los renglones seleccionados no pertenece a esta remisión.',
      );
    const replacements = request.replacements.filter(
      (change) =>
        doc.items.find((item) => item.id === change.itemId)?.assetId !==
        change.assetId,
    );
    if (!siteChanged && !replacements.length)
      preview.blockers.push(
        'Selecciona una obra o un equipo diferente para corregir.',
      );
    if (
      !doc.ledger.length ||
      doc.ledger.some(
        (row) =>
          !['OUT', 'ON_SITE'].includes(row.movementType) ||
          row.reversedByDocumentId ||
          !arrival(row).gt(0),
      )
    ) {
      preview.blockers.push(
        'Los movimientos originales no son una salida simple vigente; hay ajustes, anulaciones o signos que requieren conciliación.',
      );
    }
    if (
      doc.items.some((item) => item.accessoryId) ||
      (await tx.accessoryMovement.count({ where: { documentId } }))
    ) {
      preview.blockers.push(
        'La remisión contiene accesorios con saldos independientes. Se requiere corregir primero su composición y trazabilidad; no se moverán parcialmente.',
      );
    }
    const affectedItems = siteChanged
      ? doc.items
      : doc.items.filter((item) =>
          replacements.some((change) => change.itemId === item.id),
        );
    const affectedIds = affectedItems.map((item) => item.id);
    const affectedAssets = affectedItems.flatMap((item) =>
      item.assetId ? [item.assetId] : [],
    );
    if (
      affectedItems.some(
        (item) =>
          item.parentSourceDocumentItemId ||
          item.parentLegacyOriginId ||
          item.sourceDocumentItemId,
      )
    )
      preview.blockers.push(
        'Hay renglones ligados a una entrega o composición anterior; no se puede cambiar su origen parcialmente.',
      );
    const derived = affectedIds.length
      ? await tx.documentItem.findMany({
          where: {
            OR: [
              { sourceDocumentItemId: { in: affectedIds } },
              { parentSourceDocumentItemId: { in: affectedIds } },
            ],
            document: { status: { not: 'VOID' as any } },
          },
          include: {
            document: {
              select: { id: true, consecutive: true, type: true, status: true },
            },
          },
          take: 21,
        })
      : [];
    if (derived.length)
      preview.blockers.push(
        `Hay devoluciones o composiciones dependientes: ${derived.map((item) => item.document.consecutive ?? item.document.id).join(', ')}. Corrige esas dependencias antes de continuar.`,
      );
    if (
      (await tx.providerReceiptItem.count({
        where: {
          sourceDocumentId: documentId,
          receiptDocument: { status: { not: 'VOID' as any } },
        },
      })) ||
      (await tx.document.count({
        where: {
          providerSourceDocumentId: documentId,
          status: { not: 'VOID' as any },
        },
      }))
    )
      preview.blockers.push(
        'La remisión tiene recepciones de proveedor dependientes; concilia esos comprobantes antes de corregir su origen.',
      );
    const assetIds = [
      ...new Set([
        ...doc.items.flatMap((item) => (item.assetId ? [item.assetId] : [])),
        ...replacements.map((change) => change.assetId),
      ]),
    ].sort();
    const skuIds = [
      ...new Set(doc.items.flatMap((item) => (item.skuId ? [item.skuId] : []))),
    ];
    await lockBulkStock(tx, skuIds);
    if (assetIds.length)
      await tx.$queryRaw(
        Prisma.sql`SELECT id FROM "Asset" WHERE id IN (${Prisma.join(assetIds)}) ORDER BY id FOR UPDATE`,
      );
    const assets = assetIds.length
      ? await tx.asset.findMany({
          where: { id: { in: assetIds } },
          include: assetInclude,
          orderBy: { id: 'asc' },
        })
      : [];
    const histories = assetIds.length
      ? await tx.stockLedger.findMany({
          where: { assetId: { in: assetIds } },
          orderBy: [
            { effectiveAt: 'asc' },
            { appendOrder: { sort: 'asc', nulls: 'first' } },
            { createdAt: 'asc' },
            { id: 'asc' },
          ],
          include: { document: { select: { consecutive: true } } },
          take: 50001,
        })
      : [];
    if (histories.length > 50000)
      preview.blockers.push(
        'El historial de equipos supera el límite de conciliación interactiva. Requiere revisión por lotes.',
      );
    const affectedLedger = doc.ledger.filter(
      (row) =>
        siteChanged ||
        replacements.some(
          (change) =>
            doc.items.find((item) => item.id === change.itemId)?.assetId ===
            row.assetId,
        ),
    );
    if (
      affectedLedger.length &&
      (await tx.legacyEquipmentOrigin.count({
        where: { sourceLedgerId: { in: affectedLedger.map((row) => row.id) } },
      }))
    )
      preview.blockers.push(
        'Los movimientos tienen orígenes históricos de composición revisados; se requiere conciliar esos vínculos antes de corregir.',
      );
    for (const item of affectedItems) {
      if (
        item.billingCutoffDate ||
        item.returnedAt ||
        item.billingStatus !== 'OPEN'
      )
        preview.blockers.push(
          `${item.asset ? correctionAssetLabel(item.asset) : item.sku?.name}: tiene cortes o cierre de cobro registrados; requiere conciliar su devolución/corte.`,
        );
      if (item.assetId) {
        const row = doc.ledger.find((move) => move.assetId === item.assetId);
        const later = row
          ? histories.find(
              (move) =>
                move.assetId === item.assetId &&
                move.refDocumentId !== documentId &&
                !move.isOpeningBalance &&
                movementOrder(move, row) > 0,
            )
          : undefined;
        if (later)
          preview.blockers.push(
            `${correctionAssetLabel(item.asset!)} tiene movimiento posterior en ${later.document?.consecutive ?? later.refDocumentId ?? later.id} (${inventoryBusinessDay(later.effectiveAt)}). No se cambiará su historial de forma parcial.`,
          );
      }
    }
    // A legacy item can aggregate several owners. The ledger, not the first
    // item/owner match, defines every origin that would be reassigned.
    if (siteChanged) {
      const origins = new Map<string, Document['ledger'][number]>();
      for (const row of doc.ledger.filter((row) => row.skuId && !row.assetId)) {
        const key = `${row.skuId}:${row.ownerWarehouseId}`;
        if (!origins.has(key)) origins.set(key, row);
      }
      for (const original of origins.values()) {
        const consumption = await tx.stockLedger.findFirst({
          where: {
            OR: [
              { customerWorksiteId: doc.customerWorksiteId },
              {
                customerWorksiteId: null,
                document: {
                  type: 'RETURN',
                  customerWorksiteId: doc.customerWorksiteId,
                },
              },
            ],
            skuId: original.skuId,
            ownerWarehouseId: original.ownerWarehouseId,
            refDocumentId: { not: documentId },
            // Date-only legacy returns can precede the delivery's precise hour
            // within that civil day. Do not infer that they are independent.
            effectiveAt: {
              gte: inventoryEffectiveLowerBound(original.effectiveAt, 'DAY'),
            },
            movementType: { in: ['IN', 'TRANSIT', 'LOSS', 'ADJUST'] },
          },
          orderBy: { effectiveAt: 'asc' },
          include: { document: { select: { consecutive: true } } },
        });
        if (consumption)
          preview.blockers.push(
            `${doc.items.find((item) => item.skuId === original.skuId)?.sku?.name ?? 'Material'} tiene devolución, pérdida o ajuste desde el día de entrega en ${consumption.document?.consecutive ?? consumption.refDocumentId ?? consumption.id}; su asignación FIFO debe conciliarse antes del cambio de obra.`,
          );
      }
    }
    const warehouses = await tx.warehouse.findMany({
      where: {
        id: {
          in: [
            ...new Set(
              doc.ledger.flatMap((row) =>
                row.warehouseId ? [row.warehouseId] : [],
              ),
            ),
          ],
        },
      },
      select: { id: true, name: true },
    });
    const replacementsByItem = new Map<
      string,
      {
        asset: Asset;
        ledger: Document['ledger'][number];
        sourceWarehouseId: string;
      }
    >();
    for (const change of replacements) {
      const item = doc.items.find((item) => item.id === change.itemId);
      const asset = assets.find((asset) => asset.id === change.assetId);
      if (
        !item?.assetId ||
        !item.asset ||
        item.componentParentAssetId ||
        item.parentCompositionNodeId ||
        doc.items.some(
          (part) =>
            part.componentParentAssetId === item.assetId ||
            (item.compositionNodeId &&
              part.parentCompositionNodeId === item.compositionNodeId),
        )
      ) {
        preview.blockers.push(
          'El reemplazo requiere un equipo serial independiente, sin piezas o padre que quedarían incompatibles.',
        );
        continue;
      }
      if (
        !asset ||
        asset.deletedAt ||
        asset.kind !== 'STANDARD' ||
        asset.isImplement ||
        asset.assignedMotorId ||
        asset.motorConfiguration !== 'NONE'
      ) {
        preview.blockers.push(
          'El equipo correcto no existe o requiere revisar su baja, motor o configuración antes de reemplazarlo.',
        );
        continue;
      }
      if (
        doc.items.some(
          (other) => other.id !== item.id && other.assetId === asset.id,
        ) ||
        replacements.filter((other) => other.assetId === asset.id).length > 1
      )
        preview.blockers.push(
          `${correctionAssetLabel(asset)} quedaría duplicado en la remisión.`,
        );
      if (
        item.asset.kind !== 'STANDARD' ||
        item.asset.isImplement ||
        item.asset.assignedMotorId ||
        item.asset.motorConfiguration !== 'NONE' ||
        (await tx.equipmentConfiguration.count({
          where: { assetId: item.assetId, entries: { some: {} } },
        })) ||
        (await tx.equipmentConfigurationEntry.count({
          where: { assetId: item.assetId },
        })) ||
        (await tx.accessoryBalance.count({
          where: { assetId: item.assetId, quantity: { gt: 0 } },
        }))
      )
        preview.blockers.push(
          `${correctionAssetLabel(item.asset)} tiene motor, configuración o accesorios vinculados; se requiere conciliar su composición antes de reemplazarlo.`,
        );
      const rows = doc.ledger.filter((row) => row.assetId === item.assetId);
      if (
        rows.length !== 1 ||
        !arrival(rows[0]).eq(1) ||
        (item.quantity && !item.quantity.eq(1))
      ) {
        preview.blockers.push(
          `${correctionAssetLabel(item.asset)} no tiene una salida única de una unidad.`,
        );
        continue;
      }
      const row = rows[0];
      if (
        item.sourceWarehouseId &&
        item.sourceWarehouseId !==
          (row.movementType === 'OUT' ? row.warehouseId : row.ownerWarehouseId)
      )
        preview.blockers.push(
          'El origen explícito y el movimiento del equipo no coinciden; se requiere conciliar la procedencia original.',
        );
      const sourceWarehouseId =
        row.movementType === 'OUT' ? row.warehouseId : asset.warehouseOwnerId;
      if (!sourceWarehouseId) {
        preview.blockers.push(
          'La salida original no identifica una bodega física de origen.',
        );
        continue;
      }
      const later = histories.find(
        (move) =>
          move.assetId === asset.id &&
          !move.isOpeningBalance &&
          movementOrder(move, row) >= 0,
      );
      if (later)
        preview.blockers.push(
          `${correctionAssetLabel(asset)} tiene movimiento desde esa fecha en ${later.document?.consecutive ?? later.refDocumentId ?? later.id}. Corrige sus dependencias antes de usarlo históricamente.`,
        );
      const prior = histories.filter(
        (move) =>
          move.assetId === asset.id &&
          (move.isOpeningBalance || movementOrder(move, row) < 0),
      );
      const location = resolveLatestSerializedMovements(prior).get(
        asset.id,
      )?.locationMovement;
      if (location) {
        if (
          !['IN', 'ADJUST'].includes(location.movementType) ||
          !location.quantity.eq(1) ||
          location.warehouseId !== sourceWarehouseId
        )
          preview.blockers.push(
            `${correctionAssetLabel(asset)} no estaba disponible en ${sourceWarehouseId === asset.warehouseOwnerId ? asset.warehouseOwner.name : 'la bodega original'} a la fecha de la salida.`,
          );
        if (location.ownerWarehouseId !== asset.warehouseOwnerId)
          preview.blockers.push(
            `${correctionAssetLabel(asset)} tiene un propietario histórico distinto del catálogo actual; requiere revisar la procedencia.`,
          );
      } else if (prior.length)
        preview.blockers.push(
          `${correctionAssetLabel(asset)} tiene una ubicación histórica ambigua.`,
        );
      else if (asset.warehouseCurrentId !== sourceWarehouseId)
        preview.blockers.push(
          `${correctionAssetLabel(asset)} no tiene historial que respalde disponibilidad en el origen original.`,
        );
      else
        preview.warnings.push(
          `${correctionAssetLabel(asset)} no tiene movimientos fechados anteriores; se usa su disponibilidad de catálogo en ${asset.warehouseOwner.name}, sin alterar ninguna fecha.`,
        );
      if (
        asset.warehouseOwner.type === 'ALLY' &&
        sourceWarehouseId === asset.warehouseOwnerId &&
        !doc.files.some(
          (file) =>
            file.fileType === 'COMPROBANTE_SALIDA_PROVEEDOR' &&
            file.providerWarehouseId === asset.warehouseOwnerId,
        )
      ) {
        preview.blockers.push(
          `Falta el comprobante original de salida de ${asset.warehouseOwner.name} para el equipo correcto. Adjunta la evidencia correspondiente antes de crear otra vista previa.`,
        );
      }
      if (
        (await tx.equipmentConfiguration.count({
          where: { assetId: asset.id, entries: { some: {} } },
        })) ||
        (await tx.equipmentConfigurationEntry.count({
          where: { assetId: asset.id },
        })) ||
        (await tx.accessoryBalance.count({
          where: { assetId: asset.id, quantity: { gt: 0 } },
        }))
      )
        preview.blockers.push(
          `${correctionAssetLabel(asset)} pertenece a una configuración o lleva accesorios; no se reemplazará dejando piezas inconsistentes.`,
        );
      replacementsByItem.set(item.id, {
        asset,
        ledger: row,
        sourceWarehouseId,
      });
      preview.itemChanges.push({
        itemId: item.id,
        before: {
          ...this.itemView(item),
          ownerWarehouseId: row.ownerWarehouseId,
        },
        after: {
          ...this.itemView(item),
          assetId: asset.id,
          skuId: asset.skuId,
          label: correctionAssetLabel(asset),
          ownerWarehouseId: asset.warehouseOwnerId,
          ownerWarehouseName: asset.warehouseOwner.name,
          sourceWarehouseId,
          sourceWarehouseName:
            row.movementType === 'ON_SITE'
              ? asset.warehouseOwner.name
              : (item.sourceWarehouse?.name ??
                warehouses.find((warehouse) => warehouse.id === row.warehouseId)
                  ?.name ??
                'Bodega original'),
        },
        quantity: '1',
      });
    }
    // Verify original quantities before touching any row, including grouped bulk postings.
    const bulk = new Map<string, Prisma.Decimal>();
    for (const item of doc.items.filter(
      (item) => item.skuId && !item.assetId && !item.accessoryId,
    ))
      bulk.set(
        item.skuId!,
        (bulk.get(item.skuId!) ?? new Prisma.Decimal(0)).plus(
          item.quantity ?? 0,
        ),
      );
    for (const [skuId, count] of bulk)
      if (
        !doc.ledger
          .filter((row) => row.skuId === skuId && !row.assetId)
          .reduce((sum, row) => sum.plus(arrival(row)), new Prisma.Decimal(0))
          .eq(count)
      )
        preview.blockers.push(
          'Las cantidades originales del documento y del historial no coinciden; primero se requiere conciliar esos movimientos.',
        );
    if (
      doc.ledger.some((row) =>
        row.assetId
          ? !doc.items.some((item) => item.assetId === row.assetId)
          : !row.skuId || !bulk.has(row.skuId),
      )
    )
      preview.blockers.push(
        'Existen movimientos de inventario ajenos a los renglones actuales de la remisión.',
      );
    for (const item of doc.items.filter((item) => item.assetId)) {
      const rows = doc.ledger.filter((row) => row.assetId === item.assetId);
      if (
        rows.length !== 1 ||
        !arrival(rows[0]).eq(1) ||
        (item.quantity != null && !item.quantity.eq(1))
      ) {
        preview.blockers.push(
          `${correctionAssetLabel(item.asset!)} no tiene una entrega original individual de una unidad. Concilia sus renglones y movimientos antes de corregir.`,
        );
      }
    }
    const originalAssetCount = doc.items.filter((item) => item.assetId).length;
    if (
      new Set(doc.items.flatMap((item) => (item.assetId ? [item.assetId] : [])))
        .size !== originalAssetCount
    )
      preview.blockers.push(
        'La remisión original contiene equipos duplicados; requiere conciliar sus renglones antes de corregir.',
      );
    if (doc.ledger.filter((row) => row.assetId).length !== originalAssetCount)
      preview.blockers.push(
        'Los equipos originales y sus movimientos no tienen correspondencia uno a uno.',
      );
    preview.blockers = [...new Set(preview.blockers)];
    plan.cache.warehouseIds = [
      ...new Set(
        [
          doc.warehouseId,
          ...doc.ledger.flatMap((row) => [
            row.warehouseId,
            row.ownerWarehouseId,
          ]),
          ...assets.map((asset) => asset.warehouseOwnerId),
        ].filter((id): id is string => Boolean(id)),
      ),
    ];
    if (preview.blockers.length) return finish({ histories, assets });

    plan.auditBefore = jsonValue({ document: doc, assets });
    const beforePdf = await this.pdf.loadDocument(documentId, tx);
    if (!doc.files.some((file) => file.fileType === 'GENERATED_DOCUMENT_PDF'))
      plan.beforePdfDocument = jsonValue(beforePdf);
    try {
      if (siteChanged) {
        await tx.document.update({
          where: { id: documentId },
          data: { customerWorksiteId: target.id },
        });
        await tx.stockLedger.updateMany({
          where: { refDocumentId: documentId },
          data: { customerWorksiteId: target.id },
        });
      }
      for (const [itemId, replacement] of replacementsByItem) {
        const old = doc.items.find((item) => item.id === itemId)!;
        await tx.documentItem.update({
          where: { id: itemId },
          data: {
            assetId: replacement.asset.id,
            skuId: old.skuId ? replacement.asset.skuId : null,
            condition: replacement.asset.warehouseOwnerId,
            sourceWarehouseId: old.sourceWarehouseId
              ? replacement.sourceWarehouseId
              : null,
            commercialSnapshot: Prisma.DbNull,
          },
        });
        await tx.stockLedger.update({
          where: { id: replacement.ledger.id },
          data: {
            assetId: replacement.asset.id,
            skuId: null,
            ownerWarehouseId: replacement.asset.warehouseOwnerId,
          },
        });
      }
      if (replacementsByItem.size) {
        await validateDeliveryFuel(tx, {
          type: 'REMISSION',
          items: (await this.load(tx, documentId)).items,
        });
        const snapshots = await documentCommercialSnapshots(
          tx,
          documentId,
          false,
        );
        for (const itemId of replacementsByItem.keys()) {
          const snapshot = snapshots.get(itemId) ?? {
            status: 'REVIEW',
            reason:
              'Corrección histórica: el equipo correcto requiere revisión comercial',
            parts: [],
          };
          if (snapshot.status === 'REVIEW') {
            snapshot.reason = `Corrección histórica: el equipo correcto requiere revisión comercial. ${snapshot.reason ?? ''}`;
            preview.warnings.push(
              `${replacementsByItem.get(itemId)!.asset.sku.name}: modalidad comercial pendiente de revisión; no se reutilizará la tarifa del equipo anterior.`,
            );
          }
          await tx.documentItem.update({
            where: { id: itemId },
            data: {
              commercialSnapshot: snapshot as unknown as Prisma.InputJsonValue,
            },
          });
        }
        for (const assetId of [
          ...new Set(
            [...replacementsByItem.values()].flatMap((replacement) => [
              replacement.ledger.assetId!,
              replacement.asset.id,
            ]),
          ),
        ]) {
          const rows = await tx.stockLedger.findMany({ where: { assetId } });
          const location =
            resolveLatestSerializedMovements(rows).get(
              assetId,
            )?.locationMovement;
          const removed = [...replacementsByItem.values()].find(
            (replacement) => replacement.ledger.assetId === assetId,
          );
          const fallback = removed
            ? (removed.ledger.warehouseId ?? removed.ledger.ownerWarehouseId)
            : null;
          const warehouse = location
            ? ['IN', 'ADJUST'].includes(location.movementType) &&
              location.quantity.gt(0)
              ? location.warehouseId
              : null
            : fallback;
          await tx.asset.update({
            where: { id: assetId },
            data: { warehouseCurrentId: warehouse },
          });
        }
      }
      const after = await this.load(tx, documentId);
      // Every identifier, original timestamp and quantity remains unchanged.
      for (const row of doc.ledger) {
        const changed = after.ledger.find((entry) => entry.id === row.id)!;
        if (
          !changed ||
          !changed.quantity.eq(row.quantity) ||
          changed.effectiveAt.getTime() !== row.effectiveAt.getTime()
        )
          throw new Error(
            'La corrección alteró una fecha, cantidad o identidad de movimiento.',
          );
      }
      if (
        after.docDate.getTime() !== doc.docDate.getTime() ||
        after.items.some(
          (item) =>
            !doc.items
              .find((old) => old.id === item.id)
              ?.quantity?.equals(item.quantity ?? 0) &&
            (item.quantity != null ||
              doc.items.find((old) => old.id === item.id)?.quantity != null),
        )
      )
        throw new Error(
          'La corrección alteró datos documentales que debía conservar.',
        );
      preview.after = {
        ...this.documentView(after),
        correctionVersion: doc.correctionVersion + 1,
      };
      preview.inventoryEffects = affectedLedger.map((row) => ({
        label: row.assetId
          ? correctionAssetLabel(
              doc.items.find((item) => item.assetId === row.assetId)!.asset!,
            )
          : (doc.items.find((item) => item.skuId === row.skuId)?.sku?.name ??
            'Material'),
        ledgerId: row.id,
        effectiveAt: row.effectiveAt.toISOString(),
        quantity: arrival(row).toString(),
        before: `${correctionSiteLabel(doc.customerWorksite!)} / procedencia original conservada en auditoría`,
        after: `${correctionSiteLabel(target)}${preview.itemChanges.some((item) => item.before.assetId === row.assetId) ? ' / equipo y procedencia correctos' : ' / mismo equipo y procedencia'}`,
      }));
      // A browser holding an annex from before this correction must reload it
      // before saving, including periods that have never had a saved draft.
      await tx.customerWorksite.updateMany({
        where: { id: { in: siteIds } },
        data: { correctionVersion: { increment: 1 } },
      });
      const fromDate = new Date(
        Math.min(
          doc.docDate.getTime(),
          ...affectedLedger.map((row) => row.effectiveAt.getTime()),
        ),
      );
      preview.annexes = await this.annexes.rebuild(tx, {
        documentId,
        ledgerIds: affectedLedger.map((row) => row.id),
        documentItemIds: affectedIds,
        wholeDocument: siteChanged,
        siteIds,
        fromDate,
        reason: request.reason,
        actorId,
        correctionId,
      });
      const pdfDocument = await this.pdf.loadDocument(documentId, tx);
      plan.pdfDocument = jsonValue(pdfDocument);
      plan.auditAfter = jsonValue({
        document: after,
        assets: await tx.asset.findMany({
          where: { id: { in: assetIds } },
          include: assetInclude,
          orderBy: { id: 'asc' },
        }),
      });
      return finish({
        histories,
        assets,
        after,
        annexes: preview.annexes,
        pdfDocument,
      });
    } catch (error) {
      if (
        error instanceof BadRequestException ||
        (error as { getStatus?: () => number })?.getStatus?.() === 409
      ) {
        const message = (error as Error).message;
        preview.blockers.push(message);
        preview.annexes = [];
        plan.pdfDocument = undefined;
        return finish({ histories, assets, blocked: message });
      }
      throw error;
    }
  }
}
