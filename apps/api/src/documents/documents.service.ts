import { queueExpiredGuideMovement } from '../pending/guide-movement-outbox';
import { inventoryBusinessDay } from '../inventory/business-date-ledger-order';
import { assertReturnHistory } from '../annexes/return-history-validation';
import { documentCommercialSnapshots } from '../commercial-profiles/commercial-history';
import { validateDeliveryFuel } from './document-delivery-fuel';
import { allocateBulkReturnItems } from './bulk-return-allocation';
import { validateDocumentConfiguration } from '../accessories/document-configuration';
import { compositionFields, CompositionFields, isDocumentCompositionV2 } from './document-composition';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  AssetKind,
  DocumentItemBillingStatus,
  DocumentStatus,
  DocumentType,
  InventorySourceMode,
  NotificationChannel,
  Prisma,
  Role,
} from '@prisma/client';
import { DocumentCustomerEmailsService } from '../document-emails/document-customer-emails.service';
import { DocumentCustomerMessagesService } from '../document-messages/document-customer-messages.service';
import { PrismaService } from '../prisma/prisma.service';
import { InventoryService } from '../inventory/inventory.service';
import { prepareAccessoryDocumentItems } from '../accessories/accessory-document-items';
import { AccessoryDocumentsService } from '../accessories/accessory-documents.service';
import { AccessoriesService } from '../accessories/accessories.service';
import { normalizeRequiredColombianPhone } from '../messaging/colombian-phone';
import { DocumentPdfSnapshotService } from './document-pdf-snapshot.service';
import { AutosaveDocumentRequestDto } from './dto/autosave-document-request.dto';
import { SubmitAutosavedDocumentRequestDto } from './dto/submit-autosaved-document-request.dto';
import { assertTabletWarehouse, resolveTabletDocumentAccess } from '../auth/tablet-access';
import { resolveDocumentInventorySourceMode, resolveDocumentItemSourceWarehouseId } from './document-inventory-source';
import { CreateDirectDocumentDto } from './dto/create-direct-document.dto';
import { lockBulkStock } from '../inventory/bulk-stock-lock';
import { isSerializationConflict } from './document-transaction-conflict';
import { parseDocumentResponsibleIds } from './document-responsibles';

const REMISSION_ITEMS_PER_DOCUMENT = 20;

export function assertCanViewDocument(
  document: { createdBy: string },
  requester?: { role: Role; userId: string },
) {
  if (
    (requester?.role === Role.DRIVER || requester?.role === Role.WAREHOUSE_TABLET) &&
    document.createdBy !== requester.userId
  ) {
    throw new ForbiddenException('Solo puedes consultar documentos creados desde tu perfil.');
  }
}

