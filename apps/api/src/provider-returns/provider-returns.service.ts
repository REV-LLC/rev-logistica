import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DocumentStatus, DocumentType, MovementType, Prisma, Role } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { lockBulkStock } from '../inventory/bulk-stock-lock';
import { CreateProviderReturnDto } from './dto/create-provider-return.dto';
import { AccessoryProviderReturnsService } from '../accessories/accessory-provider-returns.service';
import { AccessoriesService } from '../accessories/accessories.service';
import { isSerializationConflict } from '../documents/document-transaction-conflict';

const EVIDENCE_CATEGORY = 'EVIDENCIA_ENTREGA_PROVEEDOR';
const PROOF_CATEGORY = 'COMPROBANTE_RECEPCION_PROVEEDOR';

@Injectable()
export class ProviderReturnsService {
  constructor(private readonly prisma: PrismaService, private readonly accessoryReturns: AccessoryProviderReturnsService = new AccessoryProviderReturnsService(prisma, new AccessoriesService(prisma))) {}

  async listPending(user: { id: string; role: Role }) {
    const rows = await this.prisma.stockLedger.findMany({
      where: {
        movementType: { in: [MovementType.TRANSIT, MovementType.IN] },
        worksiteTransferId:null,
        refDocumentType: DocumentType.RETURN,
        reversedByDocumentId: null,
        document: { status: DocumentStatus.CONFIRMED, ...(user.role === Role.DRIVER ? { createdBy: user.id } : {}) },
      },
      orderBy: { createdAt: 'desc' },
      include: {
        sku: { select: { id: true, name: true, assetFamily: { select: { controlType: true } } } },
        asset: { select: { id: true, publicCode: true, serialOrEngine: true, description: true, internalNumber: true, sku: { select: { name: true } } } },
        ownerWarehouse: { select: { id: true, name: true, type: true } },
        warehouse: { select: { id: true, name: true, type: true } },
        document: { select: {
          id: true, consecutive: true, docDate: true, createdBy: true,
          customerWorksite: { select: { id: true, customer: { select: { name: true } }, worksite: { select: { name: true } } } },
        } },
        providerReceiptItems: {
          where: { receiptDocument: { status: DocumentStatus.CONFIRMED } },
          select: { quantity: true },
        },
      },
    });

    const equipment = rows.flatMap((row) => {
      const delivered = row.providerReceiptItems.reduce((sum, item) => sum + Number(item.quantity), 0);
      const pendingQuantity = Number(row.quantity) - delivered;
      const isTransit = row.movementType === MovementType.TRANSIT;
      const isInRevCustody =
        row.movementType === MovementType.IN &&
        row.warehouse?.type === 'OWN' &&
        row.warehouseId !== row.ownerWarehouseId;
      if (
        pendingQuantity <= 0 ||
        row.ownerWarehouse.type !== 'ALLY' ||
        !row.document ||
        (!isTransit && !isInRevCustody)
      ) return [];
      return [{
        sourceLedgerId: row.id,
        sourceDocumentId: row.document.id,
        consecutive: row.document.consecutive,
        docDate: row.document.docDate,
        customer: row.document.customerWorksite?.customer.name ?? null,
        worksite: row.document.customerWorksite?.worksite.name ?? null,
        providerWarehouse: row.ownerWarehouse,
        custodyWarehouse: row.warehouse,
        logisticsStatus: isTransit ? 'TRANSIT' : 'IN_REV_WAREHOUSE',
        type: row.assetId ? 'SERIAL' : 'BULK',
        skuId: row.skuId,
        skuName: row.sku?.name ?? row.asset?.sku.name ?? null,
        assetId: row.assetId,
        publicCode: row.asset?.publicCode ?? null,
        serialOrEngine: row.asset?.serialOrEngine ?? null,
        description: row.asset?.description ?? null,
        internalNumber: row.asset?.internalNumber ?? null,
        pendingQuantity,
      }];
    });
    return [...equipment, ...await this.accessoryReturns.listPending(user)];
  }

