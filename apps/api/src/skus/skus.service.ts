import { BadRequestException, Injectable, NotFoundException, Optional, Logger } from '@nestjs/common';
import { ChargeType, RentalQuantityBasis, Prisma, SkuControlType, WarehouseType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { InventoryService } from '../inventory/inventory.service';
import { validateRentalQuantityBasis } from './rental-quantity-basis';
import { validateImplementClassification } from '../inventory/implement-classification';

@Injectable()
export class SkusService {
  constructor(private readonly prisma: PrismaService, @Optional() private readonly inventory?: InventoryService) {}

  async listSkus(params: {
    search?: string;
    controlType?: SkuControlType;
    assetFamilyId?: string;
    assetSubfamilyId?: string;
    ownOnly?: boolean;
  }) {
    const where: Prisma.SkuWhereInput = {};

    if (params.search) {
      where.OR = [
        { name: { contains: params.search, mode: 'insensitive' } },
        { assetFamily: { is: { name: { contains: params.search, mode: 'insensitive' } } } },
      ];
    }

    if (params.controlType) {
      where.assetFamily = { is: { controlType: params.controlType } };
    }

    if (params.assetFamilyId) {
      where.assetFamilyId = params.assetFamilyId;
    }

    if (params.assetSubfamilyId) {
      where.assetSubfamilyId = params.assetSubfamilyId;
    }

    if (params.ownOnly) {
      // Ownership is independent of the equipment's current physical location.
      where.AND = [{ OR: [
        { assetFamily: { is: { controlType: SkuControlType.SERIAL } }, assets: { some: { deletedAt: null, warehouseOwner: { is: { type: WarehouseType.OWN } } } } },
        { assetFamily: { is: { controlType: SkuControlType.BULK } }, ledger: { some: { ownerWarehouse: { is: { type: WarehouseType.OWN } } } } },
      ] }];
    }

    const items = await this.prisma.sku.findMany({
      where,
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        imageUrl: true,
        assetFamilyId: true,
        assetSubfamilyId: true,
        price: true,
        subrentalPrice: true,
        replacementValue: true,
        chargeType: true,
        minimumChargeHours: true,
        size: true,
        lengthMeters: true,
        closedLengthMeters: true,
        extendedLengthMeters: true,
        areaM2: true,
        rentalQuantityBasis: true,
        unitWeight: true,
        active: true,
        isImplement: true,
        isConsumable: true,
        createdAt: true,
        assetFamily: {
          select: {
            id: true,
            code: true,
            name: true,
            controlType: true,
          },
        },
        assetSubfamily: {
          select: {
            id: true,
            assetFamilyId: true,
            code: true,
            name: true,
            active: true,
          },
        },
      },
    });

    return items.map((item) => ({
      ...item,
      controlType: item.assetFamily.controlType,
      category: item.assetFamily.name,
    }));
  }

  async listUnits() {
    const rows = await this.prisma.catalogOption.findMany({ where: { groupKey: 'WEIGHT_UNITS', active: true }, orderBy: { sortOrder: 'asc' } });
    return rows.map(row => row.value);
  }
  async getSku(id: string) {
    const sku = await this.prisma.sku.findUnique({ where: { id }, include: { assetFamily: true, assetSubfamily: true } });
    if (!sku) throw new NotFoundException('Referencia no encontrada.');
    return { ...sku, controlType: sku.assetFamily.controlType, category: sku.assetFamily.name };
  }

  async listProviderPrices(params: { providerWarehouseId?: string; skuId?: string }) {
    const rows = await this.prisma.providerSkuPrice.findMany({
      where: {
        providerWarehouseId: params.providerWarehouseId,
        skuId: params.skuId,
      },
      orderBy: [
        { providerWarehouse: { name: 'asc' } },
        { sku: { name: 'asc' } },
      ],
      select: {
        id: true,
        providerWarehouseId: true,
        skuId: true,
        price: true,
        createdAt: true,
        updatedAt: true,
        providerWarehouse: { select: { name: true, type: true } },
        sku: { select: { name: true } },
      },
    });

    return rows.map((row) => ({ ...row, price: Number(row.price) }));
  }

  async upsertProviderPrice(skuId: string, providerWarehouseId: string, price: number) {
    const [sku, providerWarehouse] = await Promise.all([
      this.prisma.sku.findUnique({ where: { id: skuId }, select: { id: true, active: true } }),
      this.prisma.warehouse.findUnique({
        where: { id: providerWarehouseId },
        select: { id: true, name: true, type: true, active: true },
      }),
    ]);
    if (!sku || !sku.active) throw new NotFoundException('SKU activo no encontrado');
    if (!providerWarehouse || !providerWarehouse.active) {
      throw new NotFoundException('Bodega proveedora activa no encontrada');
    }
    if (providerWarehouse.type !== WarehouseType.ALLY) {
      throw new BadRequestException('El costo proveedor solo aplica a bodegas proveedoras');
    }

    const row = await this.prisma.providerSkuPrice.upsert({
      where: { providerWarehouseId_skuId: { providerWarehouseId, skuId } },
      create: { providerWarehouseId, skuId, price },
      update: { price },
      select: {
        id: true,
        providerWarehouseId: true,
        skuId: true,
        price: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    return { ...row, price: Number(row.price) };
  }

  async deleteProviderPrice(skuId: string, providerWarehouseId: string) {
    const existing = await this.prisma.providerSkuPrice.findUnique({
      where: { providerWarehouseId_skuId: { providerWarehouseId, skuId } },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException('Costo proveedor no encontrado');
    await this.prisma.providerSkuPrice.delete({ where: { id: existing.id } });
    return { deleted: true, skuId, providerWarehouseId };
  }

  async createSku(payload: {
    isImplement?: boolean;
    isConsumable?: boolean;
    name: string;
    imageUrl?: string;
    assetFamilyId: string;
    assetSubfamilyId?: string;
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
    unitWeight?: number;
    active?: boolean;
  }) {
    const assetFamily = await this.prisma.assetFamily.findUnique({
      where: { id: payload.assetFamilyId },
      select: { id: true, controlType: true, code: true, name: true },
    });
    if (!assetFamily) {
      throw new BadRequestException('Asset family not found');
    }
    const assetSubfamilyId = await this.resolveAssetSubfamilyId(
      assetFamily,
      payload.assetSubfamilyId,
    );
    validateImplementClassification(assetFamily.controlType, payload.isImplement ?? false, payload.isConsumable ?? false);

    const chargeConfig = this.resolveCreateChargeConfig(payload.chargeType, payload.minimumChargeHours);
    validateRentalQuantityBasis(payload.rentalQuantityBasis ?? 'UNIT', chargeConfig.chargeType, assetFamily.controlType, payload.areaM2);

    try {
      const created = await this.prisma.sku.create({
        data: {
          name: payload.name.trim(),
          imageUrl: payload.imageUrl ?? null,
          assetFamilyId: payload.assetFamilyId,
          assetSubfamilyId,
          price: payload.price ?? null,
          subrentalPrice: payload.subrentalPrice ?? null,
          replacementValue: payload.replacementValue ?? null,
          chargeType: chargeConfig.chargeType,
          minimumChargeHours: chargeConfig.minimumChargeHours,
          size: this.resolveSkuSize(payload.size),
          lengthMeters: payload.lengthMeters ?? null,
          closedLengthMeters: payload.closedLengthMeters ?? null,
          extendedLengthMeters: payload.extendedLengthMeters ?? null,
          areaM2: payload.areaM2 ?? null,
          rentalQuantityBasis: payload.rentalQuantityBasis ?? RentalQuantityBasis.UNIT,
          unitWeight: payload.unitWeight ?? null,
          active: payload.active ?? true,
          isImplement: payload.isImplement ?? false,
          isConsumable: payload.isConsumable ?? false,
        },
        select: {
          id: true,
          name: true,
          imageUrl: true,
          assetFamilyId: true,
          assetSubfamilyId: true,
          price: true,
          subrentalPrice: true,
          replacementValue: true,
          chargeType: true,
          minimumChargeHours: true,
          size: true,
          lengthMeters: true,
          closedLengthMeters: true,
          extendedLengthMeters: true,
          areaM2: true,
          rentalQuantityBasis: true,
          unitWeight: true,
          active: true,
          createdAt: true,
          assetFamily: {
            select: {
              id: true,
              code: true,
              name: true,
              controlType: true,
            },
          },
          assetSubfamily: {
            select: {
              id: true,
              assetFamilyId: true,
              code: true,
              name: true,
              active: true,
            },
          },
        },
      });

      return { ...created, controlType: created.assetFamily.controlType, category: created.assetFamily.name };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new BadRequestException('Sku name already exists');
      }
      throw error;
    }
  }

  async updateSku(
    skuId: string,
    payload: {
      isImplement?: boolean;
      isConsumable?: boolean;
      name?: string;
      imageUrl?: string;
      assetFamilyId?: string;
      assetSubfamilyId?: string;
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
      unitWeight?: number;
      active?: boolean;
    },
  ) {
    const sku = await this.prisma.sku.findUnique({
      where: { id: skuId },
      select: {
        id: true,
        assetFamilyId: true,
        assetSubfamilyId: true,
        chargeType: true,
        rentalQuantityBasis: true,
        areaM2: true,
        minimumChargeHours: true,
        isImplement: true,
        isConsumable: true,
      },
    });

    if (!sku) {
      throw new NotFoundException('Sku not found');
    }

    const targetAssetFamily = await this.prisma.assetFamily.findUnique({
      where: { id: payload.assetFamilyId ?? sku.assetFamilyId },
      select: { id: true, controlType: true, code: true, name: true },
    });
    if (!targetAssetFamily) {
      throw new BadRequestException('Asset family not found');
    }
    validateImplementClassification(targetAssetFamily.controlType,
      payload.isImplement ?? sku.isImplement, payload.isConsumable ?? sku.isConsumable);
    const assetSubfamilyId =
      payload.assetFamilyId || payload.assetSubfamilyId
        ? await this.resolveAssetSubfamilyId(targetAssetFamily, payload.assetSubfamilyId)
        : sku.assetSubfamilyId;

    const chargeConfig = this.resolveUpdateChargeConfig(
      payload.chargeType,
      payload.minimumChargeHours,
      sku.chargeType,
      sku.minimumChargeHours == null ? null : Number(sku.minimumChargeHours),
    );
    validateRentalQuantityBasis(payload.rentalQuantityBasis ?? sku.rentalQuantityBasis ?? 'UNIT',
      payload.chargeType ?? sku.chargeType, targetAssetFamily.controlType, payload.areaM2 ?? sku.areaM2);

    try {
      const updated = await this.prisma.sku.update({
        where: { id: skuId },
        data: {
          name: payload.name?.trim(),
          imageUrl: payload.imageUrl ?? undefined,
          assetFamilyId: payload.assetFamilyId ?? undefined,
          assetSubfamilyId,
          price: payload.price ?? undefined,
          subrentalPrice: payload.subrentalPrice ?? undefined,
          replacementValue: payload.replacementValue ?? undefined,
          chargeType: chargeConfig.chargeType,
          minimumChargeHours: chargeConfig.minimumChargeHours,
          size: payload.size === undefined ? undefined : this.resolveSkuSize(payload.size),
          lengthMeters: payload.lengthMeters ?? undefined,
          closedLengthMeters: payload.closedLengthMeters ?? undefined,
          extendedLengthMeters: payload.extendedLengthMeters ?? undefined,
          areaM2: payload.areaM2 ?? undefined,
          rentalQuantityBasis: payload.rentalQuantityBasis,
          unitWeight: payload.unitWeight ?? undefined,
          active: payload.active,
          isImplement: payload.isImplement,
          isConsumable: payload.isConsumable,
        },
        select: {
          id: true,
          name: true,
          imageUrl: true,
          assetFamilyId: true,
          assetSubfamilyId: true,
          price: true,
          subrentalPrice: true,
          replacementValue: true,
          chargeType: true,
          minimumChargeHours: true,
          size: true,
          lengthMeters: true,
          closedLengthMeters: true,
          extendedLengthMeters: true,
          areaM2: true,
          rentalQuantityBasis: true,
          unitWeight: true,
          active: true,
          createdAt: true,
          assetFamily: {
            select: {
              id: true,
              code: true,
              name: true,
              controlType: true,
            },
          },
          assetSubfamily: {
            select: {
              id: true,
              assetFamilyId: true,
              code: true,
              name: true,
              active: true,
            },
          },
        },
      });

      if (payload.imageUrl !== undefined && this.inventory) {
        // Images are shared by SKU across owners and physical locations.
        const locations = await this.prisma.stockLedger.findMany({
          where: { skuId }, distinct: ['warehouseId', 'ownerWarehouseId', 'customerWorksiteId'],
          select: { warehouseId: true, ownerWarehouseId: true, customerWorksiteId: true },
        });
        const warehouses = [...new Set(locations.flatMap(row => [row.warehouseId, row.ownerWarehouseId]).filter((id): id is string => Boolean(id)))];
        const worksites = [...new Set(locations.map(row => row.customerWorksiteId).filter((id): id is string => Boolean(id)))];
        await Promise.all([
          this.inventory.invalidateDocumentMovementCaches(warehouses, null),
          ...worksites.map(id => this.inventory!.invalidateDocumentMovementCaches([], id)),
        ]).catch(() => new Logger(SkusService.name).warn('Imagen guardada; la caché se actualizará al vencer su TTL'));
      }
      return { ...updated, controlType: updated.assetFamily.controlType, category: updated.assetFamily.name };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new BadRequestException('Sku name already exists');
      }
      throw error;
    }
  }

  async deleteSku(skuId: string) {
    const sku = await this.prisma.sku.findUnique({
      where: { id: skuId },
      select: { id: true },
    });

    if (!sku) {
      throw new NotFoundException('Sku not found');
    }

    const [assetsCount, ledgerCount, documentItemsCount, kitEntriesCount] = await Promise.all([
      this.prisma.asset.count({ where: { skuId } }),
      this.prisma.stockLedger.count({ where: { skuId } }),
      this.prisma.documentItem.count({ where: { skuId } }),
      this.prisma.bulkKitEntry.count({ where: { skuId } }),
    ]);

    if (kitEntriesCount) {
      throw new BadRequestException('Esta referencia pertenece a un conjunto. Retírala de la plantilla antes de eliminarla.');
    }

    if (assetsCount || ledgerCount || documentItemsCount) {
      throw new BadRequestException(
        'Cannot delete sku with existing assets or ledger/documents',
      );
    }

    try {
      return await this.prisma.sku.delete({ where: { id: skuId } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
        throw new BadRequestException('La referencia está en uso. Actualiza el catálogo antes de eliminarla.');
      }
      throw error;
    }
  }

  private resolveCreateChargeConfig(chargeType?: ChargeType, minimumChargeHours?: number) {
    const resolvedChargeType = chargeType ?? ChargeType.DAY;
    if (resolvedChargeType === ChargeType.HOUR) {
      if (minimumChargeHours == null || minimumChargeHours <= 0) {
        throw new BadRequestException('minimumChargeHours is required when chargeType is HOUR');
      }
      return { chargeType: resolvedChargeType, minimumChargeHours };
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

  private async resolveAssetSubfamilyId(
    assetFamily: { id: string; controlType: SkuControlType },
    requestedId?: string,
  ) {
    if (assetFamily.controlType === SkuControlType.BULK) {
      if (requestedId) {
        throw new BadRequestException('Bulk SKUs do not use asset subfamilies');
      }
      return null;
    }

    if (requestedId) {
      const requested = await this.prisma.assetSubfamily.findUnique({
        where: { id: requestedId },
        select: { id: true, assetFamilyId: true, active: true },
      });
      if (!requested || requested.assetFamilyId !== assetFamily.id) {
        throw new BadRequestException('Asset subfamily does not belong to the asset family');
      }
      if (!requested.active) {
        throw new BadRequestException('Asset subfamily is archived');
      }
      return requested.id;
    }

    const standard = await this.prisma.assetSubfamily.upsert({
      where: {
        assetFamilyId_code: {
          assetFamilyId: assetFamily.id,
          code: 'ESTANDAR',
        },
      },
      create: {
        assetFamilyId: assetFamily.id,
        code: 'ESTANDAR',
        name: 'ESTÁNDAR',
      },
      update: { active: true },
      select: { id: true },
    });
    return standard.id;
  }

  private resolveUpdateChargeConfig(
    chargeType: ChargeType | undefined,
    minimumChargeHours: number | undefined,
    currentChargeType: ChargeType,
    currentMinimumChargeHours: number | null,
  ) {
    if (chargeType == null && minimumChargeHours == null) {
      return {
        chargeType: undefined,
        minimumChargeHours: undefined,
      };
    }

    const resolvedChargeType = chargeType ?? currentChargeType;
    const resolvedMinimum =
      minimumChargeHours !== undefined ? minimumChargeHours : currentMinimumChargeHours;

    if (resolvedChargeType === ChargeType.HOUR) {
      if (resolvedMinimum == null || resolvedMinimum <= 0) {
        throw new BadRequestException('minimumChargeHours is required when chargeType is HOUR');
      }
      return { chargeType: resolvedChargeType, minimumChargeHours: resolvedMinimum };
    }

    return { chargeType: resolvedChargeType, minimumChargeHours: null };
  }
}