@Injectable()
export class DocumentsService {
  private readonly logger = new Logger(DocumentsService.name);
  private readonly businessDateFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });

  constructor(
    private readonly prisma: PrismaService,
    private readonly inventoryService: InventoryService,
    private readonly documentEmails: DocumentCustomerEmailsService,
    private readonly documentMessages: DocumentCustomerMessagesService,
    private readonly documentPdfSnapshots: DocumentPdfSnapshotService,
    private readonly accessoryDocuments: AccessoryDocumentsService = new AccessoryDocumentsService(new AccessoriesService(prisma)),
  ) {}

  private getConsecutivePrefix(type: DocumentType) {
    if (type === DocumentType.REMISSION) return 'RM';
    if (type === DocumentType.RETURN) return 'DV';
    return null;
  }

  private normalizeRequestedConsecutive(
    type: DocumentType,
    requested?: string,
  ) {
    const prefix = this.getConsecutivePrefix(type);
    const raw = requested?.trim() ?? '';
    if (!raw) return null;
    if (!prefix) return raw;
    if (/^(RM|DV)-APP-/i.test(raw)) {
      throw new BadRequestException(
        'Los consecutivos APP se asignan automáticamente. Para un documento físico ingresa el número impreso.',
      );
    }
    const cleaned = raw.replace(/^(RM|DV)[\s\-_]*/i, '').trim();
    if (!cleaned) return null;
    if (!/^\d+$/.test(cleaned)) {
      throw new BadRequestException('El consecutivo debe ser numérico');
    }
    return `${prefix}${cleaned.padStart(6, '0')}`;
  }

  private parseConsecutiveSuffix(value: string, prefix: string) {
    const match = value
      .trim()
      .toUpperCase()
      .match(new RegExp(`^(?:RJ-)?${prefix}(\\d+)(?:-\\d+)?$`));
    if (!match) return null;
    return Number(match[1]);
  }

  private async generateNextConsecutive(
    type: DocumentType,
    tx: Prisma.TransactionClient,
  ) {
    const documentPrefix = this.getConsecutivePrefix(type);
    if (!documentPrefix) return null;
    const prefix = `${documentPrefix}-APP-`;

    await this.lockAutomaticConsecutive(type, tx);

    const rows = await tx.document.findMany({
      where: {
        type,
        OR: [
          { consecutive: { startsWith: prefix } },
          { consecutive: { startsWith: `RJ-${prefix}` } },
        ],
      },
      select: { consecutive: true },
    });

    let max = 0;
    rows.forEach((row) => {
      const value = row.consecutive ?? '';
      const suffix = this.parseConsecutiveSuffix(value, prefix);
      if (suffix && suffix > max) max = suffix;
    });

    const next = max + 1;
    return `${prefix}${String(next).padStart(6, '0')}`;
  }

  private async lockAutomaticConsecutive(
    type: DocumentType,
    tx: Prisma.TransactionClient,
  ) {
    // Keep this lock until the document is saved and the transaction ends.
    // Separate locks let remissions and returns allocate independently.
    const lockType = type === DocumentType.REMISSION ? 1 : 2;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(76001, ${lockType}::integer)`;
  }

  private async resolveConsecutive(
    type: DocumentType,
    tx: Prisma.TransactionClient,
    requested?: string,
  ) {
    const normalized = this.normalizeRequestedConsecutive(type, requested);
    if (normalized) return normalized;
    return this.generateNextConsecutive(type, tx);
  }

  private async resolveUpdatedConsecutive(
    type: DocumentType,
    tx: Prisma.TransactionClient,
    existing: { type: DocumentType; consecutive: string | null },
    requested?: string,
  ) {
    const keepsExistingNumber =
      requested === undefined ||
      requested.trim().toUpperCase() === existing.consecutive?.toUpperCase();
    if (keepsExistingNumber) {
      if (type === existing.type) return existing.consecutive;
      if (/^(RM|DV)-APP-/i.test(existing.consecutive ?? '')) {
        return this.generateNextConsecutive(type, tx);
      }
      return this.resolveConsecutive(type, tx, existing.consecutive ?? undefined);
    }
    return this.resolveConsecutive(type, tx, requested);
  }

  private isConsecutiveConflict(error: unknown) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
    if (error.code !== 'P2002') return false;
    const targets = Array.isArray(error.meta?.target)
      ? error.meta.target.map((value) => String(value))
      : [String(error.meta?.target ?? '')];
    return targets.some((target) => target.includes('consecutive'));
  }

  private assertNoTabletAuthorizationConflict(error: unknown) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002' &&
        String(error.meta?.target).includes('tabletAuthorizationId')) {
      throw new ForbiddenException('Este PIN ya autorizó otro documento. Ingresa tu PIN nuevamente para empezar uno nuevo.');
    }
  }

  private async buildRejectedConsecutive(
    tx: Prisma.TransactionClient,
    currentConsecutive?: string | null,
  ) {
    const normalized = currentConsecutive?.trim();
    if (!normalized) return null;

    const base = `RJ-${normalized.toUpperCase()}`;
    const rows = await tx.document.findMany({
      where: {
        consecutive: {
          startsWith: base,
        },
      },
      select: { consecutive: true },
    });

    const used = new Set(
      rows
        .map((row) => row.consecutive?.trim().toUpperCase())
        .filter((value): value is string => Boolean(value)),
    );

    if (!used.has(base)) return base;

    let attempt = 2;
    while (used.has(`${base}-${attempt}`)) {
      attempt += 1;
    }
    return `${base}-${attempt}`;
  }

  private chunkItems<T>(items: T[], size: number) {
    const chunks: T[][] = [];
    for (let index = 0; index < items.length; index += size) {
      chunks.push(items.slice(index, index + size));
    }
    return chunks;
  }

  private buildDocumentItemCreateManyData(
    documentId: string,
    items: Array<{
      sourceWarehouseId?: string | null;
      skuId: string | null;
      assetId: string | null;
      componentParentAssetId?: string | null;
      quantity: Prisma.Decimal | null;
      requestedTag: string | null;
      condition: string | null;
      conditionNote: string | null;
      damageCostEstimate?: Prisma.Decimal | null;
      billingCutoffDate?: Date | null;
      returnedAt?: Date | null;
      billingStatus?: DocumentItemBillingStatus;
      billingNote?: string | null;
      billingUpdatedAt?: Date | null;
      billingUpdatedBy?: string | null;
    }>,
  ) {
    return items.map((item) => ({
      documentId,
      sourceWarehouseId: item.sourceWarehouseId ?? null,
      skuId: item.skuId ?? null,
      assetId: item.assetId ?? null,
      componentParentAssetId: item.componentParentAssetId ?? null,
      quantity: item.quantity ?? (item.skuId ? 1 : null),
      requestedTag: item.requestedTag?.trim() || null,
      condition: item.condition?.trim() || null,
      conditionNote: item.conditionNote?.trim() || null,
      damageCostEstimate: item.damageCostEstimate ?? null,
      billingCutoffDate: item.billingCutoffDate ?? null,
      returnedAt: item.returnedAt ?? null,
      billingStatus: item.billingStatus ?? DocumentItemBillingStatus.OPEN,
      billingNote: item.billingNote?.trim() || null,
      billingUpdatedAt: item.billingUpdatedAt ?? null,
      billingUpdatedBy: item.billingUpdatedBy ?? null,
    }));
  }

  private async splitRemissionDraftDocument(document: {
    id: string;
    type: DocumentType;
    status: DocumentStatus;
    consecutive: string | null;
    warehouseId: string | null;
    inventorySourceMode?: InventorySourceMode | null;
    customerWorksiteId: string | null;
    createdBy: string;
    docDate: Date;
    notes: string | null;
    officeModifiedAt?: Date | null;
    officeModifiedBy?: string | null;
    items: Array<{
      id: string;
      skuId: string | null;
      assetId: string | null;
      componentParentAssetId: string | null;
      quantity: Prisma.Decimal | null;
      requestedTag: string | null;
      condition: string | null;
      conditionNote: string | null;
      damageCostEstimate: Prisma.Decimal | null;
      billingCutoffDate: Date | null;
      returnedAt: Date | null;
      billingStatus: DocumentItemBillingStatus;
      billingNote: string | null;
      billingUpdatedAt: Date | null;
      billingUpdatedBy: string | null;
    }>;
    files: Array<{
      fileType: string;
      storageKey: string;
      mimeType: string | null;
      objectKey?: string | null;
      originalName?: string | null;
      displayName?: string | null;
      sizeBytes?: number | null;
      expiresAt?: Date | null;
      providerWarehouseId?: string | null;
    }>;
  }) {
    const chunks = this.chunkItems(
      document.items,
      REMISSION_ITEMS_PER_DOCUMENT,
    );
    if (chunks.length <= 1) return [document.id];

    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const createdDocumentIds: string[] = [document.id];

          // Acquire the same allocation lock before touching document items.
          await this.lockAutomaticConsecutive(document.type, tx);

          await tx.documentItem.deleteMany({
            where: { documentId: document.id },
          });
          await tx.documentItem.createMany({
            data: this.buildDocumentItemCreateManyData(document.id, chunks[0]),
          });

          for (const chunk of chunks.slice(1)) {
            const consecutive = await this.resolveConsecutive(
              document.type,
              tx,
            );
            const created = await tx.document.create({
              data: {
                type: document.type,
                status: DocumentStatus.DRAFT,
                consecutive,
                warehouseId: document.warehouseId,
                inventorySourceMode: document.inventorySourceMode ?? null,
                customerWorksiteId: document.customerWorksiteId,
                createdBy: document.createdBy,
                docDate: document.docDate,
                notes: document.notes,
                officeModifiedAt: document.officeModifiedAt ?? null,
                officeModifiedBy: document.officeModifiedBy ?? null,
              },
              select: { id: true },
            });

            await tx.documentItem.createMany({
              data: this.buildDocumentItemCreateManyData(created.id, chunk),
            });

            if (document.files.length) {
              await tx.fileObject.createMany({
                data: document.files.map((file) => ({
                  documentId: created.id,
                  entityType: 'DOCUMENT',
                  entityId: created.id,
                  fileType: file.fileType,
                  category: file.fileType,
                  displayName: file.displayName ?? null,
                  originalName: file.originalName ?? null,
                  storageKey: file.storageKey,
                  objectKey: file.objectKey ?? null,
                  mimeType: file.mimeType ?? null,
                  sizeBytes: file.sizeBytes ?? null,
                  expiresAt: file.expiresAt ?? null,
                  createdBy: document.createdBy,
                  providerWarehouseId: file.providerWarehouseId ?? null,
                })),
              });
            }

            createdDocumentIds.push(created.id);
          }

          return createdDocumentIds;
        });
      } catch (error) {
        if (this.isConsecutiveConflict(error)) {
          continue;
        }
        throw error;
      }
    }

    throw new BadRequestException(
      'No se pudo dividir la remisión con consecutivos únicos',
    );
  }

  private async approveLoadedRequestDocument(
    reference: { id: string },
    userId: string,
    notifyAccessories = false,
  ) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const result = await this.prisma.$transaction(async (tx) => {
          await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "Document" WHERE "id" = ${reference.id} FOR UPDATE`);
          // The caller's draft may predate another office edit or approval.
          // Resolve the actual items, origin and evidence only under this lock.
          const document = await tx.document.findUnique({
            where: { id: reference.id },
            include: {
              items: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
              files: {
                where: { fileType: { in: ['SIGNATURE_RECEIVED', 'PHOTO_EVIDENCE', 'COMPROBANTE_SALIDA_PROVEEDOR'] } },
                select: { category: true, providerWarehouseId: true },
              },
            },
          });
          if (!document) throw new NotFoundException('Document not found');
      if(await tx.worksiteTransfer?.count({where:{OR:[{outboundDocumentId:document.id},{inboundDocumentId:document.id}]}}))throw new BadRequestException('Este documento pertenece a un traslado entre obras y se gestiona desde el historial de la obra.');
          const hasAccessories = document.items.some((item) => item.accessoryId);
          if (document.status === DocumentStatus.CONFIRMED && hasAccessories) {
            return { confirmed: { id: document.id, status: document.status, consecutive: document.consecutive },
              warehouseIds: [] as string[], customerWorksiteId: document.customerWorksiteId, alreadyConfirmed: true };
          }
          if (document.status !== DocumentStatus.DRAFT) {
            throw new BadRequestException('Solo se puede aprobar un documento en estado DRAFT');
          }
          if (document.type !== DocumentType.REMISSION && document.type !== DocumentType.RETURN) {
            throw new BadRequestException('Solo se pueden aprobar remisiones o devoluciones');
          }
          await this.assertProviderRemissionEvidence(document, tx);
          document.items = await allocateBulkReturnItems(tx, document);
          await validateDocumentConfiguration(tx, document);
          if (document.type === DocumentType.REMISSION) await documentCommercialSnapshots(tx,document.id,true);
          if (hasAccessories) {
            this.assertExplicitRemissionInventorySource(document);
            await this.accessoryDocuments.apply(tx, document, userId,
              resolveDocumentInventorySourceMode(document) === InventorySourceMode.OWNER_WAREHOUSES ? 'ON_SITE' : 'WAREHOUSE');
          }
          const result = await this.executeRequestApproval({ ...document,
            items: document.items.filter((item) => !item.accessoryId) }, userId, tx, hasAccessories);
          return { ...result, alreadyConfirmed: false,
            warehouseIds: [...new Set([...result.warehouseIds, ...document.items.flatMap((item) => [item.condition, item.sourceWarehouseId].filter((id): id is string => !!id))])] };
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, maxWait: 5000, timeout: 30000 });

        await this.inventoryService.invalidateDocumentMovementCaches(result.warehouseIds, result.customerWorksiteId)
          .catch(() => this.logger.warn('Documento aprobado; la caché de inventario se actualizará al vencer su TTL'));
        if (notifyAccessories && !result.alreadyConfirmed) this.sendFinalEmailInBackground(reference.id);
        return result.confirmed;
      } catch (error) {
        if (isSerializationConflict(error)) {
          if (attempt < 2) continue;
          throw new ConflictException('El inventario cambió mientras se aprobaba el documento. Actualiza las existencias e inténtalo de nuevo');
        }
        throw error;
      }
    }
    throw new ConflictException('No se pudo completar la aprobación. Actualiza el documento e inténtalo de nuevo');
  }

  private async executeRequestApproval(
    document: {
      id: string;
      type: DocumentType;
      status: DocumentStatus;
      warehouseId: string | null;
      inventorySourceMode?: InventorySourceMode | null;
      customerWorksiteId: string | null;
      docDate: Date;
      notes: string | null;
      items: Array<{
        sourceWarehouseId?: string | null;
        skuId: string | null;
        assetId: string | null;
        componentParentAssetId: string | null;
        quantity: Prisma.Decimal | null;
        condition: string | null;
        conditionNote?: string | null;
        requestedTag?: string | null;
      }>;
    },
    userId: string,
    tx: Prisma.TransactionClient,
    hasAccessoryMovements = false,
  ) {
    this.assertExplicitRemissionInventorySource(document);
    const sourceMode = resolveDocumentInventorySourceMode(document);
    const items = document.items.length ? await this.mapDocumentItemsToMovementItems(
      document.items,
      document.type === DocumentType.REMISSION
        ? { mode: sourceMode, warehouseId: document.warehouseId }
        : undefined,
      tx,
    ) : [];

    if (!items.length) {
      if (!hasAccessoryMovements) throw new BadRequestException('El documento no tiene ítems para aprobar.');
      if (document.type === DocumentType.RETURN) {
        await tx.documentItem.updateMany({ where: { documentId: document.id, billingCutoffDate: null },
          data: { billingCutoffDate: document.docDate, billingStatus: DocumentItemBillingStatus.CUT } });
      }
      const confirmed = await tx.document.update({ where: { id: document.id },
        data: { status: DocumentStatus.CONFIRMED, voidReason: null, voidedAt: null, voidedBy: null },
        select: { id: true, status: true, consecutive: true } });
      return { confirmed, warehouseIds: document.warehouseId ? [document.warehouseId] : [], customerWorksiteId: document.customerWorksiteId };
    }

    if (document.type === DocumentType.REMISSION) {
      const assetIds = items
        .map((item) => item.assetId)
        .filter((value): value is string => Boolean(value));
      if (assetIds.length) {
        const assets = await tx.asset.findMany({
          where: { id: { in: assetIds } },
          select: {
            id: true,
            isDamaged: true,
            internalNumber: true,
            kind: true,
            sku: { select: { name: true } },
          },
        });
        const damagedAsset = assets.find((asset) => asset.isDamaged);
        if (damagedAsset) {
          throw new BadRequestException(`No se puede despachar ${damagedAsset.sku.name} #${damagedAsset.internalNumber}: está averiado. Registra la reparación antes de despacharlo.`);
        }
      }
      if (!document.customerWorksiteId) {
        throw new BadRequestException('La remisión no tiene obra destino');
      }
      if (document.items.some((item) => item.sourceWarehouseId)) {
        // One transaction for every origin: a shortage rolls back the whole document.
        const groups = new Map<string, typeof items>();
        document.items.forEach((line, index) => {
          const origin = resolveDocumentItemSourceWarehouseId(document, line);
          if (!origin) throw new BadRequestException(`Selecciona de dónde salió el ítem ${index + 1}.`);
          groups.set(origin, [...(groups.get(origin) ?? []), items[index]]);
        });
        for (const [warehouseId, group] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
          const origin = await tx.warehouse.findFirst({ where: { id: warehouseId, active: true }, select: { id: true } });
          if (!origin) throw new BadRequestException('La bodega de origen del ítem no está activa.');
          await this.inventoryService.moveOut({ warehouseId, customerWorksiteId: document.customerWorksiteId,
            items: group, documentId: document.id }, userId, tx);
        }
      } else if (sourceMode === InventorySourceMode.OWNER_WAREHOUSES) {
        await this.inventoryService.moveOnSite(
          {
            customerWorksiteId: document.customerWorksiteId,
            items,
            documentId: document.id,
          },
          userId,
          tx,
        );
      } else {
        if (!document.warehouseId) {
          throw new BadRequestException(
            'La remisión no tiene bodega de ubicación',
          );
        }
        await this.inventoryService.moveOut(
          {
            warehouseId: document.warehouseId,
            customerWorksiteId: document.customerWorksiteId,
            items,
            documentId: document.id,
          },
          userId,
          tx,
        );
      }
    } else {
      if (!document.customerWorksiteId) {
        throw new BadRequestException('La devolución requiere obra');
      }

      if (!document.warehouseId) {
        throw new BadRequestException('La devolución requiere bodega destino');
      }
      const destinationWarehouse = await tx.warehouse.findFirst({
        where: { id: document.warehouseId, active: true },
        select: { id: true, type: true },
      });
      if (!destinationWarehouse) {
        throw new BadRequestException('La bodega destino no es válida');
      }

      if (destinationWarehouse.type === 'OWN') {
        await this.inventoryService.moveIn(
          {
            warehouseId: document.warehouseId,
            customerWorksiteId: document.customerWorksiteId,
            items,
            documentId: document.id,
          },
          userId,
          tx,
        );
      } else {
        const mismatchedItem = items.find(
          (item) => item.ownerWarehouseId !== destinationWarehouse.id,
        );
        if (mismatchedItem) {
          throw new BadRequestException(
            'Una devolución directa a proveedor solo puede incluir equipos de esa bodega dueña',
          );
        }
        await this.inventoryService.moveReturnTransit(
          {
            customerWorksiteId: document.customerWorksiteId,
            items,
            documentId: document.id,
          },
          userId,
          tx,
        );
      }
      // A return's damage report changes the equipment condition atomically
      // with its receipt. An unchecked return never implies a repair.
      for (const item of document.items) {
        const note = item.conditionNote?.trim();
        if (!item.assetId || !note) continue;
        await tx.asset.update({
          where: { id: item.assetId },
          data: { isDamaged: true, damageNote: note },
        });
        await tx.assetConditionEvent.create({
          data: { assetId: item.assetId, isDamaged: true, note, changedByUserId: userId },
        });
      }
      await tx.documentItem.updateMany({
        where: {
          documentId: document.id,
          billingCutoffDate: null,
        },
        data: {
          billingCutoffDate: document.docDate,
          billingStatus: DocumentItemBillingStatus.CUT,
        },
      });
    }

    const confirmed = await tx.document.update({
      where: { id: document.id },
      data: {
        status: DocumentStatus.CONFIRMED,
        voidReason: null,
        voidedAt: null,
        voidedBy: null,
      },
      select: { id: true, status: true, consecutive: true },
    });
    if (document.type === DocumentType.RETURN && document.customerWorksiteId) await assertReturnHistory(tx, document.customerWorksiteId, document.id);
    await queueExpiredGuideMovement(tx, document.id,userId);
    return {
      confirmed,
      warehouseIds: [...new Set([...items.map((item) => item.ownerWarehouseId), ...document.items.flatMap(item => item.sourceWarehouseId ? [item.sourceWarehouseId] : []), ...(document.warehouseId ? [document.warehouseId] : [])])],
      customerWorksiteId: document.customerWorksiteId,
    };
  }

  private parseSignatureMimeType(signatureDataUrl: string) {
    const match = signatureDataUrl.match(/^data:([^;]+);base64,/i);
    return match?.[1] ?? 'image/png';
  }

  private parseBillingDate(
    value: string | null | undefined,
    fieldName: string,
  ): Date | null | undefined {
    if (value === undefined) return undefined;
    if (value === null) return null;
    const raw = value.trim();
    if (!raw) return null;
    const isoDayMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const localDayMatch = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    const normalizedDay = isoDayMatch
      ? `${isoDayMatch[1]}-${isoDayMatch[2]}-${isoDayMatch[3]}`
      : localDayMatch
        ? `${localDayMatch[3]}-${localDayMatch[2]}-${localDayMatch[1]}`
        : null;
    const parsed = normalizedDay
      ? new Date(`${normalizedDay}T12:00:00.000Z`)
      : new Date(raw);
    if (Number.isNaN(parsed.getTime()) || (normalizedDay && parsed.toISOString().slice(0, 10) !== normalizedDay)) {
      throw new BadRequestException(`${fieldName} inválida`);
    }
    return parsed;
  }

  private getBusinessDateKey(value: Date) {
    return this.businessDateFormatter.format(value);
  }

  private getBillingStatus(cutoff: Date | null, returnedAt: Date | null) {
    if (returnedAt) return DocumentItemBillingStatus.CLOSED;
    if (cutoff) return DocumentItemBillingStatus.CUT;
    return DocumentItemBillingStatus.OPEN;
  }

  private parseDocumentDateFromNotes(notes?: string | null) {
    if (!notes) return undefined;
    const parts = notes.split('|').map((value) => value.trim());
    const entry = parts.find((part) =>
      part.toLowerCase().startsWith('fecha documento:'),
    );
    if (!entry) return undefined;
    const [, ...rest] = entry.split(':');
    const rawDate = rest.join(':').trim();
    return this.parseBillingDate(rawDate, 'Fecha documento') ?? undefined;
  }

  private async saveReceivedSignature(
    tx: Prisma.TransactionClient,
    documentId: string,
    createdBy: string,
    signatureDataUrl?: string,
  ) {
    if (signatureDataUrl === undefined) return;
    const normalized = signatureDataUrl.trim();
    await tx.fileObject.deleteMany({
      where: {
        documentId,
        fileType: 'SIGNATURE_RECEIVED',
      },
    });
    if (!normalized) return;
    await tx.fileObject.create({
      data: {
        documentId,
        entityType: 'DOCUMENT',
        entityId: documentId,
        fileType: 'SIGNATURE_RECEIVED',
        category: 'SIGNATURE_RECEIVED',
        storageKey: normalized,
        mimeType: this.parseSignatureMimeType(normalized),
        createdBy,
      },
      select: { id: true },
    });
  }

  async createDocument(payload: {
    type: string;
    status?: string;
    number?: string;
    warehouseId?: string;
    inventorySourceMode?: InventorySourceMode;
    customerWorksiteId?: string;
    notes?: string;
    recipientPhone?: string;
    recipientPhones?: string[];
    createdBy: string;
  }) {
    const type = payload.type as DocumentType;
    const status =
      (payload.status as DocumentStatus | undefined) ?? DocumentStatus.DRAFT;
    this.assertExplicitRemissionInventorySource({ ...payload, type });
    const documentDate =
      this.parseDocumentDateFromNotes(payload.notes) ?? new Date();
    const recipientPhones = this.normalizeDocumentRecipientPhones(
      payload.recipientPhones,
      payload.recipientPhone,
    );

    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const document = await this.prisma.$transaction(async (tx) => {
          const consecutive = await this.resolveConsecutive(
            type,
            tx,
            payload.number,
          );
          return tx.document.create({
            data: {
              type,
              status,
              consecutive,
              warehouseId: payload.warehouseId ?? null,
              inventorySourceMode: payload.inventorySourceMode ?? null,
              customerWorksiteId: payload.customerWorksiteId ?? null,
              docDate: documentDate,
              notes: payload.notes ?? null,
              recipientPhone: recipientPhones[0],
              recipientPhones,
              createdBy: payload.createdBy,
            },
          });
        });
        await this.safeSendDraftMessages(document.id);
        return document;
      } catch (error) {
        if (this.isConsecutiveConflict(error) && !payload.number) {
          continue;
        }
        if (this.isConsecutiveConflict(error)) {
          throw new BadRequestException('El consecutivo ya existe');
        }
        throw error;
      }
    }

    throw new BadRequestException('No se pudo generar consecutivo automático');
  }

  /** Legacy immediate entry: document and every stock effect commit together. */
  async createDirectDocument(payload: CreateDirectDocumentDto, userId: string) {
    if (payload.type !== DocumentType.REMISSION && payload.type !== DocumentType.RETURN) {
      throw new BadRequestException('Solo se permiten remisiones y devoluciones directas');
    }
    if (payload.status !== undefined && payload.status !== DocumentStatus.CONFIRMED) {
      throw new BadRequestException('El registro directo solo permite documentos confirmados');
    }
    if (payload.type === DocumentType.REMISSION
      && payload.inventorySourceMode !== InventorySourceMode.WAREHOUSE
      && payload.inventorySourceMode !== InventorySourceMode.OWNER_WAREHOUSES) {
      throw new BadRequestException('Selecciona desde dónde sale físicamente el equipo');
    }
    this.assertExplicitRemissionInventorySource(payload);
    if (!payload.customerWorksiteId || !payload.items?.length) {
      throw new BadRequestException('La obra y al menos un ítem son obligatorios');
    }
    const serializedIds = new Set<string>();
    const documentDate = this.parseDocumentDateFromNotes(payload.notes) ?? new Date();
    const cutoffNote = payload.notes?.split('|').map(p => p.trim()).find(p => /^fecha corte:/i.test(p))?.split(':').slice(1).join(':').trim();
    const directCutoff = payload.type === DocumentType.RETURN
      ? this.parseBillingDate(payload.billingCutoffDate ?? cutoffNote, 'billingCutoffDate') : undefined;
    if (directCutoff && inventoryBusinessDay(directCutoff) > inventoryBusinessDay(documentDate))
      throw new BadRequestException('El corte comercial no puede ser posterior a la devolución física.');

    for (const item of payload.items) {
      if (payload.type === DocumentType.REMISSION && item.sourceWarehouseId && item.sourceWarehouseId !==
        (payload.inventorySourceMode === InventorySourceMode.OWNER_WAREHOUSES ? item.ownerWarehouseId : payload.warehouseId)) {
        throw new BadRequestException('El origen del ítem no coincide con la salida física seleccionada para el registro directo.');
      }
      if ([item.skuId, item.assetId, item.accessoryId].filter(Boolean).length !== 1 || !item.ownerWarehouseId
        || ((item.skuId || item.accessoryId) && (!Number.isFinite(item.quantity) || Number(item.quantity) <= 0))
        || (item.assetId && item.quantity !== undefined && item.quantity !== 1)) {
        throw new BadRequestException('Cada ítem debe identificar su dueño y un artículo con cantidad positiva o un solo equipo');
      }
      if (item.accessoryId && (!isDocumentCompositionV2(documentDate) || !item.accessorySourceBalanceId))
        throw new BadRequestException('Los accesorios en registro directo requieren origen y fecha desde el 1 de octubre de 2026.');
      if (item.assetId) {
        if (serializedIds.has(item.assetId)) throw new BadRequestException('Un equipo no puede repetirse en el documento');
        serializedIds.add(item.assetId);
      }
    }
    const ownerWarehouseIds = [...new Set(payload.items.map((item) => item.ownerWarehouseId))];
    const recipientPhones = this.normalizeDocumentRecipientPhones(payload.recipientPhones, payload.recipientPhone);
    const warehouseIdsToInvalidate = [...ownerWarehouseIds, ...(payload.warehouseId ? [payload.warehouseId] : [])];

    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const document = await this.prisma.$transaction(async (tx) => {
          const owners = await tx.warehouse.findMany({
            where: { id: { in: ownerWarehouseIds }, active: true },
            select: { id: true, type: true },
          });
          if (owners.length !== ownerWarehouseIds.length) {
            throw new BadRequestException('Uno de los propietarios no tiene una bodega activa válida');
          }
          const providerIds = new Set(owners.filter((owner) => owner.type === 'ALLY').map((owner) => owner.id));
          const inventoryItems = payload.items.filter(item => !item.accessoryId);
          const providerReturnItems = inventoryItems.filter((item) => providerIds.has(item.ownerWarehouseId));
          const ownReturnItems = inventoryItems.filter((item) => !providerIds.has(item.ownerWarehouseId));
          const warehouseRequired = payload.type === DocumentType.REMISSION
            ? payload.inventorySourceMode === InventorySourceMode.WAREHOUSE
            : payload.items.some(item => !providerIds.has(item.ownerWarehouseId));
          if (warehouseRequired) {
            const warehouse = payload.warehouseId ? await tx.warehouse.findFirst({
              where: { id: payload.warehouseId, active: true }, select: { id: true, type: true },
            }) : null;
            if (!warehouse || (payload.type === DocumentType.RETURN && warehouse.type !== 'OWN')) {
              throw new BadRequestException(payload.type === DocumentType.RETURN
                ? 'Selecciona la bodega propia que recibirá los equipos propios'
                : 'Selecciona una bodega de salida activa válida');
            }
          }

          // Accessories always lock before equipment, including mixed direct documents.
          for (const id of [...new Set(payload.items.flatMap(item => item.accessoryId ? [item.accessoryId] : []))].sort())
            await tx.$queryRaw`SELECT id FROM "Accessory" WHERE id = ${id} FOR UPDATE`;
          // Lock every item in the usual SKU -> serialized-asset order before
          // splitting a mixed return. Each existing writer reuses these locks.
          await lockBulkStock(tx, payload.items.flatMap((item) => item.skuId ? [item.skuId] : []));
          const assetIds = [...serializedIds].sort();
          if (assetIds.length) {
            await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "Asset" WHERE "id" IN (${Prisma.join(assetIds)}) ORDER BY "id" FOR UPDATE`);
          }
          const consecutive = await this.resolveConsecutive(payload.type, tx, payload.number);
          const created = await tx.document.create({
            data: {
              type: payload.type, status: DocumentStatus.CONFIRMED, consecutive,
              warehouseId: payload.warehouseId ?? null,
              inventorySourceMode: payload.inventorySourceMode ?? null,
              customerWorksiteId: payload.customerWorksiteId, docDate: documentDate,
              notes: payload.notes ?? null, recipientPhone: recipientPhones[0], recipientPhones,
              createdBy: userId,
            },
            select: { id: true, consecutive: true, status: true, docDate: true },
          });
          if (isDocumentCompositionV2(documentDate)) {
            const items = await prepareAccessoryDocumentItems(tx, payload.items.map(item => ({
              documentId: created.id, ...compositionFields(item), assetId: item.assetId ?? null,
              skuId: item.skuId ?? null, accessoryId: item.accessoryId ?? null,
              accessorySourceBalanceId: item.accessorySourceBalanceId ?? null,
              componentParentAssetId: item.componentParentAssetId ?? null,
              sourceWarehouseId: item.sourceWarehouseId ?? (payload.type === DocumentType.REMISSION
                ? payload.inventorySourceMode === InventorySourceMode.OWNER_WAREHOUSES ? item.ownerWarehouseId : payload.warehouseId : null),
              condition: item.ownerWarehouseId, quantity: item.quantity ?? (item.assetId ? null : 1),
            })), documentDate);
            await tx.documentItem.createMany({ data: items });
            const composed = await tx.document.findUniqueOrThrow({ where: { id: created.id }, include: { items: true } });
            composed.items = await allocateBulkReturnItems(tx, composed);
            await validateDocumentConfiguration(tx, composed);
            if (payload.type === DocumentType.REMISSION) await documentCommercialSnapshots(tx, created.id, true);
            if (payload.type === DocumentType.RETURN) {
              // Mirror serialized/bulk returns: ally-owned items enter provider transit;
              // own items enter the selected warehouse, even in one mixed direct return.
              const destinations = new Set(composed.items.filter(item => item.accessoryId)
                .map(item => providerIds.has(item.condition!) ? item.condition! : payload.warehouseId!));
              for (const destination of destinations) {
                await this.accessoryDocuments.apply(tx, { ...composed, warehouseId: destination,
                  items: composed.items.filter(item => !item.accessoryId ||
                    (providerIds.has(item.condition!) ? item.condition : payload.warehouseId) === destination),
                }, userId);
              }
            } else if (composed.items.some(item => item.accessoryId)) {
              await this.accessoryDocuments.apply(tx, composed, userId,
                payload.inventorySourceMode === InventorySourceMode.OWNER_WAREHOUSES ? 'ON_SITE' : 'WAREHOUSE');
            }
          }
          if (directCutoff) {
            if (!isDocumentCompositionV2(documentDate)) await tx.documentItem.createMany({data: payload.items.map(item => ({
              documentId: created.id, skuId: item.skuId ?? null, assetId: item.assetId ?? null,
              quantity: item.assetId ? null : item.quantity, condition: item.ownerWarehouseId,
              billingCutoffDate: directCutoff, returnedAt: documentDate, billingStatus: DocumentItemBillingStatus.CLOSED,
              billingUpdatedAt: new Date(), billingUpdatedBy: userId,
            }))});
            else await tx.documentItem.updateMany({where:{documentId:created.id},data:{billingCutoffDate:directCutoff,billingUpdatedAt:new Date(),billingUpdatedBy:userId}});
          }
          // Pre-cutover direct documents retain their original StockLedger-only representation.
          const common = { documentId: created.id, customerWorksiteId: payload.customerWorksiteId };
          if (payload.type === DocumentType.REMISSION) {
            if (payload.inventorySourceMode === InventorySourceMode.WAREHOUSE) {
              if (inventoryItems.length) await this.inventoryService.moveOut({ ...common, warehouseId: payload.warehouseId!, items: inventoryItems }, userId, tx);
            } else {
              if (inventoryItems.length) await this.inventoryService.moveOnSite({ ...common, items: inventoryItems }, userId, tx);
            }
          } else {
            if (providerReturnItems.length) {
              await this.inventoryService.moveReturnTransit({ ...common, items: providerReturnItems }, userId, tx);
            }
            if (ownReturnItems.length) {
              await this.inventoryService.moveIn({ ...common, warehouseId: payload.warehouseId!, items: ownReturnItems }, userId, tx);
            }
          }
          await queueExpiredGuideMovement(tx, created.id,userId);
          return created;
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, maxWait: 5000, timeout: 30000 });

        // No cache flush or external message may escape a rolled-back operation.
        // Cache failure after commit must not tell the client that creation failed.
        await this.inventoryService.invalidateDocumentMovementCaches(warehouseIdsToInvalidate, payload.customerWorksiteId)
          .catch(() => this.logger.warn('Documento directo confirmado; la caché de inventario se actualizará al vencer su TTL'));
        return document;
      } catch (error) {
        if (isSerializationConflict(error)) {
          if (attempt < 2) continue;
          throw new ConflictException('El inventario cambió mientras se registraba el documento. Actualiza las existencias e inténtalo de nuevo');
        }
        if (this.isConsecutiveConflict(error) && !payload.number) continue;
        if (this.isConsecutiveConflict(error)) throw new BadRequestException('El consecutivo ya existe');
        throw error;
      }
    }
    throw new BadRequestException('No se pudo generar consecutivo automático');
  }

  async createRequestDocument(payload: {
    requesterRole?: Role;
    tabletEmployeeToken?: string;
    type: string;
    number?: string;
    warehouseId?: string;
    inventorySourceMode?: InventorySourceMode;
    customerWorksiteId?: string;
    notes?: string;
    recipientPhone?: string;
    recipientPhones?: string[];
    sendWhatsapp?: boolean;
    receivedSignature?: string;
    createdBy: string;
    items: Array<CompositionFields & {
      skuId?: string;
      assetId?: string;
      accessoryId?: string;
      accessorySourceBalanceId?: string;
      componentParentAssetId?: string;
      ownerWarehouseId?: string;
      sourceWarehouseId?: string;
      quantity?: number;
      requestedTag?: string;
      conditionNote?: string;
    }>;
  }) {
    const type = payload.type as DocumentType;
    const tabletContext = payload.requesterRole === Role.WAREHOUSE_TABLET
      ? await resolveTabletDocumentAccess(this.prisma, payload.createdBy, payload.tabletEmployeeToken) : null;
    if (tabletContext) {
      assertTabletWarehouse(tabletContext.warehouseId, payload.warehouseId);
      payload.items?.forEach(item => { if (item.sourceWarehouseId) assertTabletWarehouse(tabletContext.warehouseId, item.sourceWarehouseId); });
    }
    this.assertExplicitRemissionInventorySource({ ...payload, type });
    const recipientPhones =
      payload.sendWhatsapp === false
        ? []
        : this.normalizeDocumentRecipientPhones(
            payload.recipientPhones,
            payload.recipientPhone,
          );

    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const document = await this.prisma.$transaction(async (tx) => {
          const consecutive = await this.resolveConsecutive(
            type,
            tx,
            payload.number,
          );
          const documentDate =
            this.parseDocumentDateFromNotes(payload.notes) ?? new Date();
          const defaultBillingCutoffDate =
            type === DocumentType.RETURN ? documentDate : null;
          const document = await tx.document.create({
            data: {
              type,
              status: DocumentStatus.DRAFT,
              consecutive,
              warehouseId: payload.warehouseId ?? null,
              inventorySourceMode: payload.inventorySourceMode ?? null,
              customerWorksiteId: payload.customerWorksiteId ?? null,
              docDate: documentDate,
              notes: payload.notes ?? null,
              recipientPhone: recipientPhones[0],
              recipientPhones,
              createdBy: payload.createdBy,
              ...tabletContext,
            },
          });

          if (payload.items.length) {
            await tx.documentItem.createMany({
              data: await prepareAccessoryDocumentItems(tx, payload.items.map((item) => ({
                documentId: document.id,
                ...compositionFields(item),
                skuId: item.skuId ?? null,
                assetId: item.assetId ?? null,
                accessoryId: item.accessoryId ?? null,
                accessorySourceBalanceId: item.accessorySourceBalanceId ?? null,
                sourceWarehouseId: payload.type === DocumentType.REMISSION ? item.sourceWarehouseId ?? null : null,
                componentParentAssetId: item.componentParentAssetId ?? null,
                quantity: item.quantity ?? (item.skuId ? 1 : null),
                requestedTag: item.requestedTag?.trim() || null,
                condition: item.ownerWarehouseId ?? null,
                conditionNote: item.conditionNote?.trim() || null,
                billingCutoffDate: defaultBillingCutoffDate,
                billingStatus: this.getBillingStatus(
                  defaultBillingCutoffDate,
                  null,
                ),
              })), documentDate),
            });
          }

          await this.saveReceivedSignature(
            tx,
            document.id,
            payload.createdBy,
            payload.receivedSignature,
          );

          return document;
        });
        await this.documentPdfSnapshots.refresh(document.id);
        return document;
      } catch (error) {
        this.assertNoTabletAuthorizationConflict(error);
        if (this.isConsecutiveConflict(error) && !payload.number) {
          continue;
        }
        if (this.isConsecutiveConflict(error)) {
          throw new BadRequestException('El consecutivo ya existe');
        }
        throw error;
      }
    }

    throw new BadRequestException('No se pudo generar consecutivo automático');
  }

  async createAutosavedRequestDocument(
    payload: AutosaveDocumentRequestDto & { createdBy: string; requesterRole?: Role },
  ) {
    const tabletContext = payload.requesterRole === Role.WAREHOUSE_TABLET
      ? await resolveTabletDocumentAccess(this.prisma, payload.createdBy, payload.tabletEmployeeToken) : null;
    if (tabletContext) {
      assertTabletWarehouse(tabletContext.warehouseId, payload.warehouseId);
      payload.items?.forEach(item => { if (item.sourceWarehouseId) assertTabletWarehouse(tabletContext.warehouseId, item.sourceWarehouseId); });
    }
    if (
      payload.type !== DocumentType.REMISSION &&
      payload.type !== DocumentType.RETURN
    ) {
      throw new BadRequestException(
        'Solo se permiten solicitudes de remisión o devolución',
      );
    }
    const recipientPhones = payload.recipientPhones?.length
      ? this.normalizeDocumentRecipientPhones(payload.recipientPhones)
      : [];

    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const consecutive = await this.resolveConsecutive(
            payload.type,
            tx,
            payload.number,
          );
          const documentDate =
            this.parseDocumentDateFromNotes(payload.notes) ?? new Date();
          const document = await tx.document.create({
            data: {
              type: payload.type,
              status: DocumentStatus.IN_PROGRESS,
              consecutive,
              warehouseId: payload.warehouseId ?? null,
              inventorySourceMode: payload.inventorySourceMode ?? null,
              customerWorksiteId: payload.customerWorksiteId ?? null,
              docDate: documentDate,
              notes: payload.notes ?? null,
              recipientPhone: recipientPhones[0] ?? null,
              recipientPhones,
              createdBy: payload.createdBy,
              ...tabletContext,
            },
            select: { id: true, consecutive: true, status: true },
          });

          if (payload.items?.length) {
            await tx.documentItem.createMany({
              data: await prepareAccessoryDocumentItems(tx, payload.items.map((item) => ({
                documentId: document.id,
                ...compositionFields(item),
                skuId: item.skuId ?? null,
                assetId: item.assetId ?? null,
                accessoryId: item.accessoryId ?? null,
                accessorySourceBalanceId: item.accessorySourceBalanceId ?? null,
                sourceWarehouseId: payload.type === DocumentType.REMISSION ? item.sourceWarehouseId ?? null : null,
                componentParentAssetId: item.componentParentAssetId ?? null,
                quantity: item.quantity ?? (item.skuId ? 1 : null),
                requestedTag: item.requestedTag?.trim() || null,
                condition: item.ownerWarehouseId ?? null,
                conditionNote: item.conditionNote?.trim() || null,
                billingCutoffDate:
                  payload.type === DocumentType.RETURN ? documentDate : null,
                billingStatus: this.getBillingStatus(
                  payload.type === DocumentType.RETURN ? documentDate : null,
                  null,
                ),
              })), documentDate),
            });
          }

          await this.saveReceivedSignature(
            tx,
            document.id,
            payload.createdBy,
            payload.receivedSignature,
          );
          return document;
        });
      } catch (error) {
        this.assertNoTabletAuthorizationConflict(error);
        if (this.isConsecutiveConflict(error) && !payload.number) continue;
        if (this.isConsecutiveConflict(error)) {
          throw new BadRequestException('El consecutivo ya existe');
        }
        throw error;
      }
    }

    throw new BadRequestException('No se pudo generar consecutivo automático');
  }

  async updateAutosavedRequestDocument(
    documentId: string,
    payload: AutosaveDocumentRequestDto,
    requester: { sub: string; role: Role },
  ) {
    if (requester.role === Role.WAREHOUSE_TABLET) {
      const context = await resolveTabletDocumentAccess(this.prisma, requester.sub, payload.tabletEmployeeToken, documentId);
      assertTabletWarehouse(context.warehouseId, payload.warehouseId);
      payload.items?.forEach(item => { if (item.sourceWarehouseId) assertTabletWarehouse(context.warehouseId, item.sourceWarehouseId); });
      if (payload.type !== DocumentType.REMISSION && payload.type !== DocumentType.RETURN) throw new BadRequestException('Solo puedes crear remisiones y devoluciones.');
    }
    const existing = await this.prisma.document.findUnique({
      where: { id: documentId },
      select: {
        id: true,
        createdBy: true,
        status: true,
        type: true,
        consecutive: true,
        warehouseId: true,
        inventorySourceMode: true,
        items: { select: { sourceWarehouseId: true } },
        customerWorksiteId: true,
        notes: true,
        recipientPhone: true,
        recipientPhones: true,
        docDate: true,
      },
    });
    if (!existing) throw new NotFoundException('Document not found');
    this.assertCanManageAutosavedRequest(existing, requester);
    if (existing.status !== DocumentStatus.IN_PROGRESS) {
      throw new BadRequestException('Este formulario ya fue enviado');
    }

    const nextType = payload.type ?? existing.type;
    if (nextType === DocumentType.REMISSION && payload.items?.length &&
      existing.items?.some(item => item.sourceWarehouseId) && !payload.items.some(item => item.sourceWarehouseId)) {
      throw new BadRequestException('Actualiza la aplicación y vuelve a abrir el documento para conservar el origen de sus ítems.');
    }
    const recipientPhones = payload.recipientPhones
      ? payload.recipientPhones.length
        ? this.normalizeDocumentRecipientPhones(payload.recipientPhones)
        : []
      : existing.recipientPhones;
    const nextNotes = payload.notes ?? existing.notes;
    const nextDocDate =
      this.parseDocumentDateFromNotes(nextNotes) ?? existing.docDate;

    return this.prisma.$transaction(async (tx) => {
      const consecutive = await this.resolveUpdatedConsecutive(
        nextType,
        tx,
        existing,
        payload.number,
      );
      const updated = await tx.document.update({
        where: { id: documentId, status: DocumentStatus.IN_PROGRESS },
        data: {
          type: nextType,
          consecutive,
          warehouseId: payload.warehouseId ?? existing.warehouseId,
          inventorySourceMode:
            payload.inventorySourceMode ?? existing.inventorySourceMode,
          customerWorksiteId:
            payload.customerWorksiteId ?? existing.customerWorksiteId,
          docDate: nextDocDate,
          notes: nextNotes,
          recipientPhone: recipientPhones[0] ?? null,
          recipientPhones,
          officeModifiedAt: new Date(),
          officeModifiedBy: requester.sub,
        },
        select: { id: true, consecutive: true, status: true },
      });

      if (payload.items !== undefined) {
        await tx.documentItem.deleteMany({ where: { documentId } });
        if (payload.items.length) {
          const cutoffDate =
            nextType === DocumentType.RETURN ? nextDocDate : null;
          await tx.documentItem.createMany({
            data: await prepareAccessoryDocumentItems(tx, payload.items.map((item) => ({
              documentId,
              ...compositionFields(item),
              skuId: item.skuId ?? null,
              assetId: item.assetId ?? null,
              accessoryId: item.accessoryId ?? null,
              accessorySourceBalanceId: item.accessorySourceBalanceId ?? null,
              sourceWarehouseId: nextType === DocumentType.REMISSION ? item.sourceWarehouseId ?? null : null,
              componentParentAssetId: item.componentParentAssetId ?? null,
              quantity: item.quantity ?? (item.skuId ? 1 : null),
              requestedTag: item.requestedTag?.trim() || null,
              condition: item.ownerWarehouseId ?? null,
              conditionNote: item.conditionNote?.trim() || null,
              billingCutoffDate: cutoffDate,
              billingStatus: this.getBillingStatus(cutoffDate, null),
            })), nextDocDate),
          });
        }
      }

      if (payload.receivedSignature !== undefined) {
        await this.saveReceivedSignature(
          tx,
          documentId,
          existing.createdBy,
          payload.receivedSignature,
        );
      }
      return updated;
    });
  }

  async submitAutosavedRequestDocument(
    documentId: string,
    payload: SubmitAutosavedDocumentRequestDto,
    requester: { sub: string; role: Role },
  ) {
    if (requester.role === Role.WAREHOUSE_TABLET) {
      await resolveTabletDocumentAccess(this.prisma, requester.sub, payload.tabletEmployeeToken, documentId);
    }
    const document = await this.prisma.document.findUnique({
      where: { id: documentId },
      select: {
        id: true,
        consecutive: true,
        createdBy: true,
        status: true,
        type: true,
        warehouseId: true,
        inventorySourceMode: true,
        customerWorksiteId: true,
        recipientPhone: true,
        recipientPhones: true,
        _count: { select: { items: true } },
        items: { select: { assetId: true, deliveryFuel: true } },
        files: {
          where: { fileType: 'SIGNATURE_RECEIVED' },
          select: { id: true },
          take: 1,
        },
      },
    });
    if (!document) throw new NotFoundException('Document not found');
    this.assertCanManageAutosavedRequest(document, requester);
    if (document.status === DocumentStatus.DRAFT) {
      await this.documentPdfSnapshots.refresh(documentId);
      return {
        id: document.id,
        consecutive: document.consecutive,
        status: document.status,
      };
    }
    if (document.status !== DocumentStatus.IN_PROGRESS) {
      throw new BadRequestException('Este formulario ya fue enviado');
    }
    this.assertExplicitRemissionInventorySource(document);
    if (!document.customerWorksiteId) {
      throw new BadRequestException('Selecciona una obra');
    }
    if (!document._count.items) {
      throw new BadRequestException('Selecciona al menos un item');
    }
    await validateDeliveryFuel(this.prisma, document);
    if (!document.files.length) {
      throw new BadRequestException('Captura la firma antes de enviar');
    }
    if (payload.sendWhatsapp !== false) {
      this.normalizeDocumentRecipientPhones(
        document.recipientPhones,
        document.recipientPhone ?? undefined,
      );
    }

    const submitted = await this.prisma.document.update({
      where: { id: documentId, status: DocumentStatus.IN_PROGRESS },
      data: { status: DocumentStatus.DRAFT },
      select: { id: true, consecutive: true, status: true },
    });
    await this.documentPdfSnapshots.refresh(documentId);
    return submitted;
  }

  private assertCanManageAutosavedRequest(
    document: { createdBy: string },
    requester: { sub: string; role: Role },
  ) {
    if (
      (requester.role === Role.DRIVER || requester.role === Role.WAREHOUSE_TABLET) &&
      document.createdBy !== requester.sub
    ) {
      throw new ForbiddenException(
        'Solo puedes editar formularios creados desde tu perfil.',
      );
    }
  }

  async updateRequestDocument(
    documentId: string,
    payload: {
      type?: string;
      number?: string;
      warehouseId?: string;
      inventorySourceMode?: InventorySourceMode;
      customerWorksiteId?: string;
      notes?: string;
      recipientPhone?: string;
      recipientPhones?: string[];
      receivedSignature?: string;
      items: Array<CompositionFields & {
        skuId?: string;
        assetId?: string;
        accessoryId?: string;
        accessorySourceBalanceId?: string;
        componentParentAssetId?: string;
        ownerWarehouseId?: string;
        sourceWarehouseId?: string;
        quantity?: number;
        requestedTag?: string;
        conditionNote?: string;
      }>;
    },
    userId: string,
  ) {
    const existing = await this.prisma.document.findUnique({
      where: { id: documentId },
      select: {
        id: true,
        createdBy: true,
        status: true,
        type: true,
        consecutive: true,
        warehouseId: true,
        inventorySourceMode: true,
        items: { select: { sourceWarehouseId: true } },
        customerWorksiteId: true,
        notes: true,
        recipientPhone: true,
        recipientPhones: true,
        docDate: true,
      },
    });
    if (!existing) throw new NotFoundException('Document not found');
    if (existing.status !== DocumentStatus.DRAFT) {
      throw new BadRequestException(
        'Solo se puede editar un documento en estado DRAFT',
      );
    }

    const nextType =
      (payload.type as DocumentType | undefined) ?? existing.type;
    if (nextType === DocumentType.REMISSION && payload.items.length &&
      existing.items?.some(item => item.sourceWarehouseId) && !payload.items.some(item => item.sourceWarehouseId)) {
      throw new BadRequestException('Actualiza la aplicación y vuelve a abrir el documento para conservar el origen de sus ítems.');
    }
    if (
      nextType !== DocumentType.REMISSION &&
      nextType !== DocumentType.RETURN
    ) {
      throw new BadRequestException(
        'Solo se permiten solicitudes de remisión o devolución',
      );
    }

    this.assertExplicitRemissionInventorySource({
      type: nextType,
      warehouseId:
        payload.warehouseId !== undefined
          ? payload.warehouseId
          : existing.warehouseId,
      inventorySourceMode:
        payload.inventorySourceMode ?? existing.inventorySourceMode,
    });

    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        const consecutive = await this.resolveUpdatedConsecutive(
          nextType,
          tx,
          existing,
          payload.number,
        );
        const nextNotes =
          payload.notes !== undefined
            ? (payload.notes ?? null)
            : existing.notes;
        const nextDocDate =
          this.parseDocumentDateFromNotes(nextNotes) ?? existing.docDate;
        const defaultBillingCutoffDate =
          nextType === DocumentType.RETURN ? nextDocDate : null;
        const recipientsWereUpdated =
          payload.recipientPhones !== undefined ||
          payload.recipientPhone !== undefined;
        const nextRecipientPhones = recipientsWereUpdated
          ? this.normalizeDocumentRecipientPhones(
              payload.recipientPhones,
              payload.recipientPhone,
            )
          : existing.recipientPhones.length
            ? existing.recipientPhones
            : existing.recipientPhone
              ? [existing.recipientPhone]
              : [];
        const updated = await tx.document.update({
          where: { id: documentId, status: DocumentStatus.DRAFT },
          data: {
            type: nextType,
            consecutive,
            warehouseId:
              payload.warehouseId !== undefined
                ? (payload.warehouseId ?? null)
                : existing.warehouseId,
            inventorySourceMode:
              payload.inventorySourceMode ?? existing.inventorySourceMode,
            customerWorksiteId:
              payload.customerWorksiteId !== undefined
                ? (payload.customerWorksiteId ?? null)
                : existing.customerWorksiteId,
            docDate: nextDocDate,
            notes: nextNotes,
            recipientPhone: nextRecipientPhones[0] ?? null,
            recipientPhones: nextRecipientPhones,
            officeModifiedAt: new Date(),
            officeModifiedBy: userId,
          },
          select: { id: true },
        });

        await tx.documentItem.deleteMany({
          where: { documentId },
        });

        if (payload.items.length) {
          await tx.documentItem.createMany({
            data: await prepareAccessoryDocumentItems(tx, payload.items.map((item) => ({
              documentId,
              ...compositionFields(item),
              skuId: item.skuId ?? null,
              assetId: item.assetId ?? null,
              accessoryId: item.accessoryId ?? null,
              accessorySourceBalanceId: item.accessorySourceBalanceId ?? null,
              sourceWarehouseId: nextType === DocumentType.REMISSION ? item.sourceWarehouseId ?? null : null,
              componentParentAssetId: item.componentParentAssetId ?? null,
              quantity: item.quantity ?? (item.skuId ? 1 : null),
              requestedTag: item.requestedTag?.trim() || null,
              condition: item.ownerWarehouseId ?? null,
              conditionNote: item.conditionNote?.trim() || null,
              billingCutoffDate: defaultBillingCutoffDate,
              billingStatus: this.getBillingStatus(
                defaultBillingCutoffDate,
                null,
              ),
            })), nextDocDate),
          });
        }

        await this.saveReceivedSignature(
          tx,
          documentId,
          existing.createdBy,
          payload.receivedSignature,
        );

        return updated;
      });
      await this.documentPdfSnapshots.refresh(documentId);
      return updated;
    } catch (error) {
      if (this.isConsecutiveConflict(error)) {
        throw new BadRequestException('El consecutivo ya existe');
      }
      throw error;
    }
  }

  async updateDocumentItemBilling(
    documentId: string,
    itemId: string,
    payload: {
      billingCutoffDate?: string | null;
      returnedAt?: string | null;
      note?: string;
    },
    userId: string,
  ) {
    const cutoffInput = this.parseBillingDate(
      payload.billingCutoffDate,
      'billingCutoffDate',
    );
    const returnedInput = this.parseBillingDate(
      payload.returnedAt,
      'returnedAt',
    );
    if (
      cutoffInput !== undefined &&
      returnedInput !== undefined &&
      cutoffInput &&
      returnedInput &&
      cutoffInput.getTime() > returnedInput.getTime()
    ) {
      throw new BadRequestException(
        'billingCutoffDate no puede ser posterior a returnedAt',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const document = await tx.document.findUnique({
        where: { id: documentId },
        select: {
          id: true,
          type: true,
          status: true,
          docDate: true,
          customerWorksiteId: true,
        },
      });
      if (!document) throw new NotFoundException('Document not found');
      if(await tx.worksiteTransfer?.count({where:{OR:[{outboundDocumentId:document.id},{inboundDocumentId:document.id}]}}))throw new BadRequestException('Este documento pertenece a un traslado entre obras y se gestiona desde el historial de la obra.');
      if (document.type !== DocumentType.RETURN) {
        throw new BadRequestException(
          'Solo aplica para documentos de devolución',
        );
      }

      const item = await tx.documentItem.findFirst({
        where: {
          id: itemId,
          documentId,
        },
      });
      if (!item) {
        throw new NotFoundException('Document item not found');
      }

      const nextCutoff =
        cutoffInput !== undefined ? cutoffInput : item.billingCutoffDate;
      const nextReturned =
        returnedInput !== undefined ? returnedInput : item.returnedAt;
      if (
        nextCutoff &&
        nextReturned &&
        nextCutoff.getTime() > nextReturned.getTime()
      ) {
        throw new BadRequestException(
          'billingCutoffDate no puede ser posterior a returnedAt',
        );
      }

      const note =
        payload.note !== undefined
          ? payload.note?.trim() || null
          : item.billingNote;
      const updated = await tx.documentItem.update({
        where: { id: item.id },
        data: {
          billingCutoffDate: nextCutoff ?? null,
          returnedAt: nextReturned ?? null,
          billingStatus: this.getBillingStatus(
            nextCutoff ?? null,
            nextReturned ?? null,
          ),
          billingNote: note,
          billingUpdatedAt: new Date(),
          billingUpdatedBy: userId,
        },
      });

      if (document.status === DocumentStatus.CONFIRMED && document.customerWorksiteId) await assertReturnHistory(tx, document.customerWorksiteId, documentId);
      return { updatedItem: updated, splitItem: null };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async applyDocumentItemsBillingCutoff(
    documentId: string,
    billingCutoffDate: string,
    userId: string,
  ) {
    const cutoff = this.parseBillingDate(
      billingCutoffDate,
      'billingCutoffDate',
    );
    if (!cutoff) {
      throw new BadRequestException('La fecha de corte es obligatoria');
    }

    return this.prisma.$transaction(async (tx) => {
      const document = await tx.document.findUnique({
        where: { id: documentId },
        select: { id: true, type: true, status: true, customerWorksiteId: true },
      });
      if (!document) throw new NotFoundException('Document not found');
      if(await tx.worksiteTransfer?.count({where:{OR:[{outboundDocumentId:document.id},{inboundDocumentId:document.id}]}}))throw new BadRequestException('Este documento pertenece a un traslado entre obras y se gestiona desde el historial de la obra.');
      if (document.type !== DocumentType.RETURN) {
        throw new BadRequestException(
          'Solo aplica para documentos de devolución',
        );
      }

      const items = await tx.documentItem.findMany({
        where: { documentId },
        select: { returnedAt: true },
      });
      const itemWithEarlierReturn = items.find(
        (item) =>
          item.returnedAt && cutoff.getTime() > item.returnedAt.getTime(),
      );
      if (itemWithEarlierReturn) {
        throw new BadRequestException(
          'La fecha de corte no puede ser posterior a una fecha real de devolución',
        );
      }

      const billingUpdatedAt = new Date();
      const openItems = await tx.documentItem.updateMany({
        where: { documentId, returnedAt: null },
        data: {
          billingCutoffDate: cutoff,
          billingStatus: DocumentItemBillingStatus.CUT,
          billingUpdatedAt,
          billingUpdatedBy: userId,
        },
      });
      const closedItems = await tx.documentItem.updateMany({
        where: { documentId, returnedAt: { not: null } },
        data: {
          billingCutoffDate: cutoff,
          billingStatus: DocumentItemBillingStatus.CLOSED,
          billingUpdatedAt,
          billingUpdatedBy: userId,
        },
      });

      if (document.status === DocumentStatus.CONFIRMED && document.customerWorksiteId) await assertReturnHistory(tx, document.customerWorksiteId, documentId);
      return {
        updatedCount: openItems.count + closedItems.count,
        billingCutoffDate: cutoff,
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async listDocuments(params: {
    role: Role;
    userId: string;
    status?: DocumentStatus;
    type?: DocumentType;
    take?: number;
  }) {
    const where: Prisma.DocumentWhereInput = {};
    if (params.status) where.status = params.status;
    if (params.type) where.type = params.type;
    if (params.role === Role.DRIVER || params.role === Role.WAREHOUSE_TABLET) {
      where.createdBy = params.userId;
    }

    const documents = await this.prisma.document.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }],
      take: params.take ?? 100,
      select: {
        id: true,
        type: true,
        status: true,
        consecutive: true,
        createdAt: true,
        docDate: true,
        notes: true,
        createdBy: true,
        performedByEmployeeName: true,
        inventorySourceMode: true,
        warehouse: { select: { id: true, name: true } },
        customerWorksite: {
          select: {
            id: true,
            alias: true,
            customer: { select: { id: true, name: true } },
            worksite: { select: { id: true, name: true } },
          },
        },
        _count: { select: { items: true } },
      },
    });

    const creatorIds = [
      ...new Set(
        documents.map((document) => document.createdBy).filter(Boolean),
      ),
    ];
    const creators = creatorIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: creatorIds } },
          select: {
            id: true,
            email: true,
            role: true,
            employee: { select: { name: true, lastName: true } },
          },
        })
      : [];
    const creatorById = new Map(
      creators.map((creator) => [creator.id, creator]),
    );

    return documents.map((document) => ({
      ...document,
      creator: (() => {
        const creator = creatorById.get(document.createdBy);
        if (!creator) return null;
        return {
          id: creator.id,
          email: creator.email,
          role: creator.role,
          name: creator.employee
            ? `${creator.employee.name} ${creator.employee.lastName}`.trim()
            : creator.email,
        };
      })(),
    }));
  }

  private assertExplicitRemissionInventorySource(document: {
    type: DocumentType;
    inventorySourceMode?: InventorySourceMode | null;
    warehouseId?: string | null;
  }) {
    if (
      document.type === DocumentType.REMISSION &&
      document.inventorySourceMode === InventorySourceMode.WAREHOUSE &&
      !document.warehouseId
    ) {
      throw new BadRequestException(
        'Selecciona la bodega desde donde sale físicamente el equipo',
      );
    }
  }

  private parseDeliveryMode(notes?: string | null): 'WAREHOUSE' | 'ON_SITE' {
    if (!notes) return 'WAREHOUSE';
    const parts = notes.split('|').map((value) => value.trim());
    const entry = parts.find((part) =>
      part.toLowerCase().startsWith('entrega:'),
    );
    if (!entry) return 'WAREHOUSE';
    const [, modeRaw = ''] = entry.split(':');
    const mode = modeRaw.trim().toUpperCase();
    return mode === 'ON_SITE' ? 'ON_SITE' : 'WAREHOUSE';
  }

  private async mapDocumentItemsToMovementItems(
    items: Array<{
      sourceWarehouseId?: string | null;
      skuId: string | null;
      assetId: string | null;
      quantity: Prisma.Decimal | null;
      condition: string | null;
      requestedTag?: string | null;
    }>,
    source?: { mode: InventorySourceMode; warehouseId: string | null },
    client: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    if (!items.length) {
      throw new BadRequestException(
        'El documento no tiene items para ejecutar',
      );
    }

    const skuIds = [
      ...new Set(
        items
          .map((item) => item.skuId)
          .filter((value): value is string => Boolean(value)),
      ),
    ];
    const skuControlTypeById = new Map<string, string>();
    if (skuIds.length) {
      const skus = await client.sku.findMany({
        where: { id: { in: skuIds } },
        select: {
          id: true,
          assetFamily: { select: { controlType: true } },
        },
      });
      skus.forEach((sku) => {
        skuControlTypeById.set(sku.id, sku.assetFamily.controlType);
      });
    }

    return Promise.all(
      items.map(async (item, index) => {
        const ownerWarehouseId = item.condition?.trim();
        if (!ownerWarehouseId) {
          throw new BadRequestException(
            `Item ${index + 1} sin bodega dueña (ownerWarehouseId)`,
          );
        }
        if (item.skuId && item.assetId) {
          throw new BadRequestException(
            `Item ${index + 1} inválido: no puede tener sku y asset`,
          );
        }
        if (!item.skuId && !item.assetId) {
          if (item.requestedTag?.trim()) {
            throw new BadRequestException(
              `Item ${index + 1} (${item.requestedTag}) sin resolver: mapéalo a SKU o equipo antes de aprobar`,
            );
          }
          throw new BadRequestException(
            `Item ${index + 1} inválido: falta sku/asset`,
          );
        }
        if (item.skuId) {
          const controlType = skuControlTypeById.get(item.skuId) ?? 'BULK';
          if (controlType === 'SERIAL') {
            const internalFromTag = (() => {
              const tag = item.requestedTag?.trim() ?? '';
              const match = tag.match(/#\s*(\d+)/);
              if (!match) return null;
              const parsed = Number(match[1]);
              return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
            })();

            const assets = await client.asset.findMany({
              where: {
                skuId: item.skuId,
                warehouseOwnerId: ownerWarehouseId,
                warehouseCurrentId: (source && item.sourceWarehouseId) || (
                  source?.mode === InventorySourceMode.WAREHOUSE
                    ? source.warehouseId
                    : ownerWarehouseId),
                active: true,
                deletedAt: null,
              },
              select: {
                id: true,
                internalNumber: true,
                serialOrEngine: true,
              },
              orderBy: { internalNumber: 'asc' },
            });

            if (!assets.length) {
              throw new BadRequestException(
                `Item ${index + 1} (${item.requestedTag ?? 'serial'}) sin equipo disponible en bodega`,
              );
            }

            const availableNumbers = assets
              .map((asset) => `#${asset.internalNumber}`)
              .join(', ');
            if (internalFromTag == null) {
              throw new BadRequestException(
                `Item ${index + 1} (${item.requestedTag ?? 'serial'}) debe incluir número interno (#). Disponibles: ${availableNumbers}`,
              );
            }

            const resolvedAsset = assets.find(
              (asset) => asset.internalNumber === internalFromTag,
            );
            if (!resolvedAsset) {
              throw new BadRequestException(
                `Item ${index + 1} pidió #${internalFromTag}, pero no existe en esa bodega. Disponibles: ${availableNumbers}`,
              );
            }

            return {
              assetId: resolvedAsset.id,
              ownerWarehouseId,
            };
          }

          const quantity = Number(item.quantity ?? 0);
          if (!Number.isFinite(quantity) || quantity <= 0) {
            throw new BadRequestException(
              `Item ${index + 1} inválido: cantidad debe ser > 0`,
            );
          }
          return {
            skuId: item.skuId,
            quantity,
            ownerWarehouseId,
          };
        }
        return {
          assetId: item.assetId as string,
          ownerWarehouseId,
        };
      }),
    );
  }

  private async buildProviderRemissionRequirements(
    document: {
      type: DocumentType;
      items: Array<{ condition: string | null; quantity: Prisma.Decimal | number | null }>;
      files: Array<{ category: string | null; providerWarehouseId: string | null }>;
    },
    client: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    if (document.type !== DocumentType.REMISSION) {
      return { required: false, providers: [], missingProviders: [] };
    }

    const itemSummaryByOwner = new Map<string, { itemCount: number; quantity: number }>();
    document.items.forEach((item) => {
      const ownerWarehouseId = item.condition?.trim();
      if (!ownerWarehouseId) return;
      const current = itemSummaryByOwner.get(ownerWarehouseId) ?? {
        itemCount: 0,
        quantity: 0,
      };
      current.itemCount += 1;
      current.quantity += Math.max(0, Number(item.quantity ?? 1) || 1);
      itemSummaryByOwner.set(ownerWarehouseId, current);
    });

    const ownerWarehouseIds = [...itemSummaryByOwner.keys()];
    const providerWarehouses = ownerWarehouseIds.length
      ? await client.warehouse.findMany({
          where: { id: { in: ownerWarehouseIds }, type: 'ALLY' },
          select: { id: true, name: true },
        })
      : [];
    const uploadedProviderIds = new Set(
      document.files
        .filter((file) => file.category === 'COMPROBANTE_SALIDA_PROVEEDOR')
        .flatMap((file) =>
          file.providerWarehouseId ? [file.providerWarehouseId] : [],
        ),
    );
    const providers = providerWarehouses.map((provider) => ({
      providerWarehouseId: provider.id,
      providerName: provider.name,
      ...(itemSummaryByOwner.get(provider.id) ?? { itemCount: 0, quantity: 0 }),
      documentUploaded: uploadedProviderIds.has(provider.id),
    }));

    return {
      required: providers.length > 0,
      providers,
      missingProviders: providers.filter((provider) => !provider.documentUploaded),
    };
  }

  private async assertProviderRemissionEvidence(
    document: {
      type: DocumentType;
      items: Array<{ condition: string | null; quantity: Prisma.Decimal | number | null }>;
      files: Array<{ category: string | null; providerWarehouseId: string | null }>;
    },
    client: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    const requirements = await this.buildProviderRemissionRequirements(document, client);
    if (requirements.missingProviders.length) {
      throw new BadRequestException({
        code: 'PROVIDER_REMISSION_REQUIRED',
        message: requirements.missingProviders.length === 1
          ? `La remisión incluye equipos de ${requirements.missingProviders[0].providerName} y requiere la foto de la remisión física entregada por ese proveedor`
          : 'La remisión requiere una foto de la remisión física por cada proveedor incluido',
        providers: requirements.missingProviders,
      });
    }
  }

  async previewProviderRemissionRequirements(
    type: DocumentType,
    items: Array<{ ownerWarehouseId?: string; quantity?: number }>,
  ) {
    return this.buildProviderRemissionRequirements({
      type,
      items: items.map((item) => ({
        condition: item.ownerWarehouseId ?? null,
        quantity: item.quantity ?? 1,
      })),
      files: [],
    });
  }

  async getProviderRemissionRequirements(
    documentId: string,
    requester: { role: Role; userId: string },
  ) {
    const document = await this.prisma.document.findUnique({
      where: { id: documentId },
      select: {
        type: true,
        createdBy: true,
        items: { select: { condition: true, quantity: true } },
        files: {
          where: { category: 'COMPROBANTE_SALIDA_PROVEEDOR' },
          select: { category: true, providerWarehouseId: true },
        },
      },
    });
    if (!document) throw new NotFoundException('Document not found');
    assertCanViewDocument(document, requester);
    return this.buildProviderRemissionRequirements(document);
  }

  private async approveWithAccessories(documentId: string, userId: string) {
    const confirmed = await this.approveLoadedRequestDocument({ id: documentId }, userId, true);
    return { ...confirmed, splitDocumentIds: [documentId], splitConsecutives: confirmed.consecutive ? [confirmed.consecutive] : [] };
  }

  async approveRequestDocument(documentId: string, userId: string) {
    const document = await this.prisma.document.findUnique({
      where: { id: documentId },
      include: {
        items: {
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
        files: {
          where: {
            fileType: {
              in: [
                'SIGNATURE_RECEIVED',
                'PHOTO_EVIDENCE',
                'COMPROBANTE_SALIDA_PROVEEDOR',
              ],
            },
          },
          select: {
            id: true,
            fileType: true,
            category: true,
            displayName: true,
            originalName: true,
            storageKey: true,
            objectKey: true,
            mimeType: true,
            sizeBytes: true,
            providerWarehouseId: true,
            expiresAt: true,
            createdAt: true,
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        },
      },
    });
    if (!document) {
      throw new NotFoundException('Document not found');
    }
    if (document.items.some((item) => item.accessoryId)) {
      return this.approveWithAccessories(documentId, userId);
    }
    if (document.status !== DocumentStatus.DRAFT) {
      throw new BadRequestException(
        'Solo se puede aprobar un documento en estado DRAFT',
      );
    }
    if (
      document.type !== DocumentType.REMISSION &&
      document.type !== DocumentType.RETURN
    ) {
      throw new BadRequestException(
        'Solo se pueden aprobar remisiones o devoluciones',
      );
    }

    await this.assertProviderRemissionEvidence(document);

    if (
      document.type === DocumentType.REMISSION &&
      !isDocumentCompositionV2(document.docDate) &&
      document.items.length > REMISSION_ITEMS_PER_DOCUMENT
    ) {
      const splitDocumentIds = await this.splitRemissionDraftDocument(document);
      const confirmedDocuments: Array<{
        id: string;
        status: DocumentStatus;
        consecutive: string | null;
      }> = [];
      for (const splitDocumentId of splitDocumentIds) {
        const splitDocument = await this.prisma.document.findUnique({
          where: { id: splitDocumentId },
          include: {
            items: true,
          },
        });
        if (!splitDocument) {
          throw new NotFoundException('Document not found after split');
        }
        confirmedDocuments.push(
          await this.approveLoadedRequestDocument(splitDocument, userId),
        );
        this.sendFinalEmailInBackground(splitDocumentId);
      }
      return {
        id: confirmedDocuments[0]?.id ?? document.id,
        status: DocumentStatus.CONFIRMED,
        splitDocumentIds: confirmedDocuments.map((entry) => entry.id),
        splitConsecutives: confirmedDocuments
          .map((entry) => entry.consecutive)
          .filter(Boolean),
      };
    }

    const confirmed = await this.approveLoadedRequestDocument(document, userId);
    this.sendFinalEmailInBackground(confirmed.id);
    return {
      id: confirmed.id,
      status: confirmed.status,
      splitDocumentIds: [confirmed.id],
      splitConsecutives: confirmed.consecutive ? [confirmed.consecutive] : [],
    };
  }

  async rejectRequestDocument(
    documentId: string,
    userId: string,
    reason?: string,
  ) {
    const existing = await this.prisma.document.findUnique({
      where: { id: documentId },
      select: { id: true, status: true, consecutive: true },
    });
    if (!existing) throw new NotFoundException('Document not found');
    if (existing.status !== DocumentStatus.DRAFT) {
      throw new BadRequestException(
        'Solo se puede rechazar un documento en estado DRAFT',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const rejectedConsecutive = await this.buildRejectedConsecutive(
        tx,
        existing.consecutive,
      );
      const updated = await tx.document.update({
        where: { id: documentId, status: DocumentStatus.DRAFT },
        data: {
          status: DocumentStatus.VOID,
          consecutive: rejectedConsecutive,
          voidReason: reason?.trim() || null,
          voidedBy: userId,
          voidedAt: new Date(),
        },
        select: { id: true, status: true },
      });
      return updated;
    });
  }

  async getDocument(
    documentId: string,
    requester?: { role: Role; userId: string },
  ) {
    const document = await this.prisma.document.findUnique({
      where: { id: documentId },
      include: {
        warehouse: {
          select: { id: true, name: true },
        },
        customerWorksite: {
          select: {
            id: true,
            alias: true,
            customer: { select: { id: true, name: true } },
            worksite: { select: { id: true, name: true, address: true } },
          },
        },
        creator: {
          select: {
            id: true,
            email: true,
            employee: { select: { name: true, lastName: true } },
          },
        },
        messageDeliveries: {
          where: { channel: NotificationChannel.WHATSAPP },
          select: {
            id: true,
            phone: true,
            status: true,
            sentAt: true,
            error: true,
            createdAt: true,
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        },
        files: {
          select: {
            id: true,
            fileType: true,
            category: true,
            displayName: true,
            originalName: true,
            storageKey: true,
            objectKey: true,
            mimeType: true,
            sizeBytes: true,
            expiresAt: true,
            createdAt: true,
          },
          where: {
            fileType: { in: ['SIGNATURE_RECEIVED', 'PHOTO_EVIDENCE'] },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        },
        items: {
          include: {
            accessory: { select: { purpose: true } },
            sku: {
              select: {
                id: true,
                name: true,
                assetFamily: { select: { id: true, name: true, deliveryFuelSelectable: true } },
              },
            },
            asset: {
              select: {
                id: true,
                isImplement: true,
                serialOrEngine: true,
                description: true,
                internalNumber: true,
                kind: true,
                    sku: {
                  select: {
                    id: true,
                    name: true,
                    assetFamily: { select: { id: true, name: true, deliveryFuelSelectable: true } },
                  },
                },
              },
            },
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
        ledger: {
          include: {
            sku: {
              select: {
                id: true,
                name: true,
                assetFamily: { select: { id: true, name: true, deliveryFuelSelectable: true } },
              },
            },
            asset: {
              select: {
                id: true,
                serialOrEngine: true,
                description: true,
                internalNumber: true,
                sku: {
                  select: {
                    id: true,
                    name: true,
                    assetFamily: { select: { id: true, name: true, deliveryFuelSelectable: true } },
                  },
                },
              },
            },
            ownerWarehouse: {
              select: {
                id: true,
                name: true,
                ownerCompany: { select: { name: true } },
              },
            },
            warehouse: { select: { id: true, name: true } },
            customerWorksite: {
              select: {
                id: true,
                alias: true,
                customer: { select: { id: true, name: true } },
                worksite: { select: { id: true, name: true, address: true } },
              },
            },
            creator: {
              select: {
                id: true,
                email: true,
                employee: { select: { name: true, lastName: true } },
              },
            },
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
      },
    });

    if (!document) {
      throw new NotFoundException('Document not found');
    }
    assertCanViewDocument(document, requester);
    const managedTransfer=await this.prisma.worksiteTransfer?.findFirst({where:{OR:[{outboundDocumentId:document.id},{inboundDocumentId:document.id}]},select:{id:true,number:true,mode:true,status:true,originSiteId:true,destinationSiteId:true}});
    const transferPdf=managedTransfer?await this.prisma.fileObject.findFirst({where:{documentId:document.id,fileType:'GENERATED_DOCUMENT_PDF'},select:{id:true},orderBy:{createdAt:'desc'}}):null;


    return {
      ...document,
      worksiteTransfer:managedTransfer?{...managedTransfer,code:`TR-${String(managedTransfer.number).padStart(6,'0')}`,pdfFileId:transferPdf?.id??null}:null,
      historicalCorrectionsEnabled: document.type === DocumentType.REMISSION && document.status === DocumentStatus.CONFIRMED && !(await this.prisma.worksiteTransfer?.count({where:{OR:[{outboundDocumentId:document.id},{inboundDocumentId:document.id},{lines:{some:{sourceLedger:{refDocumentId:document.id}}}}]}})),
      correction: document.correctionVersion ? await this.latestCorrectionMetadata(document.id) : null,
      creator: document.creator
        ? {
            id: document.creator.id,
            email: document.creator.email,
            name: document.creator.employee
              ? `${document.creator.employee.name} ${document.creator.employee.lastName}`.trim()
              : document.creator.email,
          }
        : null,
      ledger: document.ledger.map((entry) => ({
        ...entry,
        creator: entry.creator
          ? {
              id: entry.creator.id,
              email: entry.creator.email,
              name: entry.creator.employee
                ? `${entry.creator.employee.name} ${entry.creator.employee.lastName}`.trim()
                : entry.creator.email,
            }
          : null,
      })),
    };
  }

  private async latestCorrectionMetadata(documentId: string) {
    const correction = await this.prisma.documentCorrection.findFirst({ where: { documentId, status: 'APPLIED' }, orderBy: [{ appliedAt: 'desc' }, { id: 'desc' }],
      select: { id: true, reason: true, actorLabel: true, confirmedAt: true, appliedAt: true, result: true } });
    if (!correction) return null;
    const activePdf = await this.prisma.fileObject.findFirst({ where: { documentId, fileType: 'GENERATED_DOCUMENT_PDF' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } });
    const original = (correction.result as any)?.pdf;
    return { ...correction, pdf: activePdf ? { ...original, fileId: activePdf.id } : null, result: undefined };
  }

  async getSharedDocument(shareToken: string) {
    const document = await this.prisma.document.findUnique({
      where: { shareToken },
      select: {
        id: true,
        type: true,
        status: true,
        consecutive: true,
        docDate: true,
        notes: true,
        creator: {
          select: {
            email: true,
            employee: { select: { name: true, lastName: true } },
          },
        },
        customerWorksite: {
          select: {
            alias: true,
            customer: { select: { name: true } },
            worksite: { select: { name: true, address: true } },
          },
        },
        items: {
          select: {
            id: true,
            accessoryId: true,
            accessoryName: true,
            accessoryCode: true,
            quantity: true,
            requestedTag: true,
            deliveryFuel: true,
            conditionNote: true,
            sku: {
              select: {
                name: true,
                assetFamily: { select: { name: true } },
              },
            },
            asset: {
              select: {
                serialOrEngine: true,
                description: true,
                internalNumber: true,
                sku: {
                  select: {
                    name: true,
                    assetFamily: { select: { name: true } },
                  },
                },
              },
            },
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
        files: {
          select: {
            id: true,
            fileType: true,
            displayName: true,
            originalName: true,
            storageKey: true,
            mimeType: true,
          },
          where: {
            fileType: { in: ['SIGNATURE_RECEIVED', 'PHOTO_EVIDENCE'] },
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
      },
    });
    if (!document)
      throw new NotFoundException('Documento compartido no encontrado');
    const responsibleIds = this.parseDocumentResponsibleIds(document.notes);
    const employeeIds = [
      responsibleIds.driverId,
      responsibleIds.receiverId,
      responsibleIds.dispatcherId,
    ].filter((id): id is string => Boolean(id));
    const employees = employeeIds.length
      ? await this.prisma.employee.findMany({
          where: { id: { in: employeeIds } },
          select: { id: true, name: true, lastName: true },
        })
      : [];
    const employeeNameById = new Map(
      employees.map((employee) => [
        employee.id,
        `${employee.name} ${employee.lastName}`.trim(),
      ]),
    );
    const driverName = responsibleIds.driverId
      ? (employeeNameById.get(responsibleIds.driverId) ?? null)
      : null;
    const dispatcherName = responsibleIds.dispatcherId
      ? (employeeNameById.get(responsibleIds.dispatcherId) ?? null)
      : null;
    const receiverName = responsibleIds.receiverId
      ? (employeeNameById.get(responsibleIds.receiverId) ?? null)
      : null;
    const preparedBy = document.creator.employee
      ? `${document.creator.employee.name} ${document.creator.employee.lastName}`.trim()
      : document.creator.email;
    const isOnSite = this.parseDeliveryMode(document.notes) === 'ON_SITE';
    return {
      ...document,
      creator: undefined,
      responsibles: {
        preparedBy,
        transportedBy: isOnSite
          ? (driverName ?? 'Sin conductor asignado')
          : 'No aplica · retiro en bodega',
        deliveredBy: isOnSite
          ? (driverName ?? 'Sin conductor asignado')
          : (dispatcherName ?? 'Sin despachador asignado'),
        receivedBy: receiverName ?? null,
      },
    };
  }

  async getSharedDocumentPdf(shareToken: string) {
    const document = await this.getSharedDocument(shareToken);
    return this.documentPdfSnapshots.read(document.id);
  }

  sendDraftCustomerEmail(documentId: string) {
    return this.documentEmails.sendDraftIfNeeded(documentId);
  }

  sendFinalCustomerEmail(documentId: string) {
    return this.documentEmails.sendFinalIfNeeded(documentId);
  }

  sendDraftCustomerMessages(documentId: string) {
    return this.documentMessages.sendDraft(documentId);
  }

  private async safeSendDraftMessages(documentId: string) {
    try {
      await this.documentMessages.sendDraft(documentId);
    } catch {
      // Document creation must remain successful if an external provider is unavailable.
    }
  }

  private sendFinalEmailInBackground(documentId: string) {
    void this.documentEmails.sendFinalIfNeeded(documentId).catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `No se pudo enviar el correo final del documento ${documentId}: ${message}`,
      );
    });
  }

  private parseDocumentResponsibleIds(notes?: string | null) {
    return parseDocumentResponsibleIds(notes);
  }

  private normalizeDocumentRecipientPhones(
    recipientPhones?: string[],
    recipientPhone?: string,
  ) {
    const normalized = [
      ...(recipientPhones ?? []),
      ...(recipientPhone ? [recipientPhone] : []),
    ].map((phone) => normalizeRequiredColombianPhone(phone));
    const unique = [...new Set(normalized)];
    if (!unique.length) {
      throw new BadRequestException(
        'Agrega al menos un destinatario de WhatsApp',
      );
    }
    return unique;
  }
}