  async createDraft(payload: CreateProviderReturnDto, user: { id: string; role: Role }) {
    if (!payload.items.length && !payload.accessoryItems?.length) throw new BadRequestException('Selecciona al menos un equipo o accesorio.');
    return this.prisma.$transaction(async (tx) => {
      const sourceDocument = await tx.document.findUnique({
        where: { id: payload.sourceDocumentId },
        select: { id: true, type: true, status: true, createdBy: true },
      });
      if (!sourceDocument || sourceDocument.type !== DocumentType.RETURN || sourceDocument.status !== DocumentStatus.CONFIRMED) {
        throw new BadRequestException('La DV seleccionada debe estar aprobada');
      }
      if (user.role === Role.DRIVER && sourceDocument.createdBy !== user.id) {
        throw new ForbiddenException('Solo puedes entregar devoluciones creadas por ti');
      }
      const provider = await tx.warehouse.findFirst({
        where: { id: payload.providerWarehouseId, type: 'ALLY', active: true }, select: { id: true },
      });
      if (!provider) throw new BadRequestException('La bodega proveedora no es válida');

      const accessoryItems = await this.accessoryReturns.prepare(tx, sourceDocument.id, provider.id, payload.accessoryItems ?? []);

      const requested = new Map(payload.items.map((item) => [item.sourceLedgerId, item.quantity]));
      if (requested.size !== payload.items.length) throw new BadRequestException('Hay ítems repetidos');
      const ledgers = await tx.stockLedger.findMany({
        where: { id: { in: [...requested.keys()] } },
        include: { providerReceiptItems: { where: { receiptDocument: { status: DocumentStatus.CONFIRMED } }, select: { quantity: true } } },
      });
      if (ledgers.length !== requested.size) throw new BadRequestException('Uno o más movimientos no existen');
      for (const ledger of ledgers) {
        const quantity = requested.get(ledger.id)!;
        const delivered = ledger.providerReceiptItems.reduce((sum, item) => sum + Number(item.quantity), 0);
        if(ledger.worksiteTransferId)throw new BadRequestException('Este movimiento es un traslado entre obras; no es una devolución al proveedor.');
        const isTransit = ledger.movementType === MovementType.TRANSIT;
        const isInRevCustody =
          ledger.movementType === MovementType.IN &&
          Boolean(ledger.warehouseId) &&
          ledger.warehouseId !== ledger.ownerWarehouseId;
        if (ledger.reversedByDocumentId || (!isTransit && !isInRevCustody) || ledger.refDocumentId !== sourceDocument.id ||
            ledger.ownerWarehouseId !== provider.id || quantity > Number(ledger.quantity) - delivered ||
            (ledger.assetId && quantity !== 1)) {
          throw new BadRequestException('La selección no coincide con los pendientes de esta DV y proveedor');
        }
      }

      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended('provider-receipt-consecutive', 0))::text`;
      const existing = await tx.document.findMany({
        where: { type: DocumentType.PROVIDER_RECEIPT, consecutive: { startsWith: 'RP' } }, select: { consecutive: true },
      });
      const next = existing.reduce((max, row) => Math.max(max, Number(row.consecutive?.replace(/^RP/, '')) || 0), 0) + 1;
      return tx.document.create({
        data: {
          type: DocumentType.PROVIDER_RECEIPT,
          status: DocumentStatus.DRAFT,
          consecutive: `RP${String(next).padStart(6, '0')}`,
          warehouseId: provider.id,
          providerSourceDocumentId: sourceDocument.id,
          createdBy: user.id,
          notes: payload.notes?.trim() || null,
          accessoryProviderReceiptItems: { create: accessoryItems.map((item) => ({ sourceMovementId: item.sourceMovementId, quantity: item.quantity })) },
          items: { create: accessoryItems.map((item) => item.documentItem) },
          providerReceiptItems: { create: ledgers.map((ledger) => ({
            sourceDocumentId: sourceDocument.id,
            sourceLedgerId: ledger.id,
            skuId: ledger.skuId,
            assetId: ledger.assetId,
            quantity: new Prisma.Decimal(requested.get(ledger.id)!),
          })) },
        },
        select: { id: true, consecutive: true },
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async confirm(receiptId: string, user: { id: string; role: Role }) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await this.confirmOnce(receiptId, user);
      } catch (error) {
        if (!isSerializationConflict(error)) throw error;
        if (attempt === 2) throw new ConflictException('El inventario cambió durante la recepción. Actualiza e inténtalo de nuevo.');
      }
    }
    throw new ConflictException('No se pudo completar la recepción. Inténtalo de nuevo.');
  }

  private async confirmOnce(receiptId: string, user: { id: string; role: Role }) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Document" WHERE id = ${receiptId} FOR UPDATE`;
      const receipt = await tx.document.findUnique({
        where: { id: receiptId },
        include: { files: { select: { category: true } }, providerReceiptItems: { include: { sourceLedger: { include: { document: { select: { status: true, type: true } } } } } } },
      });
      if (!receipt || receipt.type !== DocumentType.PROVIDER_RECEIPT) throw new NotFoundException('Recepción no encontrada');
      if (user.role === Role.DRIVER && receipt.createdBy !== user.id) throw new ForbiddenException('Esta recepción pertenece a otro conductor');
      if (receipt.status === DocumentStatus.CONFIRMED) return { id: receipt.id, consecutive: receipt.consecutive, status: receipt.status };
      if (receipt.status !== DocumentStatus.DRAFT) throw new BadRequestException('La recepción ya fue procesada');
      if (!receipt.files.some((file) => file.category === EVIDENCE_CATEGORY) ||
          !receipt.files.some((file) => file.category === PROOF_CATEGORY)) {
        throw new BadRequestException('Debes adjuntar la evidencia de entrega y el comprobante del proveedor');
      }
      if (!receipt.warehouseId) throw new BadRequestException('La recepción no tiene bodega destino');
      // Match document approval: accessories before equipment and quantity stock.
      await this.accessoryReturns.confirm(tx, { ...receipt, warehouseId: receipt.warehouseId }, user.id);
      for (const id of [...new Set(receipt.providerReceiptItems.flatMap((item) => item.assetId ? [item.assetId] : []))].sort()) await tx.$queryRaw`SELECT id FROM "Asset" WHERE id = ${id} FOR UPDATE`;
      await lockBulkStock(tx, receipt.providerReceiptItems.flatMap((item) => item.sourceLedger.skuId ? [item.sourceLedger.skuId] : []));
      for (const id of [...new Set(receipt.providerReceiptItems.map((item) => item.sourceLedgerId))].sort()) await tx.$queryRaw`SELECT id FROM "StockLedger" WHERE id = ${id} FOR UPDATE`;

      for (const item of receipt.providerReceiptItems) {
        if (item.sourceLedger.reversedByDocumentId ||
            item.sourceLedger.document?.status !== DocumentStatus.CONFIRMED ||
            item.sourceLedger.document?.type !== DocumentType.RETURN) {
          throw new BadRequestException('La devolución de origen fue revertida o no está aprobada');
        }
        const other = await tx.providerReceiptItem.aggregate({
          where: { sourceLedgerId: item.sourceLedgerId, receiptDocumentId: { not: receipt.id }, receiptDocument: { status: DocumentStatus.CONFIRMED } },
          _sum: { quantity: true },
        });
        if (Number(other._sum.quantity ?? 0) + Number(item.quantity) > Number(item.sourceLedger.quantity)) {
          throw new BadRequestException('Uno de los ítems ya fue recibido en otra recepción');
        }
        if (item.sourceLedger.ownerWarehouseId !== receipt.warehouseId) {
          throw new BadRequestException('La bodega receptora no coincide con el propietario');
        }
      }

      const custodyItems = receipt.providerReceiptItems.filter(
        (item) =>
          item.sourceLedger.movementType === MovementType.IN &&
          item.sourceLedger.warehouseId &&
          item.sourceLedger.warehouseId !== item.sourceLedger.ownerWarehouseId,
      );
      // One confirmation is one physical event, even though its OUT and IN
      // legs are persisted by separate calls. Keep each row's audit timestamp.
      const effectiveAt = new Date();
      await Promise.all(
        custodyItems.map((item) =>
          tx.stockLedger.create({
            data: {
              movementType: MovementType.OUT,
              warehouseId: item.sourceLedger.warehouseId!,
              customerWorksiteId: null,
              refDocumentId: receipt.id,
              refDocumentType: DocumentType.PROVIDER_RECEIPT,
              skuId: item.skuId,
              assetId: item.assetId,
              ownerWarehouseId: receipt.warehouseId!,
              quantity: item.quantity.negated(),
              effectiveAt,
              createdBy: user.id,
            },
          }),
        ),
      );
      await Promise.all(receipt.providerReceiptItems.map((item) => tx.stockLedger.create({ data: {
        movementType: MovementType.IN,
        warehouseId: receipt.warehouseId!, customerWorksiteId: null,
        refDocumentId: receipt.id, refDocumentType: DocumentType.PROVIDER_RECEIPT,
        skuId: item.skuId, assetId: item.assetId,
        ownerWarehouseId: receipt.warehouseId!, quantity: item.quantity, createdBy: user.id,
        effectiveAt,
      }})));
      const assetIds = receipt.providerReceiptItems.flatMap((item) => item.assetId ? [item.assetId] : []);
      if (assetIds.length) await tx.asset.updateMany({ where: { id: { in: assetIds } }, data: { warehouseCurrentId: receipt.warehouseId } });
      await tx.document.update({ where: { id: receipt.id }, data: { status: DocumentStatus.CONFIRMED, docDate: effectiveAt } });
      return { id: receipt.id, consecutive: receipt.consecutive, status: DocumentStatus.CONFIRMED };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }
}
