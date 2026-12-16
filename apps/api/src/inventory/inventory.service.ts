import { assertReturnHistory } from '../annexes/return-history-validation';
import { deleteInventoryCacheKeys, inventoryCorrectionCacheSuffix } from './inventory-cache';
import {
  BadRequestException,
  HttpException,
  Inject,
  InternalServerErrorException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import {
  AssetKind,
  ChargeType,
  DocumentType,
  MovementType,
  RentalQuantityBasis,
  Prisma,
  Role,
  SkuControlType,
  WarehouseType,
} from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { validateRentalQuantityBasis } from '../skus/rental-quantity-basis';
import { validateImplementClassification } from './implement-classification';
import { PrismaService } from '../prisma/prisma.service';
import { CreateInventoryAdjustDto } from './dto/create-inventory-adjust.dto';
import { CreateBulkStockDto } from './dto/create-bulk-stock.dto';
import { CreateProviderReceiptDto } from './dto/create-provider-receipt.dto';
import { CreateInventoryTransitDto } from './dto/create-inventory-transit.dto';
import { CreateInventoryInDto } from './dto/create-inventory-in.dto';
import { CreateInventoryOnSiteDto } from './dto/create-inventory-on-site.dto';
import { CreateInventoryOutDto } from './dto/create-inventory-out.dto';
import { CreateSerializedAssetDto } from './dto/create-serialized-asset.dto';
import { EquipmentConfigurationService } from '../accessories/equipment-configuration.service';
import { CreateBulkAdjustmentDto } from './dto/create-bulk-adjustment.dto';
import { saveBulkKitSettings } from '../bulk-kits/bulk-kits.validation';
import { bulkSkuCanonicalKey, normalizeBulkSkuInput } from './bulk-sku-normalization';
import { normalizeAssetFamilyIdentity } from './asset-family-normalization';
import {
  type CanonicalJackReference,
  getCanonicalJackReference,
  isCanonicalJackSubfamily,
  isJackIdentity,
} from './jack-catalog';
import { ArchiveBulkSkuDto } from './dto/archive-bulk-sku.dto';
import { DeleteBulkStockDto } from './dto/delete-bulk-stock.dto';
import {
  GetInventoryLedgerDto,
  LEDGER_DEFAULT_TAKE,
  LEDGER_MAX_TAKE,
} from './dto/get-inventory-ledger.dto';
import { GetInventorySummaryDto } from './dto/get-inventory-summary.dto';
import type { BalanceReportSource } from './balance-report.types';
import { ledgerSearchWhere } from './ledger-search';
import {
  getWorksiteQuantityDelta,
  WORKSITE_BALANCE_MOVEMENT_TYPES,
} from './worksite-ledger-balance';
import { physicalWarehouseLedgerWhere } from './warehouse-stock-balance';
import { lockBulkStock } from './bulk-stock-lock';
import { assertBulkSourceTimeline } from './bulk-source-timeline';
import { buildAssetValidationError } from './asset-validation-error';
import { resolveLatestSerializedMovements } from './serialized-ledger-location';
import { serializedBalanceConsistency } from './serialized-balance-consistency';
import {
  getInventoryDatePrecision,
  inventoryEffectiveLowerBound,
  resolveSerializedEffectiveAt,
  type InventoryDatePrecision,
} from './business-date-ledger-order';
import {
  buildSerializedWarehouseAvailability,
  isSerializedAvailable,
} from './serialized-warehouse-availability';
import {
  projectInventoryForRequest,
} from './request-inventory-projection';
const WAREHOUSE_CACHE_TTL_SECONDS = 30;
const ON_SITE_CACHE_TTL_SECONDS = 30;

type InventoryStockShortage = {
  skuId: string;
  ownerWarehouseId: string;
  warehouseId?: string;
  requestedQuantity: number;
  availableQuantity: number;
  missingQuantity: number;
  existsInWarehouse: boolean;
};

type OwnerAssetCatalogLocation = {
  type: 'WAREHOUSE' | 'WORKSITE' | 'TRANSIT' | 'UNKNOWN';
  id: string | null;
  name: string | null;
  warehouseType: WarehouseType | null;
};

type OwnerAssetCatalogStatus = 'IN' | 'OUT' | 'TRANSIT' | 'INACTIVE' | 'UNKNOWN' | 'INCONSISTENT';

@Injectable()
export class InventoryService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
    @Optional() private readonly configurations?: EquipmentConfigurationService,
  ) {}

  private throwInsufficientStock(shortages: InventoryStockShortage[]): never {
    const totalMissingQuantity = shortages.reduce(
      (total, shortage) => total + shortage.missingQuantity,
      0,
    );
    throw new BadRequestException({
      code: 'INSUFFICIENT_STOCK',
      message: `Stock insuficiente para ${shortages.length} ítem(es). Faltan ${totalMissingQuantity} unidad(es) en total.`,
      shortages,
    });
  }

  private getWarehouseCacheKey(warehouseId: string) {
    return `inventory:warehouse:${warehouseId}`;
  }

  private getWarehouseCacheKeys(warehouseId: string) {
    const baseKey = this.getWarehouseCacheKey(warehouseId);
    return [baseKey, `${baseKey}:default`, `${baseKey}:include-zero`];
  }

  private getOnSiteCacheKey(customerWorksiteId: string) {
    return `inventory:on-site:${customerWorksiteId}`;
  }

  private async invalidateInventoryCache(params: {
    warehouseId?: string | null;
    customerWorksiteId?: string | null;
  }) {
    const keys: string[] = [];
    if (params.warehouseId) {
      keys.push(...this.getWarehouseCacheKeys(params.warehouseId));
    }
    if (params.customerWorksiteId) {
      const key = this.getOnSiteCacheKey(params.customerWorksiteId);
      keys.push(key);
    }
    await deleteInventoryCacheKeys(this.prisma, this.cacheManager, keys);
  }

  /** The caller of an enclosing transaction must invoke this only after commit. */
  async invalidateDocumentMovementCaches(warehouseIds: string[], customerWorksiteId: string | null) {
    await Promise.all([
      this.invalidateInventoryCache({ customerWorksiteId }),
      ...[...new Set(warehouseIds)].map((warehouseId) => this.invalidateInventoryCache({ warehouseId })),
    ]);
  }

  private runMovementTransaction<T>(
    execute: (tx: Prisma.TransactionClient) => Promise<T>,
    transaction?: Prisma.TransactionClient,
  ): Promise<T> {
    return transaction ? execute(transaction) : this.prisma.$transaction(execute, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  private async assertDocumentExists(
    documentId: string,
    prismaClient: Prisma.TransactionClient | PrismaService,
  ): Promise<DocumentType> {
    const document = await prismaClient.document.findUnique({
      where: { id: documentId },
      select: { id: true, type: true },
    });
    if (!document) {
      throw new NotFoundException('Document not found');
    }
    return document.type;
  }

  private async resolveLedgerContext(documentId: string | undefined, tx: Prisma.TransactionClient) {
    if (!documentId) return { refDocumentType: null, effectiveAt: new Date(), datePrecision: 'INSTANT' as const };
    const document = await tx.document.findUnique({
      where: { id: documentId },
      select: { type: true, docDate: true, notes: true },
    });
    if (!document) throw new NotFoundException('Document not found');
    return {
      refDocumentType: document.type,
      effectiveAt: document.docDate,
      datePrecision: getInventoryDatePrecision(document),
    };
  }

  private async lockAndAssertSerializedLocation(
    tx: Prisma.TransactionClient,
    assetIds: string[],
    effectiveAt: Date,
    expectedLocation: (assetId: string) =>
      | { type: 'WAREHOUSE'; id: string }
      | { type: 'WORKSITE'; id: string },
    datePrecision: InventoryDatePrecision = 'INSTANT',
  ) {
    const lowerBound = inventoryEffectiveLowerBound(effectiveAt, datePrecision);
    if (!assetIds.length) return lowerBound;
    let resolvedEffectiveAt = lowerBound;
    const sortedIds = [...assetIds].sort();
    await tx.$queryRaw(
      Prisma.sql`SELECT "id" FROM "Asset" WHERE "id" IN (${Prisma.join(sortedIds)}) ORDER BY "id" FOR UPDATE`,
    );
    const rows = await tx.stockLedger.findMany({
      where: { assetId: { in: sortedIds } },
      orderBy: [{ isOpeningBalance: 'asc' }, { effectiveAt: 'desc' }, { appendOrder: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        assetId: true,
        ownerWarehouseId: true,
        refDocumentId: true,
        refDocumentType: true,
        movementType: true,
        warehouseId: true,
        customerWorksiteId: true,
        effectiveAt: true,
        createdAt: true,
        appendOrder: true,
        isOpeningBalance: true,
        quantity: true,
      },
    });
    const latestByAsset = resolveLatestSerializedMovements(rows);
    for (const assetId of sortedIds) {
      const resolved = latestByAsset.get(assetId);
      const latest = resolved?.latest;
      if (!latest) {
        throw await buildAssetValidationError(tx, assetId, {
          code: 'ASSET_LOCATION_UNKNOWN', reason: 'NO_LOCATION',
        });
      }
      const candidate = latest.isOpeningBalance
        ? lowerBound
        : resolveSerializedEffectiveAt(effectiveAt, latest.effectiveAt, datePrecision);
      if (!candidate) {
        throw await buildAssetValidationError(tx, assetId, {
          code: 'RETROACTIVE_INVENTORY_MOVEMENT',
          reason: 'RETROACTIVE', latestMovement: latest, requestedEffectiveAt: effectiveAt,
        });
      }
      const expected = expectedLocation(assetId);
      const location = resolved!.locationMovement;
      if (!location) {
        throw await buildAssetValidationError(tx, assetId, {
          code: 'ASSET_LOCATION_AMBIGUOUS', reason: 'AMBIGUOUS_TRANSFER',
          expectedLocation: expected,
        });
      }
      const validWarehouse = expected.type === 'WAREHOUSE'
        && (location.movementType === MovementType.IN || location.movementType === MovementType.ADJUST)
        && Number(location.quantity) > 0
        && location.warehouseId === expected.id;
      const validWorksite = expected.type === 'WORKSITE'
        && (location.movementType === MovementType.OUT || location.movementType === MovementType.ON_SITE)
        && location.customerWorksiteId === expected.id;
      if (!validWarehouse && !validWorksite) {
        throw await buildAssetValidationError(tx, assetId, {
          code: 'ASSET_LOCATION_CONFLICT',
          reason: 'LOCATION_CONFLICT', expectedLocation: expected, latestMovement: location,
        });
      }
      if (candidate.getTime() > resolvedEffectiveAt.getTime()) {
        resolvedEffectiveAt = candidate;
      }
    }
    return resolvedEffectiveAt;
  }

  private async assertNoUnremittedAccessories(tx: Prisma.TransactionClient, assetIds: string[]) {
    if (!assetIds.length) return;
    const pending = await tx.accessoryBalance.findFirst({ where: { assetId: { in: assetIds }, customerWorksiteId: null, transitDocumentId: null, quantity: { gt: 0 }, accessory: { implementBridge: null } }, select: { id: true } });
    if (pending) throw new BadRequestException('El equipo tiene accesorios asignados en bodega. Inclúyelos en la remisión o devuélvelos a la bodega antes de despachar.');
  }

  private parseLedgerCursor(cursor: string) {
    const raw = cursor.trim();
    let payload: { effectiveAt?: string; createdAt?: string; id?: string; appendOrder?: number | null };

    try {
      if (raw.startsWith('{')) {
        payload = JSON.parse(raw);
      } else {
        payload = JSON.parse(Buffer.from(raw, 'base64').toString('utf-8'));
      }
    } catch {
      throw new BadRequestException('Invalid cursor');
    }

    const rawEffectiveAt = payload?.effectiveAt ?? payload?.createdAt;
    if (!rawEffectiveAt || !payload?.id) {
      throw new BadRequestException('Invalid cursor');
    }

    const effectiveAt = new Date(rawEffectiveAt);
    if (Number.isNaN(effectiveAt.getTime())) {
      throw new BadRequestException('Invalid cursor');
    }
    const hasAppendOrder = Object.prototype.hasOwnProperty.call(payload, 'appendOrder');
    if (hasAppendOrder && payload.appendOrder !== null
      && (!Number.isInteger(payload.appendOrder) || payload.appendOrder! < 1)) {
      throw new BadRequestException('Invalid cursor');
    }
    return { effectiveAt, id: String(payload.id), appendOrder: payload.appendOrder, hasAppendOrder };
  }

  private makeLedgerCursor(entry: { effectiveAt: Date; id: string; appendOrder?: number | null }, legacyOrder = false) {
    return Buffer.from(
      JSON.stringify({
        effectiveAt: entry.effectiveAt.toISOString(),
        ...(legacyOrder ? {} : { appendOrder: entry.appendOrder ?? null }),
        id: entry.id,
      }),
    ).toString('base64');
  }

  private formatOwnerWarehouseLabel(warehouse?: {
    name: string;
    ownerCompany?: { name: string } | null;
  }) {
    if (!warehouse) return null;
    const ownerName = warehouse.ownerCompany?.name?.trim();
    const warehouseName = warehouse.name?.trim();
    if (ownerName && warehouseName) return `${ownerName} | ${warehouseName}`;
    return warehouseName || ownerName || null;
  }

  private normalizeOperationItems(
    items: {
      skuId?: string;
      assetId?: string;
      quantity?: number;
      ownerWarehouseId: string;
    }[],
  ) {
    const bulkGroups = new Map<
      string,
      { skuId: string; ownerWarehouseId: string; quantity: number }
    >();
    const serialAssetIds = new Set<string>();
    const serialOwnerWarehouseByAsset = new Map<string, string>();

    items.forEach((item, index) => {
      const isBulk = !!item.skuId;
      const isSerial = !!item.assetId;

      if (isBulk === isSerial) {
        throw new BadRequestException(
          `Item ${index} must be BULK (skuId + quantity) or SERIAL (assetId)`,
        );
      }

      if (isBulk) {
        if (item.quantity == null || item.quantity <= 0) {
          throw new BadRequestException(`Item ${index} quantity must be > 0`);
        }

        const skuId = item.skuId as string;
        if (!item.ownerWarehouseId) {
          throw new BadRequestException(`Item ${index} ownerWarehouseId is required`);
        }
        const key = `${skuId}::${item.ownerWarehouseId}`;
        const current = bulkGroups.get(key);
        const quantity = (current?.quantity ?? 0) + item.quantity;
        bulkGroups.set(key, { skuId, ownerWarehouseId: item.ownerWarehouseId, quantity });
        return;
      }

      const assetId = item.assetId as string;
      if (serialAssetIds.has(assetId)) {
        throw new BadRequestException(`Item ${index} assetId is duplicated`);
      }
      serialAssetIds.add(assetId);
      if (!item.ownerWarehouseId) {
        throw new BadRequestException(`Item ${index} ownerWarehouseId is required`);
      }
      const existing = serialOwnerWarehouseByAsset.get(assetId);
      if (existing && existing !== item.ownerWarehouseId) {
        throw new BadRequestException(`Item ${index} assetId has conflicting ownerWarehouseId`);
      }
      serialOwnerWarehouseByAsset.set(assetId, item.ownerWarehouseId);
    });

    return {
      bulkGroups: [...bulkGroups.values()],
      serialAssetIds,
      serialOwnerWarehouseByAsset,
    };
  }

  async adjustInventory(payload: CreateInventoryAdjustDto, userId: string) {
    if (payload.documentId) {
      await this.assertDocumentExists(payload.documentId, this.prisma);
    }

    const ownerWarehouseIds = [
      ...new Set(payload.items.map((item) => item.ownerWarehouseId).filter(Boolean)),
    ];
    await this.assertOwnerWarehousesExist(ownerWarehouseIds);

    const serialAssetIds = [
      ...new Set(payload.items.filter((item) => item.assetId).map((item) => item.assetId as string)),
    ];
    const assets = serialAssetIds.length
      ? await this.prisma.asset.findMany({
          where: { id: { in: serialAssetIds }, active: true, deletedAt: null },
          select: { id: true, warehouseOwnerId: true },
        })
      : [];
    const assetOwnerById = new Map(
      assets.map((asset) => [asset.id, asset.warehouseOwnerId] as const),
    );

    const operations = payload.items.map((item, index) => {
      const isBulk = !!item.skuId;
      const isSerial = !!item.assetId;

      if (isBulk === isSerial) {
        throw new BadRequestException(
          `Item ${index} must be BULK (skuId + quantity) or SERIAL (assetId)`
        );
      }

      let quantity: number;

      if (isBulk) {
        if (item.quantity == null || item.quantity === 0) {
          throw new BadRequestException(`Item ${index} quantity must be != 0`);
        }

        quantity = item.quantity;
      } else {
        quantity = 1;
      }

      if (isSerial) {
        const assetOwnerWarehouseId = assetOwnerById.get(item.assetId as string);
        if (!assetOwnerWarehouseId) {
          throw new BadRequestException(`Item ${index} assetId not found`);
        }
        if (assetOwnerWarehouseId !== item.ownerWarehouseId) {
          throw new BadRequestException(
            `Item ${index} ownerWarehouseId does not match asset owner`,
          );
        }
      }

      const data = {
        movementType: MovementType.ADJUST,
        warehouseId: payload.warehouseId,
        customerWorksiteId: null,
        refDocumentId: payload.documentId ?? null,
        refDocumentType: null,
        skuId: isBulk ? item.skuId : null,
        assetId: isSerial ? item.assetId : null,
        ownerWarehouseId: item.ownerWarehouseId,
        quantity,
        createdBy: userId,
      } as const;

      return data;
    });

    const created = await this.prisma.$transaction(async (tx) => {
      await lockBulkStock(tx, operations.flatMap((data) => data.skuId ? [data.skuId] : []));
      return Promise.all(operations.map((data) => tx.stockLedger.create({ data })));
    });

    await this.invalidateInventoryCache({
      warehouseId: payload.warehouseId,
    });

    return {
      count: created.length,
      ids: created.map((entry) => entry.id),
    };
  }

  async createSerializedAsset(payload: CreateSerializedAssetDto, userId: string) {
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const assetFamily = await this.resolveAssetFamily(payload.family, SkuControlType.SERIAL, tx);
        this.assertBrandDiffersFromFamily(payload.asset.brand, assetFamily.name);
        const assetSubfamily = await this.resolveAssetSubfamily(
          payload.subfamily,
          assetFamily.id,
          tx,
          payload.sku.id,
        );
        const sku = await this.resolveSku(
          payload.sku,
          assetFamily.id,
          tx,
          assetSubfamily.id,
        );

      const ownerWarehouse = await tx.warehouse.findUnique({
        where: { id: payload.ownerWarehouseId },
        select: { id: true, name: true, type: true },
      });
      if (!ownerWarehouse) {
        throw new NotFoundException('Owner warehouse not found');
      }

      const providerPrice = await this.upsertProviderPriceIfProvided(
        payload.providerPrice,
        ownerWarehouse,
        sku.id,
        tx,
      );

      const currentWarehouse = await tx.warehouse.findUnique({
        where: { id: payload.warehouseCurrentId },
        select: { id: true },
      });
      if (!currentWarehouse) {
        throw new NotFoundException('Current warehouse not found');
      }

      const serialOrEngine = payload.asset.serialOrEngine?.trim();

      const requestedInternalNumber =
        payload.asset.internalNumber != null ? Number(payload.asset.internalNumber) : null;

      let internalNumber: number;
      if (requestedInternalNumber != null) {
        if (!Number.isInteger(requestedInternalNumber) || requestedInternalNumber <= 0) {
          throw new BadRequestException('internalNumber must be a positive integer');
        }

        const existingAsset = await tx.asset.findFirst({
          where: {
            warehouseOwnerId: payload.ownerWarehouseId,
            sku: { assetSubfamilyId: assetSubfamily.id },
            internalNumber: requestedInternalNumber,
          },
          select: { id: true },
        });
        if (existingAsset) {
          throw new BadRequestException('Consecutivo interno ya existe, intenta nuevamente');
        }

        const counter = await tx.assetInternalCounter.findUnique({
          where: {
            ownerWarehouseId_assetSubfamilyId: {
              ownerWarehouseId: payload.ownerWarehouseId,
              assetSubfamilyId: assetSubfamily.id,
            },
          },
          select: { id: true, nextNumber: true },
        });

        if (!counter) {
          await tx.assetInternalCounter.create({
            data: {
              ownerWarehouseId: payload.ownerWarehouseId,
              assetSubfamilyId: assetSubfamily.id,
              nextNumber: requestedInternalNumber + 1,
            },
          });
        } else if (counter.nextNumber <= requestedInternalNumber) {
          await tx.assetInternalCounter.update({
            where: { id: counter.id },
            data: { nextNumber: requestedInternalNumber + 1 },
          });
        }

        internalNumber = requestedInternalNumber;
      } else {
        const counter = await tx.assetInternalCounter.upsert({
          where: {
            ownerWarehouseId_assetSubfamilyId: {
              ownerWarehouseId: payload.ownerWarehouseId,
              assetSubfamilyId: assetSubfamily.id,
            },
          },
          create: {
            ownerWarehouseId: payload.ownerWarehouseId,
            assetSubfamilyId: assetSubfamily.id,
            nextNumber: 2,
          },
          update: {
            nextNumber: { increment: 1 },
          },
          select: { nextNumber: true },
        });
        internalNumber = counter.nextNumber - 1;
      }

      const asset = await tx.asset.create({
        data: {
          skuId: sku.id,
          publicCode: this.buildAssetPublicCode(
            assetFamily.code,
            assetSubfamily.code,
            payload.ownerWarehouseId,
            internalNumber,
          ),
          internalNumber,
          serialOrEngine: serialOrEngine || null,
          isImplement: payload.asset.isImplement ?? false,
          registrationNumber: payload.asset.registrationNumber?.trim().toUpperCase() || null,
          description: payload.asset.description ?? null,
          brand: payload.asset.brand ?? null,
          model: payload.asset.model ?? null,
          year: payload.asset.year ?? null,
          fuel: payload.asset.fuel ?? null,
          imageFileObjectId: payload.asset.imageFileObjectId ?? null,
          hourMeter: payload.asset.hourMeter ?? 0,
          warehouseOwnerId: payload.ownerWarehouseId,
          warehouseCurrentId: payload.warehouseCurrentId,
          active: payload.asset.active ?? true,
        },
        select: {
          id: true,
          internalNumber: true,
          skuId: true,
          isImplement: true,
          warehouseOwnerId: true,
          warehouseCurrentId: true,
        },
      });

      const ledger = await tx.stockLedger.create({
        data: {
          movementType: MovementType.ADJUST,
          warehouseId: payload.warehouseCurrentId,
          ownerWarehouseId: payload.ownerWarehouseId,
          customerWorksiteId: null,
          skuId: null,
          assetId: asset.id,
          quantity: 1,
          isOpeningBalance: true,
          createdBy: userId,
        },
        select: { id: true, movementType: true, quantity: true },
      });

      if (payload.asset.hourMeter !== undefined) {
        await tx.assetHourReading.create({
          data: {
            assetId: asset.id,
            hours: payload.asset.hourMeter,
            note: 'LECTURA INICIAL',
            recordedByUserId: userId,
          },
        });
      }

      if (payload.configuration) {
        if (!this.configurations) throw new InternalServerErrorException('El configurador no está disponible.');
        if (payload.configuration.version !== 0) throw new BadRequestException('Un equipo nuevo debe iniciar con versión de configuración cero.');
        await this.configurations.saveInTransaction(tx, { assetId: asset.id }, payload.configuration, userId);
      }
      return { asset, ledger, providerPrice };
      }, { timeout: 20000 });
      // The contextual accessory picker reloads this inventory immediately.
      await this.invalidateInventoryCache({ warehouseId: payload.warehouseCurrentId }).catch(() => {
        // Creation is already committed: a cache failure must not invite duplicate creation.
        new Logger(InventoryService.name).warn('Serialized asset created; inventory cache invalidation failed');
      });
      return result;
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2002') {
          const targets = Array.isArray(error.meta?.target)
            ? error.meta.target.map((value) => String(value))
            : [String(error.meta?.target ?? '')];

          if (targets.some((target) => target.includes('serialOrEngine'))) {
            throw new BadRequestException('Serial o motor ya existe');
          }
          if (targets.some((target) => target.includes('publicCode'))) {
            throw new BadRequestException('Código público del equipo ya existe');
          }
          if (targets.some((target) => target.includes('internalNumber'))) {
            throw new BadRequestException('Consecutivo interno ya existe, intenta nuevamente');
          }
          throw new BadRequestException('No se pudo crear el equipo por un valor duplicado');
        }
        if (error.code === 'P2003') {
          throw new BadRequestException('Referencia inválida en los datos enviados');
        }
        if (error.code === 'P2025') {
          throw new BadRequestException('Uno de los registros relacionados no existe');
        }
      }
      if (error instanceof Prisma.PrismaClientValidationError) {
        throw new BadRequestException('Datos inválidos para crear el equipo');
      }
      if (error instanceof Error) {
        throw new InternalServerErrorException(error.message);
      }
      throw new InternalServerErrorException('Error creando equipo');
    }
  }

  async addBulkAdjustment(payload: CreateBulkAdjustmentDto, userId: string) {
    const result = await this.prisma.$transaction(async (tx) => {
      const assetFamily = await this.resolveAssetFamily(payload.family, SkuControlType.BULK, tx);
      if (payload.family.kitSettings) await saveBulkKitSettings(tx, assetFamily.id, payload.family.kitSettings);
      const assetSubfamily = payload.subfamily
        ? await this.resolveAssetSubfamily(payload.subfamily, assetFamily.id, tx, payload.sku.id)
        : null;
      const sku = await this.resolveBulkSku(
        payload.sku,
        assetFamily.id,
        tx,
        assetSubfamily?.id,
      );

      const ownerWarehouse = await tx.warehouse.findUnique({
        where: { id: payload.ownerWarehouseId },
        select: { id: true, name: true, type: true },
      });
      if (!ownerWarehouse) {
        throw new NotFoundException('Owner warehouse not found');
      }

      const providerPrice = await this.upsertProviderPriceIfProvided(
        payload.providerPrice,
        ownerWarehouse,
        sku.id,
        tx,
      );

      const warehouse = await tx.warehouse.findUnique({
        where: { id: payload.warehouseId },
        select: { id: true },
      });
      if (!warehouse) {
        throw new NotFoundException('Warehouse not found');
      }

      // A provider's first catalogue quantity is opening stock. Later adjustments
      // remain dated movements and must continue to protect historical balances.
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "Sku" WHERE "id" = ${sku.id} FOR UPDATE`);
      const existingStock = await tx.stockLedger.findFirst({
        where: { skuId: sku.id, ownerWarehouseId: payload.ownerWarehouseId },
        select: { id: true },
      });
      const ledger = await tx.stockLedger.create({
        data: {
          movementType: MovementType.ADJUST,
          warehouseId: payload.warehouseId,
          ownerWarehouseId: payload.ownerWarehouseId,
          customerWorksiteId: null,
          skuId: sku.id,
          assetId: null,
          quantity: payload.quantity,
          isOpeningBalance: ownerWarehouse.type === 'ALLY'
            && payload.warehouseId === payload.ownerWarehouseId
            && payload.quantity > 0 && !existingStock,
          createdBy: userId,
        },
        select: { id: true, movementType: true, quantity: true },
      });

      return {
        sku: { id: sku.id, assetFamilyId: assetFamily.id },
        family: payload.family.kitSettings ? await tx.assetFamily.findUnique({
          where: { id: assetFamily.id },
          select: { id: true, bulkKitsEnabled: true, bulkKitPrefix: true, bulkKitSettingsVersion: true },
        }) : undefined,
        ledger,
        providerPrice,
      };
    });

    await this.invalidateInventoryCache({ warehouseId: payload.warehouseId });
    return result;
  }

  async deleteBulkStock(payload: DeleteBulkStockDto, userId: string) {
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { id: true, active: true, passwordHash: true, role: true },
      });
      if (!user || !user.active || user.role !== Role.OFFICE) {
        throw new UnauthorizedException('No autorizado');
      }

      const passwordMatches = await bcrypt.compare(payload.password, user.passwordHash);
      if (!passwordMatches) {
        throw new UnauthorizedException('Credenciales inválidas');
      }

      const sku = await tx.sku.findUnique({
        where: { id: payload.skuId },
        select: {
          id: true,
          assetFamilyId: true,
          assetFamily: { select: { controlType: true } },
        },
      });
      if (!sku) {
        throw new NotFoundException('SKU no encontrado');
      }
      if (sku.assetFamily.controlType !== SkuControlType.BULK) {
        throw new BadRequestException('El SKU debe ser de stock por cantidad');
      }

      const [ownerWarehouse, warehouse] = await Promise.all([
        tx.warehouse.findUnique({ where: { id: payload.ownerWarehouseId }, select: { id: true } }),
        tx.warehouse.findUnique({ where: { id: payload.warehouseId }, select: { id: true } }),
      ]);
      if (!ownerWarehouse) {
        throw new NotFoundException('Bodega dueña no encontrada');
      }
      if (!warehouse) {
        throw new NotFoundException('Bodega no encontrada');
      }

      await lockBulkStock(tx, [payload.skuId]);
      const currentRows = await tx.stockLedger.groupBy({
        by: ['skuId'],
        where: {
          ...physicalWarehouseLedgerWhere(payload.warehouseId),
          skuId: payload.skuId,
          ownerWarehouseId: payload.ownerWarehouseId,
        },
        _sum: { quantity: true },
      });
      const available = Number(currentRows[0]?._sum.quantity ?? 0);
      if (available < payload.quantity) {
        throw new BadRequestException(`Stock insuficiente. Disponible: ${available}`);
      }

      const ledger = await tx.stockLedger.create({
        data: {
          movementType: MovementType.ADJUST,
          warehouseId: payload.warehouseId,
          ownerWarehouseId: payload.ownerWarehouseId,
          customerWorksiteId: null,
          skuId: payload.skuId,
          assetId: null,
          quantity: -payload.quantity,
          createdBy: userId,
        },
        select: { id: true, movementType: true, quantity: true },
      });

      await this.invalidateInventoryCache({
        warehouseId: payload.warehouseId,
      });

      return {
        sku: { id: sku.id, assetFamilyId: sku.assetFamilyId },
        ledger,
      };
    });
  }

  async archiveBulkSku(payload: ArchiveBulkSkuDto, userId: string) {
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { id: true, active: true, passwordHash: true, role: true },
      });
      if (!user || !user.active || user.role !== Role.ADMIN) {
        throw new UnauthorizedException('No autorizado');
      }

      const passwordMatches = await bcrypt.compare(payload.password, user.passwordHash);
      if (!passwordMatches) {
        throw new UnauthorizedException('Credenciales inválidas');
      }

      const sku = await tx.sku.findUnique({
        where: { id: payload.skuId },
        select: {
          id: true,
          name: true,
          active: true,
          assetFamily: { select: { controlType: true } },
        },
      });
      if (!sku) {
        throw new NotFoundException('SKU no encontrado');
      }
      if (sku.assetFamily.controlType !== SkuControlType.BULK) {
        throw new BadRequestException('El SKU debe ser de stock por cantidad');
      }

      await lockBulkStock(tx, [payload.skuId]);
      const stockRows = await tx.stockLedger.groupBy({
        by: ['warehouseId', 'ownerWarehouseId'],
        where: {
          skuId: payload.skuId,
          warehouseId: { not: null },
        },
        _sum: { quantity: true },
      });

      const adjustments = stockRows
        .map((row) => ({
          warehouseId: row.warehouseId,
          ownerWarehouseId: row.ownerWarehouseId,
          quantity: Number(row._sum.quantity ?? 0),
        }))
        .filter((row): row is { warehouseId: string; ownerWarehouseId: string; quantity: number } =>
          Boolean(row.warehouseId) && row.quantity !== 0,
        );

      if (adjustments.length) {
        await tx.stockLedger.createMany({
          data: adjustments.map((row) => ({
            movementType: MovementType.ADJUST,
            warehouseId: row.warehouseId,
            ownerWarehouseId: row.ownerWarehouseId,
            customerWorksiteId: null,
            skuId: payload.skuId,
            assetId: null,
            quantity: -row.quantity,
            createdBy: userId,
          })),
        });
      }

      const archivedSku = await tx.sku.update({
        where: { id: payload.skuId },
        data: { active: false },
        select: { id: true, name: true, active: true },
      });

      await Promise.all([
        ...new Set(adjustments.map((row) => row.warehouseId)),
      ].map((warehouseId) => this.invalidateInventoryCache({ warehouseId })));

      return {
        sku: archivedSku,
        adjustments: adjustments.map((row) => ({
          warehouseId: row.warehouseId,
          ownerWarehouseId: row.ownerWarehouseId,
          quantity: -row.quantity,
        })),
      };
    });
  }

  async addBulkStock(payload: CreateBulkStockDto, userId: string) {
    return this.prisma.$transaction(async (tx) => {
      const sku = await tx.sku.findUnique({
        where: { id: payload.skuId },
        select: {
          id: true,
          assetFamily: { select: { controlType: true } },
        },
      });

      if (!sku) {
        throw new NotFoundException('Sku not found');
      }

      if (sku.assetFamily.controlType !== 'BULK') {
        throw new BadRequestException('Sku must be BULK');
      }

      const warehouseOwner = await tx.warehouse.findUnique({
        where: { id: payload.ownerWarehouseId },
        select: { id: true, type: true },
      });
      if (!warehouseOwner) {
        throw new NotFoundException('Owner warehouse not found');
      }

      const warehouse = await tx.warehouse.findUnique({
        where: { id: payload.warehouseId },
        select: { id: true },
      });
      if (!warehouse) {
        throw new NotFoundException('Warehouse not found');
      }

      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "Sku" WHERE "id" = ${sku.id} FOR UPDATE`);
      const existingStock = await tx.stockLedger.findFirst({
        where: { skuId: sku.id, ownerWarehouseId: payload.ownerWarehouseId },
        select: { id: true },
      });
      const ledger = await tx.stockLedger.create({
        data: {
          movementType: MovementType.ADJUST,
          warehouseId: payload.warehouseId,
          ownerWarehouseId: payload.ownerWarehouseId,
          customerWorksiteId: null,
          skuId: payload.skuId,
          assetId: null,
          quantity: payload.quantity,
          isOpeningBalance: warehouseOwner.type === 'ALLY'
            && payload.warehouseId === payload.ownerWarehouseId
            && payload.quantity > 0 && !existingStock,
          createdBy: userId,
        },
        select: { id: true },
      });

      return { ledgerId: ledger.id };
    });
  }

  async moveOut(payload: CreateInventoryOutDto, userId: string, transaction?: Prisma.TransactionClient) {
    const result = await this.runMovementTransaction(async (tx) => {
      const { refDocumentType, effectiveAt: documentEffectiveAt, datePrecision } = await this.resolveLedgerContext(payload.documentId, tx);

      const warehouse = await tx.warehouse.findUnique({
        where: { id: payload.warehouseId },
        select: { id: true },
      });
      if (!warehouse) {
        throw new NotFoundException('Warehouse not found');
      }

      const customerWorksite = await tx.customerWorksite.findUnique({
        where: { id: payload.customerWorksiteId },
        select: { id: true },
      });
      if (!customerWorksite) {
        throw new NotFoundException('Customer worksite not found');
      }

      const { bulkGroups, serialAssetIds, serialOwnerWarehouseByAsset } =
        this.normalizeOperationItems(payload.items);
      const ownerWarehouseIds = [
        ...new Set(payload.items.map((item) => item.ownerWarehouseId).filter(Boolean)),
      ];
      await this.assertOwnerWarehousesExist(ownerWarehouseIds, transaction);

      const bulkSkuIds = [...new Set(bulkGroups.map((group) => group.skuId))];
      const serialIds = [...serialAssetIds.values()];

      await lockBulkStock(tx, bulkSkuIds);
      const effectiveAt = await this.lockAndAssertSerializedLocation(
        tx,
        serialIds,
        documentEffectiveAt,
        () => ({ type: 'WAREHOUSE', id: payload.warehouseId }),
        datePrecision,
      );
      await this.assertNoUnremittedAccessories(tx, serialIds);

      if (bulkSkuIds.length) {
        const bulkRows = await tx.stockLedger.groupBy({
          by: ['skuId', 'ownerWarehouseId'],
          where: {
            ...physicalWarehouseLedgerWhere(payload.warehouseId),
            skuId: { in: bulkSkuIds },
          },
          _sum: { quantity: true },
        });
        const availableByGroup = new Map(
          bulkRows.map((row) => {
            const ownerWarehouseId = row.ownerWarehouseId ?? null;
            const key = `${row.skuId as string}::${ownerWarehouseId ?? 'null'}`;
            return [key, Number(row._sum.quantity ?? 0)] as const;
          }),
        );

        // Direct worksite allocations have no physical OUT row. Match the
        // warehouse inventory projection by subtracting these allocations.
        // Only this warehouse's owned stock contributes ON_SITE deductions.
        const onSiteRows = await tx.stockLedger.groupBy({
          by: ['skuId', 'ownerWarehouseId'],
          where: {
            ownerWarehouseId: payload.warehouseId,
            movementType: MovementType.ON_SITE,
            skuId: { in: bulkSkuIds },
          },
          _sum: { quantity: true },
        });
        for (const row of onSiteRows) {
          const key = `${row.skuId}::${row.ownerWarehouseId}`;
          availableByGroup.set(key,
            (availableByGroup.get(key) ?? 0) - Number(row._sum.quantity ?? 0));
        }

        const shortages = bulkGroups.flatMap((group) => {
          const key = `${group.skuId}::${group.ownerWarehouseId ?? 'null'}`;
          const available = availableByGroup.get(key) ?? 0;
          if (available >= group.quantity) return [];
          return [{
            skuId: group.skuId,
            ownerWarehouseId: group.ownerWarehouseId,
            warehouseId: payload.warehouseId,
            requestedQuantity: group.quantity,
            availableQuantity: available,
            missingQuantity: group.quantity - available,
            existsInWarehouse: availableByGroup.has(key),
          }];
        });
        if (shortages.length) this.throwInsufficientStock(shortages);
      }

      if (serialIds.length) {
        const serialRows = await tx.stockLedger.groupBy({
          by: ['assetId'],
          where: {
            ...physicalWarehouseLedgerWhere(payload.warehouseId),
            assetId: { in: serialIds },
          },
          _sum: { quantity: true },
        });
        const onSiteRows = await tx.stockLedger.groupBy({
          by: ['assetId'],
          where: {
            ownerWarehouseId: payload.warehouseId,
            movementType: MovementType.ON_SITE,
            assetId: { in: serialIds },
          },
          _sum: { quantity: true },
        });
        const availableByAsset = buildSerializedWarehouseAvailability(serialRows, onSiteRows);

        for (const assetId of serialIds) {
          const available = availableByAsset.get(assetId) ?? 0;
          if (!isSerializedAvailable(available)) {
            throw await buildAssetValidationError(tx, assetId, {
              code: 'ASSET_NOT_IN_WAREHOUSE', reason: 'NOT_IN_WAREHOUSE',
              expectedLocation: { type: 'WAREHOUSE', id: payload.warehouseId },
            });
          }
        }
      }

      const assets = serialIds.length
        ? await tx.asset.findMany({
            where: { id: { in: serialIds }, active: true, deletedAt: null },
            select: { id: true, warehouseOwnerId: true, isDamaged: true, internalNumber: true, sku: { select: { name: true } } },
          })
        : [];
      const damagedAsset = assets.find((asset) => asset.isDamaged);
      if (damagedAsset) {
        throw new BadRequestException(`No se puede despachar ${damagedAsset.sku.name} #${damagedAsset.internalNumber}: está averiado.`);
      }
      const ownerWarehouseByAsset = new Map(
        assets.map((asset) => [asset.id, asset.warehouseOwnerId] as const),
      );
      for (const assetId of serialIds) {
        const expectedOwnerWarehouseId = serialOwnerWarehouseByAsset.get(assetId);
        const assetOwnerWarehouseId = ownerWarehouseByAsset.get(assetId);
        if (!assetOwnerWarehouseId) {
          throw await buildAssetValidationError(tx, assetId, {
            code: 'ASSET_NOT_FOUND', reason: 'NOT_FOUND',
          });
        }
        if (expectedOwnerWarehouseId !== assetOwnerWarehouseId) {
          throw await buildAssetValidationError(tx, assetId, {
            code: 'ASSET_OWNER_MISMATCH', reason: 'OWNER_MISMATCH',
          });
        }
      }

      // Drafts can predate stock entered by office. Dispatch bulk stock against
      // the current balance checked under the SKU lock above; effectiveAt keeps
      // the document's date for traceability, not a historical stock reservation.
      const ledgerOps = [
        ...bulkGroups.map((group) =>
          tx.stockLedger.create({
            data: {
              movementType: MovementType.OUT,
              warehouseId: payload.warehouseId,
              customerWorksiteId: payload.customerWorksiteId,
              refDocumentId: payload.documentId ?? null,
              refDocumentType,
              skuId: group.skuId,
              assetId: null,
              ownerWarehouseId: group.ownerWarehouseId,
              quantity: -group.quantity,
              effectiveAt,
              createdBy: userId,
            },
          }),
        ),
        ...serialIds.map((assetId) => {
          const ownerWarehouseId = ownerWarehouseByAsset.get(assetId);
          if (!ownerWarehouseId) {
            throw new BadRequestException({
              code: 'ASSET_OWNER_NOT_FOUND', assetId,
              message: 'No se encontró la bodega propietaria del equipo seleccionado. Revisa su registro antes de continuar.',
            });
          }
          return tx.stockLedger.create({
            data: {
              movementType: MovementType.OUT,
              warehouseId: payload.warehouseId,
              customerWorksiteId: payload.customerWorksiteId,
              refDocumentId: payload.documentId ?? null,
              refDocumentType,
              skuId: null,
              assetId,
              ownerWarehouseId,
              quantity: -1,
              effectiveAt,
              createdBy: userId,
            },
          });
        }),
      ];

      const assetUpdates = serialIds.map((assetId) =>
        tx.asset.update({
          where: { id: assetId },
          data: { warehouseCurrentId: null },
        }),
      );

      const created = await Promise.all(ledgerOps);
      if (assetUpdates.length) {
        await Promise.all(assetUpdates);
      }

      return {
        count: created.length,
        ids: created.map((entry) => entry.id),
      };
    }, transaction);

    if (!transaction) await this.invalidateInventoryCache({
      warehouseId: payload.warehouseId,
      customerWorksiteId: payload.customerWorksiteId,
    });

    return result;
  }

  async moveOnSite(payload: CreateInventoryOnSiteDto, userId: string, transaction?: Prisma.TransactionClient) {
    const ownerWarehouseIds = [
      ...new Set(payload.items.map((item) => item.ownerWarehouseId).filter(Boolean)),
    ];
    const created = await this.runMovementTransaction(async (tx) => {
      const { refDocumentType, effectiveAt: documentEffectiveAt, datePrecision } = await this.resolveLedgerContext(payload.documentId, tx);

      const customerWorksite = await tx.customerWorksite.findUnique({
        where: { id: payload.customerWorksiteId },
        select: { id: true },
      });
      if (!customerWorksite) {
        throw new NotFoundException('Customer worksite not found');
      }

      const { bulkGroups, serialAssetIds, serialOwnerWarehouseByAsset } =
        this.normalizeOperationItems(payload.items);
      await this.assertOwnerWarehousesExist(ownerWarehouseIds, transaction);
      const serialIds = [...serialAssetIds.values()];
      await lockBulkStock(tx, bulkGroups.map((group) => group.skuId));

      const bulkSkuIds = [...new Set(bulkGroups.map((group) => group.skuId))];
      if (bulkSkuIds.length) {
        const warehouseRows = await tx.stockLedger.groupBy({
          by: ['skuId', 'ownerWarehouseId', 'warehouseId'],
          where: {
            warehouseId: { in: ownerWarehouseIds },
            customerWorksiteId: null,
            skuId: { in: bulkSkuIds },
          },
          _sum: { quantity: true },
        });

        const onSiteRows = await tx.stockLedger.groupBy({
          by: ['skuId', 'ownerWarehouseId'],
          where: {
            ownerWarehouseId: { in: ownerWarehouseIds },
            movementType: MovementType.ON_SITE,
            skuId: { in: bulkSkuIds },
          },
          _sum: { quantity: true },
        });
        const returnedRows = await tx.stockLedger.groupBy({
          by: ['skuId', 'ownerWarehouseId'],
          where: {
            ownerWarehouseId: { in: ownerWarehouseIds },
            movementType: { in: [MovementType.IN, MovementType.TRANSIT] },
            worksiteTransferId: null,
            customerWorksiteId: { not: null },
            skuId: { in: bulkSkuIds },
          },
          _sum: { quantity: true },
        });

        const availableByGroup = new Map<string, number>();
        const existingWarehouseKeys = new Set<string>();
        warehouseRows.forEach((row) => {
          if (!row.skuId || !row.ownerWarehouseId || !row.warehouseId) return;
          if (row.ownerWarehouseId !== row.warehouseId) return;
          const key = `${row.skuId}::${row.ownerWarehouseId}`;
          existingWarehouseKeys.add(key);
          availableByGroup.set(key, Number(row._sum.quantity ?? 0));
        });
        onSiteRows.forEach((row) => {
          if (!row.skuId || !row.ownerWarehouseId) return;
          const key = `${row.skuId}::${row.ownerWarehouseId}`;
          const current = availableByGroup.get(key) ?? 0;
          availableByGroup.set(key, current - Number(row._sum.quantity ?? 0));
        });
        returnedRows.forEach((row) => {
          if (!row.skuId || !row.ownerWarehouseId) return;
          const key = `${row.skuId}::${row.ownerWarehouseId}`;
          const current = availableByGroup.get(key) ?? 0;
          availableByGroup.set(key, current + Number(row._sum.quantity ?? 0));
        });

        const shortages = bulkGroups.flatMap((group) => {
          const key = `${group.skuId}::${group.ownerWarehouseId}`;
          const available = availableByGroup.get(key) ?? 0;
          if (available >= group.quantity) return [];
          return [{
            skuId: group.skuId,
            ownerWarehouseId: group.ownerWarehouseId,
            warehouseId: group.ownerWarehouseId,
            requestedQuantity: group.quantity,
            availableQuantity: available,
            missingQuantity: group.quantity - available,
            existsInWarehouse: existingWarehouseKeys.has(key),
          }];
        });
        if (shortages.length) this.throwInsufficientStock(shortages);
      }

      const assets = serialIds.length
        ? await tx.asset.findMany({
            where: { id: { in: serialIds }, active: true, deletedAt: null },
            select: { id: true, warehouseOwnerId: true, isDamaged: true, internalNumber: true, sku: { select: { name: true } } },
          })
        : [];
      const damagedAsset = assets.find((asset) => asset.isDamaged);
      if (damagedAsset) {
        throw new BadRequestException(`No se puede despachar ${damagedAsset.sku.name} #${damagedAsset.internalNumber}: está averiado.`);
      }
      const ownerWarehouseByAsset = new Map(
        assets.map((asset) => [asset.id, asset.warehouseOwnerId] as const),
      );
      for (const assetId of serialIds) {
        const expectedOwnerWarehouseId = serialOwnerWarehouseByAsset.get(assetId);
        const assetOwnerWarehouseId = ownerWarehouseByAsset.get(assetId);
        if (!assetOwnerWarehouseId) {
          throw await buildAssetValidationError(tx, assetId, {
            code: 'ASSET_NOT_FOUND', reason: 'NOT_FOUND',
          });
        }
        if (expectedOwnerWarehouseId !== assetOwnerWarehouseId) {
          throw await buildAssetValidationError(tx, assetId, {
            code: 'ASSET_OWNER_MISMATCH', reason: 'OWNER_MISMATCH',
          });
        }
      }

      const effectiveAt = await this.lockAndAssertSerializedLocation(
        tx,
        serialIds,
        documentEffectiveAt,
        (assetId) => ({ type: 'WAREHOUSE', id: ownerWarehouseByAsset.get(assetId) ?? '' }),
        datePrecision,
      );
      await this.assertNoUnremittedAccessories(tx, serialIds);

      if (serialIds.length) {
        const warehouseRows = await tx.stockLedger.groupBy({
          by: ['assetId'],
          where: {
            warehouseId: { in: ownerWarehouseIds },
            assetId: { in: serialIds },
          },
          _sum: { quantity: true },
        });
        const onSiteRows = await tx.stockLedger.groupBy({
          by: ['assetId', 'ownerWarehouseId'],
          where: {
            ownerWarehouseId: { in: ownerWarehouseIds },
            movementType: MovementType.ON_SITE,
            assetId: { in: serialIds },
          },
          _sum: { quantity: true },
        });
        const availableByAsset = buildSerializedWarehouseAvailability(warehouseRows, onSiteRows);

        for (const assetId of serialIds) {
          const available = availableByAsset.get(assetId) ?? 0;
          if (!isSerializedAvailable(available)) {
            throw await buildAssetValidationError(tx, assetId, {
              code: 'ASSET_NOT_IN_OWNER_WAREHOUSE', reason: 'NOT_IN_OWNER_WAREHOUSE',
              expectedLocation: { type: 'WAREHOUSE', id: ownerWarehouseByAsset.get(assetId)! },
            });
          }
        }
      }

      // Direct owner dispatches use the same current-stock rule as moveOut.
      // Keep the documentary date even when office registered stock afterwards.
      const ledgerOps = [
        ...bulkGroups.map((group) =>
          tx.stockLedger.create({
            data: {
              movementType: MovementType.ON_SITE,
              warehouseId: null,
              ownerWarehouseId: group.ownerWarehouseId,
              customerWorksiteId: payload.customerWorksiteId,
              refDocumentId: payload.documentId ?? null,
              refDocumentType,
              skuId: group.skuId,
              assetId: null,
              quantity: group.quantity,
              effectiveAt,
              createdBy: userId,
            },
          }),
        ),
        ...serialIds.map((assetId) => {
          const ownerWarehouseId = ownerWarehouseByAsset.get(assetId);
          if (!ownerWarehouseId) {
            throw new BadRequestException({
              code: 'ASSET_OWNER_NOT_FOUND', assetId,
              message: 'No se encontró la bodega propietaria del equipo seleccionado. Revisa su registro antes de continuar.',
            });
          }
          return tx.stockLedger.create({
            data: {
              movementType: MovementType.ON_SITE,
              warehouseId: null,
              ownerWarehouseId,
              customerWorksiteId: payload.customerWorksiteId,
              refDocumentId: payload.documentId ?? null,
              refDocumentType,
              skuId: null,
              assetId,
              quantity: 1,
              effectiveAt,
              createdBy: userId,
            },
          });
        }),
      ];

      const assetUpdates = serialIds.map((assetId) =>
        tx.asset.update({
          where: { id: assetId },
          data: { warehouseCurrentId: null },
        }),
      );

      const createdLedger = await Promise.all(ledgerOps);
      if (assetUpdates.length) {
        await Promise.all(assetUpdates);
      }

      return createdLedger;
    }, transaction);

    if (!transaction) await this.invalidateDocumentMovementCaches(ownerWarehouseIds, payload.customerWorksiteId);

    return {
      count: created.length,
      ids: created.map((entry) => entry.id),
    };
  }

  async moveReturnTransit(payload: CreateInventoryTransitDto, userId: string, transaction?: Prisma.TransactionClient) {
    const result = await this.runMovementTransaction(async (tx) => {
      const document = await tx.document.findUnique({
        where: { id: payload.documentId },
        select: { id: true, type: true, customerWorksiteId: true, docDate: true, notes: true },
      });
      if (!document || document.type !== DocumentType.RETURN) {
        throw new BadRequestException('El documento debe ser una devolución');
      }
      if (document.customerWorksiteId !== payload.customerWorksiteId) {
        throw new BadRequestException('La obra no coincide con la devolución');
      }

      const { bulkGroups, serialAssetIds, serialOwnerWarehouseByAsset } =
        this.normalizeOperationItems(payload.items);
      const ownerWarehouseIds = [...new Set(payload.items.map((item) => item.ownerWarehouseId))];
      const providers = await tx.warehouse.findMany({
        where: { id: { in: ownerWarehouseIds }, type: 'ALLY', active: true },
        select: { id: true },
      });
      if (providers.length !== ownerWarehouseIds.length) {
        throw new BadRequestException('Todos los ítems en tránsito deben pertenecer a proveedores activos');
      }

      const bulkSkuIds = [...new Set(bulkGroups.map((item) => item.skuId))];
      const serialIds = [...serialAssetIds.values()];
      await lockBulkStock(tx, bulkSkuIds);
      const effectiveAt = await this.lockAndAssertSerializedLocation(
        tx,
        serialIds,
        document.docDate,
        () => ({ type: 'WORKSITE', id: payload.customerWorksiteId }),
        getInventoryDatePrecision(document),
      );
      const sourceRows = await tx.stockLedger.groupBy({
        by: ['skuId', 'assetId', 'ownerWarehouseId', 'movementType'],
        where: {
          customerWorksiteId: payload.customerWorksiteId,
          movementType: { in: [...WORKSITE_BALANCE_MOVEMENT_TYPES] },
          OR: [
            ...(bulkSkuIds.length ? [{ skuId: { in: bulkSkuIds } }] : []),
            ...(serialIds.length ? [{ assetId: { in: serialIds } }] : []),
          ],
        },
        _sum: { quantity: true },
      });
      const keyOf = (row: { skuId: string | null; assetId: string | null; ownerWarehouseId: string }) =>
        `${row.skuId ?? ''}:${row.assetId ?? ''}:${row.ownerWarehouseId}`;
      const available = new Map<string, number>();
      sourceRows.forEach((row) => {
        const key = keyOf(row);
        const delta = getWorksiteQuantityDelta(
          row.movementType,
          Number(row._sum.quantity ?? 0),
        );
        available.set(key, (available.get(key) ?? 0) + delta);
      });

      bulkGroups.forEach((item) => {
        const key = `${item.skuId}::${item.ownerWarehouseId}`;
        if ((available.get(key) ?? 0) < item.quantity) {
          throw new BadRequestException(`Inventario insuficiente en obra para ${item.skuId}`);
        }
      });

      const assets = serialIds.length
        ? await tx.asset.findMany({ where: { id: { in: serialIds }, active: true, deletedAt: null }, select: { id: true, warehouseOwnerId: true } })
        : [];
      const assetOwner = new Map(assets.map((asset) => [asset.id, asset.warehouseOwnerId]));
      for (const assetId of serialIds) {
        const ownerId = serialOwnerWarehouseByAsset.get(assetId);
        if (!ownerId || assetOwner.get(assetId) !== ownerId || (available.get(`:${assetId}:${ownerId}`) ?? 0) < 1) {
          throw await buildAssetValidationError(tx, assetId, {
            code: 'ASSET_NOT_ON_SITE', reason: 'NOT_ON_SITE',
            expectedLocation: { type: 'WORKSITE', id: payload.customerWorksiteId },
          });
        }
      }

      await assertBulkSourceTimeline(tx, 'WORKSITE', bulkGroups.map(group => ({
        ...group, locationId: payload.customerWorksiteId,
      })), effectiveAt);
      const created = await Promise.all([
        ...bulkGroups.map((item) => tx.stockLedger.create({ data: {
          movementType: MovementType.TRANSIT, warehouseId: null,
          customerWorksiteId: payload.customerWorksiteId, refDocumentId: payload.documentId,
          refDocumentType: DocumentType.RETURN, skuId: item.skuId, assetId: null,
          ownerWarehouseId: item.ownerWarehouseId, quantity: item.quantity,
          effectiveAt, createdBy: userId,
        }})),
        ...serialIds.map((assetId) => tx.stockLedger.create({ data: {
          movementType: MovementType.TRANSIT, warehouseId: null,
          customerWorksiteId: payload.customerWorksiteId, refDocumentId: payload.documentId,
          refDocumentType: DocumentType.RETURN, skuId: null, assetId,
          ownerWarehouseId: assetOwner.get(assetId)!, quantity: 1,
          effectiveAt, createdBy: userId,
        }})),
      ]);
      if (serialIds.length) {
        await tx.asset.updateMany({ where: { id: { in: serialIds } }, data: { warehouseCurrentId: null } });
      }
      await assertReturnHistory(tx, payload.customerWorksiteId, payload.documentId);
      return { count: created.length, ids: created.map((row) => row.id) };
    }, transaction);
    if (!transaction) await this.invalidateInventoryCache({ customerWorksiteId: payload.customerWorksiteId });
    return result;
  }

  async moveIn(payload: CreateInventoryInDto, userId: string, transaction?: Prisma.TransactionClient) {
    const result = await this.runMovementTransaction(async (tx) => {
      const { refDocumentType, effectiveAt: documentEffectiveAt, datePrecision } = await this.resolveLedgerContext(payload.documentId, tx);

      const warehouse = await tx.warehouse.findUnique({
        where: { id: payload.warehouseId },
        select: { id: true },
      });
      if (!warehouse) {
        throw new NotFoundException('Warehouse not found');
      }

      const customerWorksite = await tx.customerWorksite.findUnique({
        where: { id: payload.customerWorksiteId },
        select: { id: true },
      });
      if (!customerWorksite) {
        throw new NotFoundException('Customer worksite not found');
      }

      const { bulkGroups, serialAssetIds, serialOwnerWarehouseByAsset } =
        this.normalizeOperationItems(payload.items);
      const ownerWarehouseIds = [
        ...new Set(payload.items.map((item) => item.ownerWarehouseId).filter(Boolean)),
      ];
      await this.assertOwnerWarehousesExist(ownerWarehouseIds, transaction);
      const bulkSkuIds = [...new Set(bulkGroups.map((group) => group.skuId))];
      const serialIds = [...serialAssetIds.values()];
      await lockBulkStock(tx, bulkSkuIds);
      const effectiveAt = await this.lockAndAssertSerializedLocation(
        tx,
        serialIds,
        documentEffectiveAt,
        () => ({ type: 'WORKSITE', id: payload.customerWorksiteId }),
        datePrecision,
      );

      if (bulkSkuIds.length) {
        const movementRows = await tx.stockLedger.groupBy({
          by: ['skuId', 'ownerWarehouseId', 'movementType'],
          where: {
            customerWorksiteId: payload.customerWorksiteId,
            movementType: { in: [...WORKSITE_BALANCE_MOVEMENT_TYPES] },
            skuId: { in: bulkSkuIds },
          },
          _sum: { quantity: true },
        });
        const availableByGroup = new Map<string, number>();
        movementRows.forEach((row) => {
          const ownerWarehouseId = row.ownerWarehouseId ?? null;
          const key = `${row.skuId as string}::${ownerWarehouseId ?? 'null'}`;
          const delta = getWorksiteQuantityDelta(
            row.movementType,
            Number(row._sum.quantity ?? 0),
          );
          availableByGroup.set(key, (availableByGroup.get(key) ?? 0) + delta);
        });

        bulkGroups.forEach((group) => {
          const key = `${group.skuId}::${group.ownerWarehouseId ?? 'null'}`;
          const net = availableByGroup.get(key) ?? 0;
          if (net < group.quantity) {
            throw new BadRequestException(
              `Insufficient on-site stock for skuId ${group.skuId} at customer worksite`,
            );
          }
        });
      }

      if (serialIds.length) {
        const movementRows = await tx.stockLedger.groupBy({
          by: ['assetId', 'movementType'],
          where: {
            customerWorksiteId: payload.customerWorksiteId,
            movementType: { in: [...WORKSITE_BALANCE_MOVEMENT_TYPES] },
            assetId: { in: serialIds },
          },
          _sum: { quantity: true },
        });
        const availableByAsset = new Map<string, number>();
        movementRows.forEach((row) => {
          const assetId = row.assetId as string;
          const delta = getWorksiteQuantityDelta(
            row.movementType,
            Number(row._sum.quantity ?? 0),
          );
          availableByAsset.set(assetId, (availableByAsset.get(assetId) ?? 0) + delta);
        });

        for (const assetId of serialIds) {
          const net = availableByAsset.get(assetId) ?? 0;
          if (net <= 0) {
            throw await buildAssetValidationError(tx, assetId, {
              code: 'ASSET_NOT_ON_SITE', reason: 'NOT_ON_SITE',
              expectedLocation: { type: 'WORKSITE', id: payload.customerWorksiteId },
            });
          }
        }
      }

      const assets = serialIds.length
        ? await tx.asset.findMany({
            where: { id: { in: serialIds }, active: true, deletedAt: null },
            select: { id: true, warehouseOwnerId: true },
          })
        : [];
      const ownerWarehouseByAsset = new Map(
        assets.map((asset) => [asset.id, asset.warehouseOwnerId] as const),
      );
      for (const assetId of serialIds) {
        const expectedOwnerWarehouseId = serialOwnerWarehouseByAsset.get(assetId);
        const assetOwnerWarehouseId = ownerWarehouseByAsset.get(assetId);
        if (!assetOwnerWarehouseId) {
          throw await buildAssetValidationError(tx, assetId, {
            code: 'ASSET_NOT_FOUND', reason: 'NOT_FOUND',
          });
        }
        if (expectedOwnerWarehouseId !== assetOwnerWarehouseId) {
          throw await buildAssetValidationError(tx, assetId, {
            code: 'ASSET_OWNER_MISMATCH', reason: 'OWNER_MISMATCH',
          });
        }
      }

      await assertBulkSourceTimeline(tx, 'WORKSITE', bulkGroups.map(group => ({
        ...group, locationId: payload.customerWorksiteId,
      })), effectiveAt);
      const ledgerOps = [
        ...bulkGroups.map((group) =>
          tx.stockLedger.create({
            data: {
              movementType: MovementType.IN,
              warehouseId: payload.warehouseId,
              customerWorksiteId: payload.customerWorksiteId,
              refDocumentId: payload.documentId ?? null,
              refDocumentType,
              skuId: group.skuId,
              assetId: null,
              ownerWarehouseId: group.ownerWarehouseId,
              quantity: group.quantity,
              effectiveAt,
              createdBy: userId,
            },
          }),
        ),
        ...serialIds.map((assetId) => {
          const ownerWarehouseId = ownerWarehouseByAsset.get(assetId);
          if (!ownerWarehouseId) {
            throw new BadRequestException({
              code: 'ASSET_OWNER_NOT_FOUND', assetId,
              message: 'No se encontró la bodega propietaria del equipo seleccionado. Revisa su registro antes de continuar.',
            });
          }
          return tx.stockLedger.create({
            data: {
              movementType: MovementType.IN,
              warehouseId: payload.warehouseId,
              customerWorksiteId: payload.customerWorksiteId,
              refDocumentId: payload.documentId ?? null,
              refDocumentType,
              skuId: null,
              assetId,
              ownerWarehouseId,
              quantity: 1,
              effectiveAt,
              createdBy: userId,
            },
          });
        }),
      ];

      const assetUpdates = serialIds.map((assetId) =>
        tx.asset.update({
          where: { id: assetId },
          data: { warehouseCurrentId: payload.warehouseId },
        }),
      );

      const created = await Promise.all(ledgerOps);
      if (assetUpdates.length) {
        await Promise.all(assetUpdates);
      }

      if (payload.documentId && payload.customerWorksiteId && refDocumentType === DocumentType.RETURN)
        await assertReturnHistory(tx, payload.customerWorksiteId, payload.documentId);
      return {
        count: created.length,
        ids: created.map((entry) => entry.id),
      };
    }, transaction);

    if (!transaction) await this.invalidateInventoryCache({
      warehouseId: payload.warehouseId,
      customerWorksiteId: payload.customerWorksiteId,
    });

    return result;
  }

  /** Owner catalogue membership does not depend on current physical stock. */
  async getOwnerAssetCatalog(warehouseId: string) {
    const ownerWarehouse = await this.prisma.warehouse.findUnique({
      where: { id: warehouseId },
      select: { id: true, name: true, type: true, ownerCompany: { select: { name: true } } },
    });
    if (!ownerWarehouse) {
      throw new NotFoundException('Warehouse not found');
    }

    const catalogMovementSelect = {
      worksiteTransferId: true,
      id: true,
      appendOrder: true,
      assetId: true,
      warehouseId: true,
      customerWorksiteId: true,
      isOpeningBalance: true,
      movementType: true,
      quantity: true,
      ownerWarehouseId: true,
      refDocumentId: true,
      refDocumentType: true,
      effectiveAt: true,
      createdAt: true,
      warehouse: { select: { id: true, name: true, type: true } },
      customerWorksite: {
        select: {
          id: true,
          alias: true,
          worksite: { select: { name: true } },
        },
      },
    } satisfies Prisma.StockLedgerSelect;

    const assets = await this.prisma.asset.findMany({
      where: { warehouseOwnerId: warehouseId, deletedAt: null },
      select: {
        id: true,
        skuId: true,
        warehouseOwnerId: true,
        serialOrEngine: true,
        isDamaged: true,
        damageNote: true,
        registrationNumber: true,
        description: true,
        brand: true,
        model: true,
        internalNumber: true,
        active: true,
        kind: true,
        weight: true,
        imageFileObjectId: true,
        imageFileObject: { select: { storageKey: true } },
        sku: {
          select: {
            name: true,
            imageUrl: true,
            imageFileObjectId: true,
            imageFileObject: { select: { storageKey: true } },
            assetFamily: { select: { id: true, code: true, name: true } },
            assetSubfamily: { select: { id: true, code: true, name: true } },
          },
        },
        ledger: {
          // Own equipment needs the full history to cross-check its balance.
          ...(ownerWarehouse.type === WarehouseType.OWN ? {} : { take: 1 }),
          // A later catalogue registration must not override a real delivery.
          orderBy: [
            { isOpeningBalance: 'asc' },
            { effectiveAt: 'desc' },
            { appendOrder: { sort: 'desc', nulls: 'last' } },
            { createdAt: 'desc' },
            { id: 'desc' },
          ],
          select: catalogMovementSelect,
        },
      },
    });

    // Load only the latest provider document for each affected asset, including
    // both transfer legs and malformed counterparts. Filtering by timestamp,
    // owner or movement type here would hide inconsistencies from the shared
    // resolver and could make the catalogue disagree with approval validation.
    const transferDocuments = assets.flatMap((asset) => {
      const latest = asset.ledger[0];
      if (
        !latest?.refDocumentId
        || (latest.refDocumentType !== DocumentType.PROVIDER_PICKUP
          && latest.refDocumentType !== DocumentType.PROVIDER_RECEIPT)
      ) {
        return [];
      }
      return [{
        assetId: asset.id,
        refDocumentId: latest.refDocumentId,
      }];
    });
    const transferRows = transferDocuments.length
      ? await this.prisma.stockLedger.findMany({
          where: { OR: transferDocuments },
          select: catalogMovementSelect,
        })
      : [];
    // Head rows also occur in transferRows; de-duplicate by ledger ID so one
    // terminal provider receipt is not mistaken for two receipts.
    const movementById = new Map(
      [...assets.flatMap((asset) => asset.ledger), ...transferRows]
        .map((movement) => [movement.id, movement] as const),
    );
    const locationsByAsset = resolveLatestSerializedMovements([...movementById.values()]);

    const ownerWarehouseName = this.formatOwnerWarehouseLabel(ownerWarehouse);
    const serial = assets.map((asset) => {
      const latest = locationsByAsset.get(asset.id)?.locationMovement;
      let location: OwnerAssetCatalogLocation = {
        type: 'UNKNOWN', id: null, name: null, warehouseType: null,
      };
      let status: OwnerAssetCatalogStatus = 'UNKNOWN';

      if (latest?.ownerWarehouseId === asset.warehouseOwnerId) {
        if (
          (latest.movementType === MovementType.IN || latest.movementType === MovementType.ADJUST)
          && Number(latest.quantity) > 0
          && latest.warehouse
        ) {
          location = {
            type: 'WAREHOUSE',
            id: latest.warehouse.id,
            name: latest.warehouse.name,
            warehouseType: latest.warehouse.type,
          };
          status = 'IN';
        } else if (
          (latest.movementType === MovementType.OUT || latest.movementType === MovementType.ON_SITE)
          && latest.customerWorksite
        ) {
          location = {
            type: 'WORKSITE',
            id: latest.customerWorksite.id,
            name: latest.customerWorksite.alias?.trim() || latest.customerWorksite.worksite.name,
            warehouseType: null,
          };
          status = 'OUT';
        } else if (latest.movementType === MovementType.TRANSIT) {
          location = { type: 'TRANSIT', id: null, name: null, warehouseType: null };
          status = 'TRANSIT';
        }
      }

      const balance = ownerWarehouse.type === WarehouseType.OWN
        ? serializedBalanceConsistency(asset.ledger, warehouseId, latest)
        : undefined;
      if (balance && !balance.isConsistent) {
        status = balance.issue === 'NO_MOVEMENTS' ? 'UNKNOWN' : 'INCONSISTENT';
        location = { type: 'UNKNOWN', id: null, name: null, warehouseType: null };
      }
      const isInOwnerWarehouse = asset.active
        && (!balance || balance.isConsistent)
        && location.type === 'WAREHOUSE'
        && location.id === warehouseId;
      const isAvailableInOwnerWarehouse = isInOwnerWarehouse && !asset.isDamaged;
      if (!asset.active) status = 'INACTIVE';

      return {
        assetId: asset.id,
        skuId: asset.skuId,
        ownerWarehouseId: asset.warehouseOwnerId,
        ownerWarehouseName,
        serialOrEngine: asset.serialOrEngine,
        isDamaged: asset.isDamaged,
        damageNote: asset.damageNote,
        registrationNumber: asset.registrationNumber,
        description: asset.description,
        skuName: asset.sku.name,
        brand: asset.brand,
        model: asset.model,
        internalNumber: asset.internalNumber,
        imageUrl: asset.imageFileObject?.storageKey
          ?? asset.sku.imageFileObject?.storageKey
          ?? asset.sku.imageUrl,
        imageFileObjectId: asset.imageFileObjectId ?? asset.sku.imageFileObjectId,
        assetImageFileObjectId: asset.imageFileObjectId,
        skuImageFileObjectId: asset.sku.imageFileObjectId,
        assetFamily: asset.sku.assetFamily,
        assetSubfamily: asset.sku.assetSubfamily,
        active: asset.active,
        kind: asset.kind,
        weight: asset.weight,
        status,
        location,
        isAvailableInOwnerWarehouse,
        ...(balance ? { balance } : {}),
        // This catalogue is for management. Dispatches use the stock endpoints.
        quantity: balance ? balance.warehouseQuantity : isInOwnerWarehouse ? 1 : 0,
      };
    }).sort((a, b) => this.compareSerialInventoryRows(a, b));

    return { warehouseId, serial };
  }

  async getWarehouseInventory(warehouseId: string, includeZero = false, readClient?: Prisma.TransactionClient) {
    const prisma = readClient ?? this.prisma;
    const cacheKey = `${this.getWarehouseCacheKey(warehouseId)}:${includeZero ? 'include-zero' : 'default'}${readClient ? '' : await inventoryCorrectionCacheSuffix(this.prisma)}`;
    const cached = readClient ? undefined : await this.cacheManager.get<{
      warehouseId: string;
      bulk: BalanceReportSource['bulk'];
      serial: BalanceReportSource['serial'];
    }>(cacheKey);
    if (cached) {
      return cached;
    }

    const warehouse = await prisma.warehouse.findUnique({
      where: { id: warehouseId },
      select: { id: true, name: true, type: true },
    });

    if (!warehouse) {
      throw new NotFoundException('Warehouse not found');
    }

    const bulkRows = await prisma.stockLedger.groupBy({
      by: ['skuId', 'ownerWarehouseId'],
      where: {
        ...physicalWarehouseLedgerWhere(warehouseId),
        skuId: { not: null },
      },
      _sum: { quantity: true },
    });
    const bulkOnSiteRows = await prisma.stockLedger.groupBy({
      by: ['skuId', 'ownerWarehouseId'],
      where: {
        ownerWarehouseId: warehouseId,
        movementType: MovementType.ON_SITE,
        skuId: { not: null },
      },
      _sum: { quantity: true },
    });
    const bulkWorksiteRows = await prisma.stockLedger.groupBy({
      by: ['skuId', 'ownerWarehouseId', 'customerWorksiteId', 'movementType'],
      where: {
        ownerWarehouseId: warehouseId,
        customerWorksiteId: { not: null },
        movementType: { in: [...WORKSITE_BALANCE_MOVEMENT_TYPES] },
        skuId: { not: null },
      },
      _sum: { quantity: true },
    });

    const serialRows = await prisma.stockLedger.groupBy({
      by: ['assetId'],
      where: {
        ...physicalWarehouseLedgerWhere(warehouseId),
        assetId: { not: null },
      },
      _sum: { quantity: true },
    });
    const serialOnSiteRows = await prisma.stockLedger.groupBy({
      by: ['assetId'],
      where: {
        ownerWarehouseId: warehouseId,
        movementType: MovementType.ON_SITE,
        assetId: { not: null },
      },
      _sum: { quantity: true },
    });

    const bulkBySkuAndOwner = new Map<string, { skuId: string; ownerWarehouseId: string; quantity: number }>();
    bulkRows.forEach((row) => {
      const rawSkuId = row.skuId as string;
      const skuId = rawSkuId.toLowerCase();
      const ownerWarehouseId = (row.ownerWarehouseId ?? warehouseId).toLowerCase();
      const quantity = Number(row._sum.quantity ?? 0);
      const key = `${skuId}::${ownerWarehouseId}`;
      const existing = bulkBySkuAndOwner.get(key);
      if (existing) {
        existing.quantity += quantity;
        return;
      }
      bulkBySkuAndOwner.set(key, { skuId, ownerWarehouseId, quantity });
    });
    bulkOnSiteRows.forEach((row) => {
      const rawSkuId = row.skuId as string;
      const skuId = rawSkuId.toLowerCase();
      const ownerWarehouseId = (row.ownerWarehouseId ?? warehouseId).toLowerCase();
      const quantity = Number(row._sum.quantity ?? 0);
      const key = `${skuId}::${ownerWarehouseId}`;
      const existing = bulkBySkuAndOwner.get(key);
      if (existing) {
        existing.quantity -= quantity;
        return;
      }
      bulkBySkuAndOwner.set(key, { skuId, ownerWarehouseId, quantity: -quantity });
    });
    const bulkBase = Array.from(bulkBySkuAndOwner.values());

    const worksiteQuantityBySkuAndOwner = new Map<string, Map<string, number>>();
    bulkWorksiteRows.forEach((row) => {
      if (!row.skuId || !row.customerWorksiteId) return;
      const skuId = row.skuId.toLowerCase();
      const ownerWarehouseId = (row.ownerWarehouseId ?? warehouseId).toLowerCase();
      const key = `${skuId}::${ownerWarehouseId}`;
      const locations = worksiteQuantityBySkuAndOwner.get(key) ?? new Map<string, number>();
      const signedQuantity = getWorksiteQuantityDelta(
        row.movementType,
        Number(row._sum.quantity ?? 0),
      );
      locations.set(
        row.customerWorksiteId,
        (locations.get(row.customerWorksiteId) ?? 0) + signedQuantity,
      );
      worksiteQuantityBySkuAndOwner.set(key, locations);
    });

    const customerWorksiteIds = [
      ...new Set(
        bulkWorksiteRows
          .map((row) => row.customerWorksiteId)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const customerWorksites = customerWorksiteIds.length
      ? await prisma.customerWorksite.findMany({
          where: { id: { in: customerWorksiteIds } },
          select: {
            id: true,
            alias: true,
            customer: { select: { id: true, name: true } },
            worksite: { select: { id: true, name: true } },
          },
        })
      : [];
    const customerWorksiteById = new Map(
      customerWorksites.map((customerWorksite) => [customerWorksite.id, customerWorksite]),
    );
    const worksiteLocationsBySkuAndOwner = new Map<
      string,
      Array<{
        customerWorksiteId: string;
        worksiteId: string | null;
        worksiteName: string;
        customerId: string | null;
        customerName: string | null;
        quantity: number;
      }>
    >();
    worksiteQuantityBySkuAndOwner.forEach((locations, key) => {
      const normalizedLocations = [...locations.entries()]
        .filter(([, quantity]) => quantity > 0)
        .map(([customerWorksiteId, quantity]) => {
          const customerWorksite = customerWorksiteById.get(customerWorksiteId);
          return {
            customerWorksiteId,
            worksiteId: customerWorksite?.worksite.id ?? null,
            worksiteName:
              customerWorksite?.alias?.trim()
              || customerWorksite?.worksite.name
              || 'Obra sin nombre',
            customerId: customerWorksite?.customer.id ?? null,
            customerName: customerWorksite?.customer.name ?? null,
            quantity,
          };
        })
        .sort((a, b) => a.worksiteName.localeCompare(b.worksiteName, 'es'));
      worksiteLocationsBySkuAndOwner.set(key, normalizedLocations);
    });

    const serializedAvailability = buildSerializedWarehouseAvailability(
      serialRows,
      serialOnSiteRows,
    );
    const invalidSerialized = [...serializedAvailability.entries()].filter(
      ([, quantity]) => quantity !== 0 && !isSerializedAvailable(quantity),
    );
    if (invalidSerialized.length) {
      console.warn('Inventory serial quantity != 1 detected', {
        warehouseId,
        count: invalidSerialized.length,
      });
    }
    const serialBase = [...serializedAvailability.entries()]
      .filter(([, quantity]) => isSerializedAvailable(quantity))
      .map(([assetId, quantity]) => ({ assetId, quantity }));

    const assetIds = [...new Set(serialBase.map((row) => row.assetId))];
    const consistentOwnAssets = new Set<string>();
    const serialStatusByAssetId = new Map<string, 'IN' | 'OUT' | 'TRANSIT' | 'UNKNOWN'>();
    const serialLocationByAssetId = new Map<
      string,
      { type: 'WAREHOUSE' | 'WORKSITE' | 'TRANSIT' | 'UNKNOWN'; name: string | null }
    >();
    if (assetIds.length > 0) {
      const serialLedgerRows = await prisma.stockLedger.findMany({
        where: { assetId: { in: assetIds } },
        orderBy: [{ isOpeningBalance: 'asc' }, { effectiveAt: 'desc' }, { appendOrder: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }, { id: 'desc' }],
        select: {
          worksiteTransferId: true,
          id: true,
          appendOrder: true,
          assetId: true,
          ownerWarehouseId: true,
          warehouseId: true,
          customerWorksiteId: true,
          refDocumentId: true,
          refDocumentType: true,
          quantity: true,
          isOpeningBalance: true,
          effectiveAt: true,
          createdAt: true,
          movementType: true,
          warehouse: { select: { name: true } },
          customerWorksite: {
            select: {
              alias: true,
              worksite: { select: { name: true } },
            },
          },
        },
      });
      resolveLatestSerializedMovements(serialLedgerRows).forEach(({ locationMovement: row }, assetId) => {
        const key = assetId.toLowerCase();
        if (warehouse.type === WarehouseType.OWN && serializedBalanceConsistency(
          serialLedgerRows.filter((movement) => movement.assetId === assetId), warehouseId, row,
        ).isConsistent) consistentOwnAssets.add(key);
        serialStatusByAssetId.set(key, 'UNKNOWN');
        serialLocationByAssetId.set(key, { type: 'UNKNOWN', name: null });
        if (!row) return;
        if (
          (row.movementType === MovementType.ON_SITE || row.movementType === MovementType.OUT)
          && row.customerWorksiteId
        ) {
          const name = row.customerWorksite?.alias?.trim() || row.customerWorksite?.worksite.name || null;
          serialStatusByAssetId.set(key, 'OUT');
          serialLocationByAssetId.set(key, { type: 'WORKSITE', name });
        } else if (
          (row.movementType === MovementType.IN || row.movementType === MovementType.ADJUST)
          && Number(row.quantity) > 0 && row.warehouseId
        ) {
          serialStatusByAssetId.set(key, 'IN');
          serialLocationByAssetId.set(key, { type: 'WAREHOUSE', name: row.warehouse?.name ?? null });
        } else if (row.movementType === MovementType.TRANSIT) {
          serialStatusByAssetId.set(key, 'TRANSIT');
          serialLocationByAssetId.set(key, { type: 'TRANSIT', name: null });
        }
      });
    }

    const assets = assetIds.length
      ? await prisma.asset.findMany({
          where: { id: { in: assetIds }, active: true, deletedAt: null },
          select: {
            id: true,
            serialOrEngine: true,
            isImplement: true,
            isDamaged: true,
            damageNote: true,
            description: true,
            brand: true,
            model: true,
            skuId: true,
            warehouseOwnerId: true,
            imageFileObjectId: true,
            imageFileObject: { select: { storageKey: true } },
            internalNumber: true,
            weight: true,
            kind: true,
          },
        })
      : [];
    const assetsById = new Map(assets.map((asset) => [asset.id.toLowerCase(), asset]));

    const skuIds = [
      ...new Set([
        ...bulkBase.map((row) => row.skuId),
        ...assets.map((asset) => asset.skuId),
      ]),
    ];
    const skus = skuIds.length
      ? await prisma.sku.findMany({
          where: { id: { in: skuIds } },
          select: {
            id: true,
            name: true,
            isImplement: true,
            isConsumable: true,
            imageUrl: true,
            imageFileObjectId: true,
            assetFamily: { select: { id: true, code: true, name: true } },
            assetSubfamily: { select: { id: true, code: true, name: true } },
            price: true,
            subrentalPrice: true,
            replacementValue: true,
            chargeType: true,
            minimumChargeHours: true,
            size: true,
            areaM2: true,
            unitWeight: true,
            active: true,
            createdAt: true,
          },
        })
      : [];
    const skusById = new Map(skus.map((sku) => [sku.id.toLowerCase(), sku]));
    const ownerWarehouseIds = [
      ...new Set([
        ...bulkBase.map((row) => row.ownerWarehouseId),
        ...assets.map((asset) => asset.warehouseOwnerId),
      ]),
    ];
    const ownerWarehouses = ownerWarehouseIds.length
      ? await prisma.warehouse.findMany({
          where: { id: { in: ownerWarehouseIds } },
          select: {
            id: true,
            name: true,
            ownerCompany: { select: { name: true } },
          },
        })
      : [];
    const ownerWarehouseNames = new Map(
      ownerWarehouses.map((warehouse) => [
        warehouse.id.toLowerCase(),
        this.formatOwnerWarehouseLabel(warehouse),
      ]),
    );

    const bulk = bulkBase
      .filter((row) => skusById.get(row.skuId)?.active !== false)
      .map((row) => {
        const sku = skusById.get(row.skuId);
        const worksiteLocations =
          worksiteLocationsBySkuAndOwner.get(`${row.skuId}::${row.ownerWarehouseId}`) ?? [];

        return {
          skuId: row.skuId,
          ownerWarehouseId: row.ownerWarehouseId,
          ownerWarehouseName: ownerWarehouseNames.get(row.ownerWarehouseId) ?? null,
          id: sku?.id ?? row.skuId,
          skuName: sku?.name ?? null,
          name: sku?.name ?? null,
          isImplement: sku?.isImplement ?? false,
          isConsumable: sku?.isConsumable ?? false,
          category: sku?.assetFamily?.name ?? null,
          imageUrl: sku?.imageUrl ?? null,
          imageFileObjectId: sku?.imageFileObjectId ?? null,
          assetFamilyId: sku?.assetFamily?.id ?? null,
          price: sku?.price ?? null,
          subrentalPrice: sku?.subrentalPrice ?? null,
          replacementValue: sku?.replacementValue ?? null,
          chargeType: sku?.chargeType ?? null,
          minimumChargeHours: sku?.minimumChargeHours ?? null,
          size: sku?.size ?? null,
          areaM2: sku?.areaM2 ?? null,
          unitWeight: sku?.unitWeight ?? null,
          active: sku?.active ?? null,
          createdAt: sku?.createdAt ?? null,
          storageLocation: { warehouseId },
          quantity: Math.max(0, row.quantity),
          worksiteQuantity: worksiteLocations.reduce(
            (total, location) => total + location.quantity,
            0,
          ),
          worksiteLocations,
        };
      })
      .sort((a, b) => (a.skuName ?? '').localeCompare(b.skuName ?? ''));

    const serial = serialBase
      .filter((row) => assetsById.has(row.assetId))
      // Keep contradictory own equipment visible in the management catalogue,
      // but do not offer it as dispatchable stock until its history is corrected.
      .filter((row) => warehouse.type !== WarehouseType.OWN
        || assetsById.get(row.assetId)?.warehouseOwnerId !== warehouseId
        || consistentOwnAssets.has(row.assetId.toLowerCase()))
      .map((row) => {
        const asset = assetsById.get(row.assetId);
        const sku = asset ? skusById.get(asset.skuId) : undefined;
        const assetImageFileObjectId = asset?.imageFileObjectId ?? null;
        const skuImageFileObjectId = sku?.imageFileObjectId ?? null;
        const assetImageUrl = asset?.imageFileObject?.storageKey ?? null;

        return {
          assetId: row.assetId,
          skuId: asset?.skuId ?? null,
          ownerWarehouseId: asset?.warehouseOwnerId ?? null,
          ownerWarehouseName: asset?.warehouseOwnerId
            ? ownerWarehouseNames.get(asset.warehouseOwnerId.toLowerCase()) ?? null
            : null,
          serialOrEngine: asset?.serialOrEngine ?? null,
          isImplement: asset?.isImplement ?? false,
          isDamaged: asset?.isDamaged ?? false,
          damageNote: asset?.damageNote ?? null,
          description: asset?.description ?? null,
          skuName: sku?.name ?? null,
          chargeType: sku?.chargeType ?? null,
          minimumChargeHours: sku?.minimumChargeHours ?? null,
          size: sku?.size ?? null,
          imageUrl: assetImageUrl ?? sku?.imageUrl ?? null,
          brand: asset?.brand ?? null,
          model: asset?.model ?? null,
          status: serialStatusByAssetId.get(row.assetId.toLowerCase()) ?? 'UNKNOWN',
          location:
            serialLocationByAssetId.get(row.assetId.toLowerCase())
            ?? { type: 'UNKNOWN' as const, name: null },
          internalNumber: asset?.internalNumber ?? null,
          kind: asset?.kind ?? AssetKind.STANDARD,
          assetFamily: sku?.assetFamily ?? null,
          assetSubfamily: sku?.assetSubfamily ?? null,
          weight: asset?.weight ?? null,
          storageLocation: { warehouseId },
          assetImageFileObjectId,
          skuImageFileObjectId,
          imageFileObjectId: assetImageFileObjectId ?? skuImageFileObjectId ?? null,
          quantity: row.quantity,
        };
      })
      .sort((a, b) => this.compareSerialInventoryRows(a, b));

    const result = {
      warehouseId,
      bulk,
      serial,
    };

    if (!readClient) await this.cacheManager.set(cacheKey, result, WAREHOUSE_CACHE_TTL_SECONDS);

    return result;
  }

  async getOnSiteInventory(customerWorksiteId: string, readClient?: Prisma.TransactionClient) {
    const prisma = readClient ?? this.prisma;
    const cacheKey = `${this.getOnSiteCacheKey(customerWorksiteId)}${readClient ? '' : await inventoryCorrectionCacheSuffix(this.prisma)}`;
    const cached = readClient ? undefined : await this.cacheManager.get<{
      customerWorksiteId: string;
      bulk: BalanceReportSource['bulk'];
      serial: BalanceReportSource['serial'];
    }>(cacheKey);
    if (cached) {
      return cached;
    }

    const customerWorksite = await prisma.customerWorksite.findUnique({
      where: { id: customerWorksiteId },
      select: { id: true },
    });

    if (!customerWorksite) {
      throw new NotFoundException('Customer worksite not found');
    }

    const bulkMovementRows = await prisma.stockLedger.groupBy({
      by: ['skuId', 'ownerWarehouseId', 'movementType'],
      where: {
        customerWorksiteId,
        movementType: { in: [...WORKSITE_BALANCE_MOVEMENT_TYPES] },
        skuId: { not: null },
      },
      _sum: { quantity: true },
    });

    const serialMovementRows = await prisma.stockLedger.groupBy({
      by: ['assetId', 'movementType'],
      where: {
        customerWorksiteId,
        movementType: { in: [...WORKSITE_BALANCE_MOVEMENT_TYPES] },
        assetId: { not: null },
      },
      _sum: { quantity: true },
    });

    const bulkBalanceByGroup = new Map<string, number>();
    bulkMovementRows.forEach((row) => {
      const skuId = row.skuId as string;
      const ownerWarehouseId = row.ownerWarehouseId as string;
      const key = `${skuId}::${ownerWarehouseId}`;
      const delta = getWorksiteQuantityDelta(
        row.movementType,
        Number(row._sum.quantity ?? 0),
      );
      bulkBalanceByGroup.set(key, (bulkBalanceByGroup.get(key) ?? 0) + delta);
    });
    const bulkNet = [...bulkBalanceByGroup.entries()].map(([key, quantity]) => {
      const [skuId, ownerWarehouseId] = key.split('::');
      return { skuId, ownerWarehouseId, quantity };
    });
    const bulkNegative = bulkNet.filter((row) => row.quantity < 0);
    if (bulkNegative.length) {
      console.warn('On-site bulk negative quantity detected', {
        customerWorksiteId,
        count: bulkNegative.length,
        items: bulkNegative.map((row) => ({ skuId: row.skuId, quantity: row.quantity })),
      });
    }
    const bulkBase = bulkNet.filter((row) => row.quantity !== 0);

    const serialBalanceByAsset = new Map<string, number>();
    serialMovementRows.forEach((row) => {
      const assetId = row.assetId as string;
      const delta = getWorksiteQuantityDelta(
        row.movementType,
        Number(row._sum.quantity ?? 0),
      );
      serialBalanceByAsset.set(assetId, (serialBalanceByAsset.get(assetId) ?? 0) + delta);
    });
    const serialNet = [...serialBalanceByAsset.entries()].map(([assetId, quantity]) => ({
      assetId,
      quantity,
    }));
    const invalidSerial = serialNet.filter(
      (row) => row.quantity !== 0 && !isSerializedAvailable(row.quantity),
    );
    if (invalidSerial.length) {
      console.warn('On-site serial quantity != 1 detected', {
        customerWorksiteId,
        count: invalidSerial.length,
        items: invalidSerial.map((row) => ({ assetId: row.assetId, quantity: row.quantity })),
      });
    }
    const serialBase = serialNet.filter((row) => isSerializedAvailable(row.quantity));

    const assetIds = [...new Set(serialBase.map((row) => row.assetId))];
    const serialStatusByAssetId = new Map<string, 'IN' | 'OUT' | 'TRANSIT' | 'UNKNOWN'>();
    if (assetIds.length > 0) {
      const serialLedgerRows = await prisma.stockLedger.findMany({
        where: { assetId: { in: assetIds } },
        orderBy: [{ isOpeningBalance: 'asc' }, { effectiveAt: 'desc' }, { appendOrder: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          appendOrder: true,
          assetId: true,
          ownerWarehouseId: true,
          warehouseId: true,
          customerWorksiteId: true,
          refDocumentId: true,
          refDocumentType: true,
          quantity: true,
          isOpeningBalance: true,
          effectiveAt: true,
          createdAt: true,
          movementType: true,
        },
      });
      resolveLatestSerializedMovements(serialLedgerRows).forEach(({ locationMovement: row }, assetId) => {
        let status: 'IN' | 'OUT' | 'TRANSIT' | 'UNKNOWN' = 'UNKNOWN';
        if (row?.movementType === MovementType.TRANSIT) {
          status = 'TRANSIT';
        } else if (
          row && (row.movementType === MovementType.OUT || row.movementType === MovementType.ON_SITE)
          && row.customerWorksiteId
        ) {
          status = 'OUT';
        } else if (
          row && (row.movementType === MovementType.IN || row.movementType === MovementType.ADJUST)
          && Number(row.quantity) > 0 && row.warehouseId
        ) {
          status = 'IN';
        }
        serialStatusByAssetId.set(assetId, status);
      });
    }

    const assets = assetIds.length
      ? await prisma.asset.findMany({
          where: { id: { in: assetIds }, active: true, deletedAt: null },
          select: {
            id: true,
            serialOrEngine: true,
            isImplement: true,
            isDamaged: true,
            damageNote: true,
            description: true,
            brand: true,
            model: true,
            skuId: true,
            warehouseOwnerId: true,
            imageFileObjectId: true,
            imageFileObject: { select: { storageKey: true } },
            internalNumber: true,
            weight: true,
            kind: true,
          },
        })
      : [];
    const assetsById = new Map(assets.map((asset) => [asset.id, asset]));

    const skuIds = [
      ...new Set([
        ...bulkBase.map((row) => row.skuId),
        ...assets.map((asset) => asset.skuId),
      ]),
    ];
    const skus = skuIds.length
      ? await prisma.sku.findMany({
          where: { id: { in: skuIds } },
          select: {
            id: true,
            name: true,
            isImplement: true,
            isConsumable: true,
            imageUrl: true,
            imageFileObjectId: true,
            price: true,
            subrentalPrice: true,
            replacementValue: true,
            chargeType: true,
            minimumChargeHours: true,
            size: true,
            areaM2: true,
            unitWeight: true,
            assetFamily: { select: { id: true, code: true, name: true, controlType: true } },
            assetSubfamily: { select: { id: true, code: true, name: true } },
          },
        })
      : [];
    const skusById = new Map(skus.map((sku) => [sku.id, sku]));
    const ownerWarehouseIds = [
      ...new Set([
        ...bulkBase.map((row) => row.ownerWarehouseId),
        ...assets.map((asset) => asset.warehouseOwnerId),
      ]),
    ];
    const ownerWarehouses = ownerWarehouseIds.length
      ? await prisma.warehouse.findMany({
          where: { id: { in: ownerWarehouseIds } },
          select: {
            id: true,
            name: true,
            ownerCompany: { select: { name: true } },
          },
        })
      : [];
    const ownerWarehouseNames = new Map(
      ownerWarehouses.map((warehouse) => [
        warehouse.id.toLowerCase(),
        this.formatOwnerWarehouseLabel(warehouse),
      ]),
    );

    const bulk = bulkBase
      .map((row) => {
        const sku = skusById.get(row.skuId);

        return {
          skuId: row.skuId,
          ownerWarehouseId: row.ownerWarehouseId,
          ownerWarehouseName: ownerWarehouseNames.get(row.ownerWarehouseId.toLowerCase()) ?? null,
          skuName: sku?.name ?? null,
          category: sku?.assetFamily?.name ?? null,
          isImplement: sku?.isImplement ?? false,
          isConsumable: sku?.isConsumable ?? false,
          assetFamilyId: sku?.assetFamily?.id ?? null,
          controlType: sku?.assetFamily?.controlType ?? null,
          imageUrl: sku?.imageUrl ?? null,
          imageFileObjectId: sku?.imageFileObjectId ?? null,
          price: sku?.price ?? null,
          subrentalPrice: sku?.subrentalPrice ?? null,
          replacementValue: sku?.replacementValue ?? null,
          chargeType: sku?.chargeType ?? null,
          minimumChargeHours: sku?.minimumChargeHours ?? null,
          size: sku?.size ?? null,
          areaM2: sku?.areaM2 ?? null,
          unitWeight: sku?.unitWeight ?? null,
          storageLocation: { warehouseId: null },
          quantity: row.quantity,
        };
      })
      .filter((row) => row.controlType == null || row.controlType === 'BULK')
      .sort((a, b) => (a.skuName ?? '').localeCompare(b.skuName ?? ''));

    const serial = serialBase
      .filter((row) => assetsById.has(row.assetId))
      .map((row) => {
        const asset = assetsById.get(row.assetId);
        const sku = asset ? skusById.get(asset.skuId) : undefined;
        const assetImageFileObjectId = asset?.imageFileObjectId ?? null;
        const skuImageFileObjectId = sku?.imageFileObjectId ?? null;
        const assetImageUrl = asset?.imageFileObject?.storageKey ?? null;

        return {
          assetId: row.assetId,
          skuId: asset?.skuId ?? null,
          ownerWarehouseId: asset?.warehouseOwnerId ?? null,
          ownerWarehouseName: asset?.warehouseOwnerId
            ? ownerWarehouseNames.get(asset.warehouseOwnerId.toLowerCase()) ?? null
            : null,
          serialOrEngine: asset?.serialOrEngine ?? null,
          isImplement: asset?.isImplement ?? false,
          isDamaged: asset?.isDamaged ?? false,
          damageNote: asset?.damageNote ?? null,
          description: asset?.description ?? null,
          skuName: sku?.name ?? null,
          chargeType: sku?.chargeType ?? null,
          minimumChargeHours: sku?.minimumChargeHours ?? null,
          size: sku?.size ?? null,
          imageUrl: assetImageUrl ?? sku?.imageUrl ?? null,
          brand: asset?.brand ?? null,
          model: asset?.model ?? null,
          status: serialStatusByAssetId.get(row.assetId) ?? 'UNKNOWN',
          internalNumber: asset?.internalNumber ?? null,
          kind: asset?.kind ?? AssetKind.STANDARD,
          assetFamily: sku?.assetFamily
            ? { id: sku.assetFamily.id, code: sku.assetFamily.code, name: sku.assetFamily.name }
            : null,
          assetSubfamily: sku?.assetSubfamily
            ? { id: sku.assetSubfamily.id, code: sku.assetSubfamily.code, name: sku.assetSubfamily.name }
            : null,
          weight: asset?.weight ?? null,
          storageLocation: { warehouseId: null },
          assetImageFileObjectId,
          skuImageFileObjectId,
          imageFileObjectId: assetImageFileObjectId ?? skuImageFileObjectId ?? null,
          quantity: row.quantity,
        };
      })
      .sort((a, b) => this.compareSerialInventoryRows(a, b));

    if (serial.some((row) => row.quantity !== 1)) {
      console.warn('Inventory serial quantity != 1 detected', {
        customerWorksiteId,
        count: serial.filter((row) => row.quantity !== 1).length,
      });
    }

    const result = {
      worksiteTransfersEnabled: true,
      customerWorksiteId,
      bulk,
      serial,
    };

    if (!readClient) await this.cacheManager.set(cacheKey, result, ON_SITE_CACHE_TTL_SECONDS);

    return result;
  }

  async getOnSiteRequestInventory(customerWorksiteId: string, role: Role) {
    const inventory = await this.getOnSiteInventory(customerWorksiteId);
    return projectInventoryForRequest(
      inventory,
      role === Role.DRIVER ? 'DRIVER' : 'STAFF',
    );
  }

  async getLedger(query: GetInventoryLedgerDto) {
    const take = Math.min(query.take ?? LEDGER_DEFAULT_TAKE, LEDGER_MAX_TAKE);
    const where: Prisma.StockLedgerWhereInput = ledgerSearchWhere(query.search, query);
    const cursor = query.cursor ? this.parseLedgerCursor(query.cursor) : null;
    // An existing pagination session must keep its original ordering. Looking
    // up one old cursor row cannot reveal which newly reordered rows it already
    // consumed. Fresh sessions use appendOrder; old cursors stay legacy until
    // the caller restarts the listing, without skipping or duplicating rows.
    const legacyOrder = cursor !== null && !cursor.hasAppendOrder;

    if (query.warehouseId) where.warehouseId = query.warehouseId;
    if (query.movementType) where.movementType = query.movementType;
    if (query.skuId) where.skuId = query.skuId;
    if (query.assetId) where.assetId = query.assetId;

    if (query.from || query.to) {
      const effectiveAt: Prisma.DateTimeFilter = {};
      if (query.from) {
        const fromDate = new Date(query.from);
        if (Number.isNaN(fromDate.getTime())) {
          throw new BadRequestException('Invalid from date');
        }
        effectiveAt.gte = fromDate;
      }
      if (query.to) {
        const toDate = new Date(query.to);
        if (Number.isNaN(toDate.getTime())) {
          throw new BadRequestException('Invalid to date');
        }
        effectiveAt.lte = toDate;
      }
      where.effectiveAt = effectiveAt;
    }

    if (cursor) {
      const cursorAppendOrder = cursor.appendOrder ?? null;
      const sameInstantAfterCursor: Prisma.StockLedgerWhereInput[] = cursorAppendOrder === null
        ? [{ appendOrder: null, id: { lt: cursor.id } }]
        : [
            { appendOrder: { lt: cursorAppendOrder } },
            { appendOrder: null },
            { appendOrder: cursorAppendOrder, id: { lt: cursor.id } },
          ];
      const conditions = Array.isArray(where.AND)
        ? where.AND
        : where.AND
          ? [where.AND]
          : [];
      where.AND = [
        ...conditions,
        {
          OR: [
            { effectiveAt: { lt: cursor.effectiveAt } },
            legacyOrder
              ? { effectiveAt: cursor.effectiveAt, id: { lt: cursor.id } }
              : { effectiveAt: cursor.effectiveAt, OR: sameInstantAfterCursor },
          ],
        },
      ];
    }

    const items = await this.prisma.stockLedger.findMany({
      where,
      take,
      orderBy: legacyOrder
        ? [{ effectiveAt: 'desc' }, { id: 'desc' }]
        : [{ effectiveAt: 'desc' }, { appendOrder: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
      include: {
        inventoryLoss: { select: { id: true, reason: true, responsible: true, createdBy: true, createdAt: true } },
        sku: {
          select: { id: true, name: true, imageUrl: true, imageFileObjectId: true },
        },
        asset: {
          select: {
            id: true,
            serialOrEngine: true,
            isDamaged: true,
            damageNote: true,
            description: true,
            deletedAt: true,
            deletionReason: true,
            sku: { select: { id: true, name: true } },
          },
        },
        warehouse: { select: { id: true, name: true } },
        customerWorksite: {
          select: {
            id: true,
            customer: { select: { id: true, name: true } },
            worksite: { select: { id: true, name: true } },
          },
        },
        document: {
          select: {
            id: true,
            consecutive: true,
            type: true,
            customerWorksite: {
              select: {
                id: true,
                customer: { select: { id: true, name: true } },
                worksite: { select: { id: true, name: true } },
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
        },
        creator: {
          select: {
            id: true,
            email: true,
            employee: { select: { name: true, lastName: true } },
          },
        },
      },
    });

    const normalized = items.map((item) => ({
      ...item,
      quantity: Number(item.quantity),
    }));

    const nextCursor =
      normalized.length === take
        ? this.makeLedgerCursor(normalized[normalized.length - 1], legacyOrder)
        : null;

    return { items: normalized, nextCursor };
  }

  async getSummary(query: GetInventorySummaryDto) {
    const { warehouseId, month } = query;
    const warehouse = await this.prisma.warehouse.findUnique({
      where: { id: warehouseId },
      select: { id: true },
    });
    if (!warehouse) {
      throw new NotFoundException('Warehouse not found');
    }

    const monthStart = this.parseMonthStart(month);

    const bulkInitialRows = await this.prisma.stockLedger.groupBy({
      by: ['skuId'],
      where: {
        warehouseId,
        customerWorksiteId: null,
        skuId: { not: null },
        createdAt: { lt: monthStart },
      },
      _sum: { quantity: true },
    });

    const serialInitialRows = await this.prisma.stockLedger.groupBy({
      by: ['assetId'],
      where: {
        warehouseId,
        customerWorksiteId: null,
        assetId: { not: null },
        createdAt: { lt: monthStart },
      },
      _sum: { quantity: true },
    });

    const bulkOnSiteRows = await this.prisma.stockLedger.groupBy({
      by: ['skuId'],
      where: {
        ownerWarehouseId: warehouseId,
        movementType: MovementType.ON_SITE,
        skuId: { not: null },
      },
      _sum: { quantity: true },
    });

    const bulkInRows = await this.prisma.stockLedger.groupBy({
      by: ['skuId'],
      where: {
        warehouseId,
        movementType: MovementType.IN,
        customerWorksiteId: { not: null },
        skuId: { not: null },
      },
      _sum: { quantity: true },
    });

    const serialOnSiteRows = await this.prisma.stockLedger.groupBy({
      by: ['assetId'],
      where: {
        ownerWarehouseId: warehouseId,
        movementType: MovementType.ON_SITE,
        assetId: { not: null },
      },
      _sum: { quantity: true },
    });

    const serialInRows = await this.prisma.stockLedger.groupBy({
      by: ['assetId'],
      where: {
        warehouseId,
        movementType: MovementType.IN,
        customerWorksiteId: { not: null },
        assetId: { not: null },
      },
      _sum: { quantity: true },
    });

    const bulkInitialBySku = new Map(
      bulkInitialRows.map((row) => [row.skuId as string, Number(row._sum.quantity ?? 0)]),
    );
    const serialInitialByAsset = new Map(
      serialInitialRows.map((row) => [row.assetId as string, Number(row._sum.quantity ?? 0)]),
    );

    const bulkOnSiteBySku = new Map(
      bulkOnSiteRows.map((row) => [row.skuId as string, Number(row._sum.quantity ?? 0)]),
    );
    const bulkReturnedBySku = new Map(
      bulkInRows.map((row) => [row.skuId as string, Number(row._sum.quantity ?? 0)]),
    );

    const serialOnSiteByAsset = new Map(
      serialOnSiteRows.map((row) => [row.assetId as string, Number(row._sum.quantity ?? 0)]),
    );
    const serialReturnedByAsset = new Map(
      serialInRows.map((row) => [row.assetId as string, Number(row._sum.quantity ?? 0)]),
    );

    const bulkSkuIds = [
      ...new Set([
        ...bulkInitialBySku.keys(),
        ...bulkOnSiteBySku.keys(),
        ...bulkReturnedBySku.keys(),
      ]),
    ];
    const serialAssetIds = [
      ...new Set([
        ...serialInitialByAsset.keys(),
        ...serialOnSiteByAsset.keys(),
        ...serialReturnedByAsset.keys(),
      ]),
    ];

    const skus = bulkSkuIds.length
      ? await this.prisma.sku.findMany({
          where: { id: { in: bulkSkuIds } },
          select: {
            id: true,
            name: true,
            imageUrl: true,
            imageFileObjectId: true,
            price: true,
            subrentalPrice: true,
            replacementValue: true,
            chargeType: true,
            minimumChargeHours: true,
            size: true,
            areaM2: true,
            unitWeight: true,
          },
        })
      : [];
    const skusById = new Map(skus.map((sku) => [sku.id, sku]));

    const assets = serialAssetIds.length
      ? await this.prisma.asset.findMany({
          where: { id: { in: serialAssetIds }, active: true, deletedAt: null },
          select: {
            id: true,
            serialOrEngine: true,
            isDamaged: true,
            damageNote: true,
            description: true,
            internalNumber: true,
            weight: true,
            sku: { select: { assetFamily: { select: { code: true, name: true } } } },
          },
        })
      : [];
    const assetsById = new Map(assets.map((asset) => [asset.id, asset]));

    const bulk = bulkSkuIds
      .map((skuId) => {
        const initialQuantity = bulkInitialBySku.get(skuId) ?? 0;
        const onSiteQuantity =
          (bulkOnSiteBySku.get(skuId) ?? 0) - (bulkReturnedBySku.get(skuId) ?? 0);
        const totalQuantity = initialQuantity + onSiteQuantity;
        const sku = skusById.get(skuId);

        return {
          skuId,
          skuName: sku?.name ?? null,
          imageUrl: sku?.imageUrl ?? null,
          imageFileObjectId: sku?.imageFileObjectId ?? null,
          price: sku?.price ?? null,
          subrentalPrice: sku?.subrentalPrice ?? null,
          replacementValue: sku?.replacementValue ?? null,
          chargeType: sku?.chargeType ?? null,
          minimumChargeHours: sku?.minimumChargeHours ?? null,
          size: sku?.size ?? null,
          areaM2: sku?.areaM2 ?? null,
          unitWeight: sku?.unitWeight ?? null,
          initialQuantity,
          onSiteQuantity,
          totalQuantity,
        };
      })
      .filter((row) => row.initialQuantity !== 0 || row.onSiteQuantity !== 0);

    const serial = serialAssetIds
      .filter((assetId) => assetsById.has(assetId))
      .map((assetId) => {
        const initialQuantity = serialInitialByAsset.get(assetId) ?? 0;
        const onSiteQuantity =
          (serialOnSiteByAsset.get(assetId) ?? 0) -
          (serialReturnedByAsset.get(assetId) ?? 0);
        const totalQuantity = initialQuantity + onSiteQuantity;
        const asset = assetsById.get(assetId);

        return {
          assetId,
          serialOrEngine: asset?.serialOrEngine ?? null,
          isDamaged: asset?.isDamaged ?? false,
          damageNote: asset?.damageNote ?? null,
          description: asset?.description ?? null,
          internalNumber: asset?.internalNumber ?? null,
          assetFamily: asset?.sku?.assetFamily ?? null,
          weight: asset?.weight ?? null,
          initialQuantity,
          onSiteQuantity,
          totalQuantity,
        };
      })
      .filter((row) => row.initialQuantity !== 0 || row.onSiteQuantity !== 0);

    return {
      warehouseId,
      month,
      monthStart: monthStart.toISOString(),
      bulk,
      serial,
    };
  }

  private sanitizeOwnerName(value: string) {
    return value
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }

  private padInternalNumber(value: number) {
    return String(value).padStart(4, '0');
  }

  private buildAssetPublicCode(
    assetFamilyCode: string,
    assetSubfamilyCode: string,
    ownerWarehouseId: string,
    internalNumber: number,
  ) {
    return `${assetFamilyCode}-${assetSubfamilyCode}-${ownerWarehouseId.slice(0, 4).toUpperCase()}-${this.padInternalNumber(internalNumber)}`;
  }

  private buildAssetFamilyCode(value: string) {
    return value
      .trim()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
  }

  private async resolveAssetSubfamily(
    input: { id?: string; code?: string; name?: string } | undefined,
    assetFamilyId: string,
    tx: Prisma.TransactionClient,
    skuId?: string,
  ) {
    if (!input && skuId) {
      const sku = await tx.sku.findUnique({
        where: { id: skuId },
        select: {
          assetFamilyId: true,
          assetSubfamily: {
            select: { id: true, code: true, active: true },
          },
        },
      });
      if (sku?.assetFamilyId === assetFamilyId && sku.assetSubfamily) {
        if (!sku.assetSubfamily.active) {
          throw new BadRequestException('Asset subfamily is archived');
        }
        return sku.assetSubfamily;
      }
    }

    if (input?.id) {
      const existing = await tx.assetSubfamily.findUnique({
        where: { id: input.id },
        select: { id: true, assetFamilyId: true, code: true, active: true },
      });
      if (!existing || existing.assetFamilyId !== assetFamilyId) {
        throw new BadRequestException('Asset subfamily does not belong to the asset family');
      }
      if (!existing.active) {
        throw new BadRequestException('Asset subfamily is archived');
      }
      return existing;
    }

    let name = input?.name?.trim().toUpperCase() || 'ESTÁNDAR';
    let code = this.buildAssetFamilyCode(input?.code ?? name);
    if (
      isJackIdentity(name) ||
      isJackIdentity(code) ||
      getCanonicalJackReference(name) ||
      getCanonicalJackReference(code)
    ) {
      const family = await tx.assetFamily.findUnique({
        where: { id: assetFamilyId },
        select: { code: true },
      });
      if (family?.code === 'ENCOFRADO') {
        if (!isCanonicalJackSubfamily(code) && !isCanonicalJackSubfamily(name)) {
          throw new BadRequestException(
            'La subfamilia válida es GATO. Extra corto, corto, mediano, largo y extra largo son referencias.',
          );
        }
        name = 'GATO';
        code = 'GATO';
      }
    }
    const existing = await tx.assetSubfamily.findUnique({
      where: { assetFamilyId_code: { assetFamilyId, code } },
      select: { id: true, assetFamilyId: true, code: true, active: true },
    });
    if (existing) {
      if (!existing.active) {
        throw new BadRequestException('Asset subfamily is archived');
      }
      return existing;
    }

    return tx.assetSubfamily.create({
      data: { assetFamilyId, code, name },
      select: { id: true, assetFamilyId: true, code: true, active: true },
    });
  }

  private async upsertProviderPriceIfProvided(
    price: number | undefined,
    ownerWarehouse: { id: string; name: string; type: WarehouseType },
    skuId: string,
    tx: Prisma.TransactionClient,
  ) {
    if (price === undefined) return null;
    if (ownerWarehouse.type !== WarehouseType.ALLY) {
      throw new BadRequestException('El costo proveedor solo aplica a bodegas proveedoras');
    }

    const row = await tx.providerSkuPrice.upsert({
      where: {
        providerWarehouseId_skuId: {
          providerWarehouseId: ownerWarehouse.id,
          skuId,
        },
      },
      create: { providerWarehouseId: ownerWarehouse.id, skuId, price },
      update: { price },
      select: { id: true, providerWarehouseId: true, skuId: true, price: true },
    });
    return { ...row, price: Number(row.price) };
  }

  private async resolveAssetFamily(
    input: { id?: string; code?: string; name?: string },
    controlType: SkuControlType,
    tx: Prisma.TransactionClient,
  ) {
    if (input.id) {
      const existing = await tx.assetFamily.findUnique({
        where: { id: input.id },
        select: { id: true, code: true, name: true, controlType: true },
      });
      if (!existing) {
        throw new NotFoundException('Asset family not found');
      }
      if (existing.controlType !== controlType) {
        throw new BadRequestException('Asset family controlType mismatch');
      }
      return existing;
    }

    const name = input.name?.trim();
    const code = input.code ? this.buildAssetFamilyCode(input.code) : name ? this.buildAssetFamilyCode(name) : '';

    if (!name && !code) {
      throw new BadRequestException('Asset family name or code is required');
    }

    if (code) {
      const existingByCode = await tx.assetFamily.findUnique({
        where: { code },
        select: { id: true, code: true, name: true, controlType: true },
      });
      if (existingByCode) {
        if (existingByCode.controlType !== controlType) {
          throw new BadRequestException('Asset family controlType mismatch');
        }
        return existingByCode;
      }
    }

    if (name) {
      const existingFamilies = await tx.assetFamily.findMany({
        where: { controlType },
        select: { id: true, code: true, name: true, controlType: true },
      });
      const normalizedName = normalizeAssetFamilyIdentity(name);
      const existingByName = existingFamilies.find(
        (family) => normalizeAssetFamilyIdentity(family.name) === normalizedName,
      );
      if (existingByName) {
        return existingByName;
      }
    }

    try {
      const created = await tx.assetFamily.create({
        data: {
          code: code || this.buildAssetFamilyCode(name ?? ''),
          name: name ?? code!,
          controlType,
        },
        select: { id: true, code: true, name: true, controlType: true },
      });
      return created;
    } catch (error) {
      // If a concurrent request creates the same family, resolve it instead of surfacing 500.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        if (code) {
          const concurrentByCode = await tx.assetFamily.findUnique({
            where: { code },
            select: { id: true, code: true, name: true, controlType: true },
          });
          if (concurrentByCode) {
            if (concurrentByCode.controlType !== controlType) {
              throw new BadRequestException('Asset family controlType mismatch');
            }
            return concurrentByCode;
          }
        }

        if (name) {
          const concurrentFamilies = await tx.assetFamily.findMany({
            where: { controlType },
            select: { id: true, code: true, name: true, controlType: true },
          });
          const normalizedName = normalizeAssetFamilyIdentity(name);
          const concurrentByName = concurrentFamilies.find(
            (family) => normalizeAssetFamilyIdentity(family.name) === normalizedName,
          );
          if (concurrentByName) {
            return concurrentByName;
          }
        }

        throw new BadRequestException('Asset family code already exists');
      }
      throw error;
    }
  }

  private assertBrandDiffersFromFamily(brand: string | undefined, familyName: string) {
    const normalizedBrand = brand ? normalizeAssetFamilyIdentity(brand) : '';
    if (
      normalizedBrand
      && normalizedBrand === normalizeAssetFamilyIdentity(familyName)
    ) {
      throw new BadRequestException(
        'La marca no puede tener el mismo nombre que la familia del equipo',
      );
    }
  }

  private async resolveSku(
    input: {
      isImplement?: boolean;
      isConsumable?: boolean;
      id?: string;
      name?: string;
      unitWeight?: number;
      price?: number;
      subrentalPrice?: number;
      replacementValue?: number;
      chargeType?: ChargeType;
      minimumChargeHours?: number;
      size?: string;
      lengthMeters?: number;
      closedLengthMeters?: number;
      extendedLengthMeters?: number;
      areaM2?: number;
      rentalQuantityBasis?: RentalQuantityBasis;
    },
    assetFamilyId: string,
    tx: Prisma.TransactionClient,
    assetSubfamilyId?: string | null,
  ) {
    if (input.isImplement !== undefined || input.isConsumable !== undefined) {
      const family = await tx.assetFamily.findUniqueOrThrow({ where: { id: assetFamilyId }, select: { controlType: true } });
      const previous = input.id ? await tx.sku.findUnique({ where: { id: input.id }, select: { isImplement: true, isConsumable: true } }) : null;
      validateImplementClassification(family.controlType, input.isImplement ?? previous?.isImplement ?? false,
        input.isConsumable ?? previous?.isConsumable ?? false);
    }
    if (input.id) {
      const existing = await tx.sku.findUnique({
        where: { id: input.id },
        select: {
          id: true,
          assetFamilyId: true,
          assetSubfamilyId: true,
          active: true,
          chargeType: true,
          areaM2: true,
          rentalQuantityBasis: true,
        },
      });
      if (!existing) {
        throw new NotFoundException('Sku not found');
      }
      if (existing.assetFamilyId !== assetFamilyId) {
        throw new BadRequestException('Sku does not belong to the asset family');
      }
      if (assetSubfamilyId && existing.assetSubfamilyId !== assetSubfamilyId) {
        throw new BadRequestException('Sku does not belong to the asset subfamily');
      }
      if (!existing.active) {
        throw new BadRequestException('Sku is archived');
      }
      const chargeConfig =
        input.chargeType !== undefined
          ? this.resolveChargeConfig(input.chargeType, input.minimumChargeHours)
          : null;
      if (input.rentalQuantityBasis && input.rentalQuantityBasis !== existing.rentalQuantityBasis) {
        throw new BadRequestException('La referencia ya existe con otra base de cobro. Revisa su configuración en la lista de precios.');
      }
      if (input.rentalQuantityBasis || input.areaM2 !== undefined || chargeConfig) {
        validateRentalQuantityBasis(existing.rentalQuantityBasis ?? 'UNIT', chargeConfig?.chargeType ?? existing.chargeType,
          'BULK', input.areaM2 ?? existing.areaM2);
      }
      return tx.sku.update({
        where: { id: existing.id },
        data: {
          price: input.price ?? undefined,
          subrentalPrice: input.subrentalPrice ?? undefined,
          replacementValue: input.replacementValue ?? undefined,
          chargeType: chargeConfig?.chargeType,
          minimumChargeHours: chargeConfig?.minimumChargeHours,
          size: this.resolveSkuSize(input.size) ?? undefined,
          lengthMeters: input.lengthMeters ?? undefined,
          closedLengthMeters: input.closedLengthMeters ?? undefined,
          extendedLengthMeters: input.extendedLengthMeters ?? undefined,
          areaM2: input.areaM2 ?? undefined,
          unitWeight: input.unitWeight ?? undefined,
          isImplement: input.isImplement,
          isConsumable: input.isConsumable,
        },
        select: { id: true },
      });
    }

    const name = input.name?.trim();
    if (!name) {
      throw new BadRequestException('Sku name is required');
    }

    const chargeConfig = this.resolveChargeConfig(input.chargeType, input.minimumChargeHours);

    validateRentalQuantityBasis(input.rentalQuantityBasis ?? 'UNIT', chargeConfig.chargeType, 'BULK', input.areaM2);
    return tx.sku.upsert({
      where: {
        assetFamilyId_name: {
          assetFamilyId,
          name,
        },
      },
      create: {
        name,
        isImplement: input.isImplement ?? false,
        isConsumable: input.isConsumable ?? false,
        assetFamilyId,
        assetSubfamilyId: assetSubfamilyId ?? null,
        price: input.price ?? null,
        subrentalPrice: input.subrentalPrice ?? null,
        replacementValue: input.replacementValue ?? null,
        chargeType: chargeConfig.chargeType,
        minimumChargeHours: chargeConfig.minimumChargeHours,
        size: this.resolveSkuSize(input.size),
        lengthMeters: input.lengthMeters ?? null,
        closedLengthMeters: input.closedLengthMeters ?? null,
        extendedLengthMeters: input.extendedLengthMeters ?? null,
        areaM2: input.areaM2 ?? null,
        rentalQuantityBasis: input.rentalQuantityBasis,
        unitWeight: input.unitWeight ?? null,
        active: true,
      },
      update: {
        assetSubfamilyId: assetSubfamilyId ?? undefined,
        isImplement: input.isImplement,
        isConsumable: input.isConsumable,
        price: input.price ?? undefined,
        subrentalPrice: input.subrentalPrice ?? undefined,
        replacementValue: input.replacementValue ?? undefined,
        chargeType: chargeConfig.chargeType,
        minimumChargeHours: chargeConfig.minimumChargeHours,
        size: this.resolveSkuSize(input.size) ?? undefined,
        lengthMeters: input.lengthMeters ?? undefined,
        closedLengthMeters: input.closedLengthMeters ?? undefined,
        extendedLengthMeters: input.extendedLengthMeters ?? undefined,
        areaM2: input.areaM2 ?? undefined,
        unitWeight: input.unitWeight ?? undefined,
        active: true,
      },
      select: { id: true },
    });
  }

  private async resolveBulkSku(
    input: {
      isImplement?: boolean;
      isConsumable?: boolean;
      id?: string;
      name?: string;
      unitWeight?: number;
      price?: number;
      subrentalPrice?: number;
      replacementValue?: number;
      chargeType?: ChargeType;
      minimumChargeHours?: number;
      size?: string;
      lengthMeters?: number;
      areaM2?: number;
      rentalQuantityBasis?: RentalQuantityBasis;
    },
    assetFamilyId: string,
    tx: Prisma.TransactionClient,
    assetSubfamilyId?: string | null,
  ) {
    if (input.id) {
      return this.resolveSku(input, assetFamilyId, tx, assetSubfamilyId);
    }

    let canonicalJack: CanonicalJackReference | null = null;
    if (assetSubfamilyId) {
      const subfamily = await tx.assetSubfamily.findUnique({
        where: { id: assetSubfamilyId },
        select: {
          code: true,
          name: true,
          assetFamily: { select: { code: true } },
        },
      });
      if (subfamily?.assetFamily.code === 'ENCOFRADO') {
        if (isCanonicalJackSubfamily(subfamily.code) || isCanonicalJackSubfamily(subfamily.name)) {
          canonicalJack = getCanonicalJackReference(input.name);
          if (!canonicalJack) {
            throw new BadRequestException(
              'Referencia de gato no permitida. Usa extra corto, corto, mediano, largo o extra largo.',
            );
          }
        } else if (isJackIdentity(subfamily.code) || isJackIdentity(subfamily.name)) {
          throw new BadRequestException(
            'La subfamilia válida es GATO. Extra corto, corto, mediano, largo y extra largo son referencias.',
          );
        }
      }
    }

    if (
      !canonicalJack &&
      (isJackIdentity(input.name) || getCanonicalJackReference(input.name))
    ) {
      const family = await tx.assetFamily.findUnique({
        where: { id: assetFamilyId },
        select: { code: true },
      });
      if (family?.code === 'ENCOFRADO') {
        throw new BadRequestException(
          'Selecciona la subfamilia GATO antes de crear una referencia de gato.',
        );
      }
    }

    const normalizedInput = normalizeBulkSkuInput(
      canonicalJack
        ? {
            ...input,
            name: canonicalJack.skuName,
            lengthMeters: canonicalJack.lengthMeters,
          }
        : input,
    );
    const canonicalName = bulkSkuCanonicalKey(normalizedInput);
    if (!canonicalName) {
      throw new BadRequestException('Sku name is required');
    }

    const familySkus = await tx.sku.findMany({
      where: { assetFamilyId },
      select: { id: true, name: true, lengthMeters: true },
    });
    const canonicalMatch = familySkus.find(
      (sku) =>
        bulkSkuCanonicalKey({
          name: sku.name,
          lengthMeters: sku.lengthMeters == null ? undefined : Number(sku.lengthMeters),
        }) === canonicalName,
    );

    if (canonicalMatch) {
      return this.resolveSku(
        { ...normalizedInput, id: canonicalMatch.id },
        assetFamilyId,
        tx,
        assetSubfamilyId,
      );
    }

    return this.resolveSku(normalizedInput, assetFamilyId, tx, assetSubfamilyId);
  }

  private resolveChargeConfig(chargeType?: ChargeType, minimumChargeHours?: number) {
    const resolvedChargeType = chargeType ?? ChargeType.DAY;
    if (resolvedChargeType === ChargeType.HOUR) {
      if (minimumChargeHours == null || minimumChargeHours <= 0) {
        throw new BadRequestException('minimumChargeHours is required when chargeType is HOUR');
      }
      return {
        chargeType: resolvedChargeType,
        minimumChargeHours,
      };
    }
    return {
      chargeType: resolvedChargeType,
      minimumChargeHours: null,
    };
  }

  private resolveSkuSize(size?: string) {
    const normalized = size?.trim().toUpperCase();
    if (!normalized) return null;

    const validSizes = new Set([
      'EXTRA PEQUEÑO',
      'PEQUEÑO',
      'MEDIANO',
      'GRANDE',
      'EXTRA GRANDE',
    ]);
    if (!validSizes.has(normalized)) {
      throw new BadRequestException('Tamaño de SKU invalido');
    }
    return normalized;
  }

  private compareSerialInventoryRows(
    a: { internalNumber?: number | null; serialOrEngine?: string | null },
    b: { internalNumber?: number | null; serialOrEngine?: string | null },
  ) {
    const aNumber = a.internalNumber;
    const bNumber = b.internalNumber;
    if (aNumber != null && bNumber != null && aNumber !== bNumber) {
      return aNumber - bNumber;
    }
    if (aNumber != null && bNumber == null) return -1;
    if (aNumber == null && bNumber != null) return 1;
    return (a.serialOrEngine ?? '').localeCompare(b.serialOrEngine ?? '', 'es', {
      numeric: true,
      sensitivity: 'base',
    });
  }

  private parseMonthStart(month: string) {
    const [year, monthPart] = month.split('-').map((value) => Number(value));
    if (!year || !monthPart || monthPart < 1 || monthPart > 12) {
      throw new BadRequestException('Invalid month format');
    }
    const monthStart = new Date(Date.UTC(year, monthPart - 1, 1, 0, 0, 0, 0));
    if (Number.isNaN(monthStart.getTime())) {
      throw new BadRequestException('Invalid month format');
    }
    return monthStart;
  }

  private async assertOwnerWarehousesExist(
    ownerWarehouseIds: string[], prismaClient: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    if (!ownerWarehouseIds.length) {
      return;
    }
    const warehouses = await prismaClient.warehouse.findMany({
      where: { id: { in: ownerWarehouseIds } },
      select: { id: true },
    });
    const foundIds = new Set(warehouses.map((warehouse) => warehouse.id));
    const missing = ownerWarehouseIds.filter((id) => !foundIds.has(id));
    if (missing.length) {
      throw new BadRequestException(`Owner warehouse not found: ${missing.join(', ')}`);
    }
  }

  async createProviderReceipts(payload: CreateProviderReceiptDto, userId: string) {
    const supplierWarehouse = await this.prisma.warehouse.findUnique({
      where: { id: payload.supplierWarehouseId },
      select: { id: true, name: true, type: true },
    });

    if (!supplierWarehouse) {
      throw new NotFoundException('Supplier warehouse not found');
    }

    if (supplierWarehouse.type !== 'ALLY') {
      throw new BadRequestException('Supplier warehouse must be ALLY');
    }

    const custodyWarehouse = await this.prisma.warehouse.findUnique({
      where: { id: payload.custodyWarehouseId },
      select: { id: true },
    });

    if (!custodyWarehouse) {
      throw new NotFoundException('Custody warehouse not found');
    }

    const skuIds = [...new Set(payload.items.map((item) => item.skuId))];
    const skus = await this.prisma.sku.findMany({
      where: { id: { in: skuIds } },
      select: {
        id: true,
        assetFamilyId: true,
        assetSubfamilyId: true,
        assetFamily: { select: { controlType: true, code: true } },
        assetSubfamily: { select: { code: true, active: true } },
      },
    });
    const skuById = new Map(skus.map((sku) => [sku.id, sku]));

    for (const item of payload.items) {
      const sku = skuById.get(item.skuId);
      if (!sku) {
        throw new BadRequestException(`Sku ${item.skuId} not found`);
      }
      if (sku.assetFamily.controlType !== 'SERIAL') {
        throw new BadRequestException(`Sku ${item.skuId} is not SERIAL`);
      }
      if (!sku.assetSubfamilyId || !sku.assetSubfamily) {
        throw new BadRequestException(`Sku ${item.skuId} has no asset subfamily`);
      }
      if (!sku.assetSubfamily.active) {
        throw new BadRequestException(`Sku ${item.skuId} has an archived asset subfamily`);
      }
    }

    const ownerCode = this.sanitizeOwnerName(supplierWarehouse.name);

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const createdAssets: Array<{ id: string }> = [];
          const createdLedger: Array<{ id: string }> = [];

          for (const item of payload.items) {
            const sku = skuById.get(item.skuId)!;
            const counter = await tx.assetInternalCounter.upsert({
              where: {
                ownerWarehouseId_assetSubfamilyId: {
                  ownerWarehouseId: supplierWarehouse.id,
                  assetSubfamilyId: sku.assetSubfamilyId!,
                },
              },
              create: {
                ownerWarehouseId: supplierWarehouse.id,
                assetSubfamilyId: sku.assetSubfamilyId!,
                nextNumber: 2,
              },
              update: {
                nextNumber: { increment: 1 },
              },
              select: { nextNumber: true },
            });
            const internalNumber = counter.nextNumber - 1;
            const serialOrEngine = `${ownerCode}-${this.padInternalNumber(internalNumber)}`;

            const asset = await tx.asset.create({
              data: {
                skuId: item.skuId,
                publicCode: this.buildAssetPublicCode(
                  sku.assetFamily.code,
                  sku.assetSubfamily!.code,
                  supplierWarehouse.id,
                  internalNumber,
                ),
                internalNumber,
                serialOrEngine,
                brand: item.brand ?? null,
                model: item.model ?? null,
                description: item.description ?? null,
                warehouseOwnerId: supplierWarehouse.id,
                warehouseCurrentId: custodyWarehouse.id,
                active: true,
              },
            });

            const ledger = await tx.stockLedger.create({
              data: {
                movementType: MovementType.ADJUST,
                warehouseId: custodyWarehouse.id,
                customerWorksiteId: null,
                skuId: null,
                assetId: asset.id,
                ownerWarehouseId: supplierWarehouse.id,
                quantity: 1,
                isOpeningBalance: true,
                createdBy: userId,
              },
            });

            createdAssets.push(asset);
            createdLedger.push(ledger);
          }

          return {
            count: createdAssets.length,
            assetIds: createdAssets.map((entry) => entry.id),
            ledgerIds: createdLedger.map((entry) => entry.id),
          };
        });
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002' &&
          attempt < 3
        ) {
          continue;
        }
        throw error;
      }
    }

    throw new Error('Failed to allocate internal numbers for provider receipts.');
  }
}
