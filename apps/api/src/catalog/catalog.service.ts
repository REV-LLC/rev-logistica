import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { UpdateCatalogOptionsDto } from './dto/update-catalog-options.dto';

import { CATALOG_GROUP_DEFINITIONS } from './catalog-groups';

export const CATALOG_GROUPS = CATALOG_GROUP_DEFINITIONS.map(group => group.key);
const CATALOG_GROUP_SET = new Set<string>(CATALOG_GROUPS);

@Injectable()
export class CatalogService {
  constructor(private readonly prisma: PrismaService) {}

  listGroups() {
    return CATALOG_GROUP_DEFINITIONS;
  }

  async listPublicOptions() {
    return this.listOptions('CONTACT_TYPES');
  }

  async listOptions(groupKey?: string) {
    if (groupKey && !CATALOG_GROUP_SET.has(groupKey)) {
      throw new BadRequestException('Grupo de catalogo invalido');
    }

    const options = await this.prisma.catalogOption.findMany({
      where: groupKey ? { groupKey } : { groupKey: { in: [...CATALOG_GROUPS] } },
      orderBy: [{ groupKey: 'asc' }, { sortOrder: 'asc' }, { label: 'asc' }],
      select: {
        id: true,
        groupKey: true,
        value: true,
        label: true,
        sortOrder: true,
        active: true,
      },
    });

    return options;
  }

  async replaceOptions(groupKey: string, payload: UpdateCatalogOptionsDto) {
    if (!CATALOG_GROUP_SET.has(groupKey)) {
      throw new BadRequestException('Grupo de catalogo invalido');
    }

    const group = CATALOG_GROUP_DEFINITIONS.find(item => item.key === groupKey)!;
    const normalized = payload.options.map((option, index) => {
      const value = /^(BULK_|SERIAL_ASSET_BRANDS$|EQUIPMENT_FUELS$|EQUIPMENT_SIZES$|VEHICLE_TYPES$)/.test(groupKey) ? option.value.trim().toUpperCase() : option.value.trim();
      const label = option.label?.trim() || value;
      if (!group.allowCustom && !group.values?.includes(value)) {
        throw new BadRequestException(`El código ${value} no es válido para este proceso`);
      }
      if (!value) {
        throw new BadRequestException('Las opciones no pueden estar vacias');
      }
      return {
        value,
        label,
        active: option.active ?? true,
        sortOrder: (index + 1) * 10,
      };
    });

    if (!normalized.some(option => option.active)) {
      throw new BadRequestException('Debe quedar al menos una opción activa');
    }
    const repeated = new Set<string>();
    normalized.forEach((option) => {
      if (repeated.has(option.value)) {
        throw new BadRequestException(`Opcion repetida: ${option.value}`);
      }
      repeated.add(option.value);
    });

    await this.prisma.$transaction(async (tx) => {
      await tx.catalogOption.deleteMany({ where: { groupKey } });
      await tx.catalogOption.createMany({
        data: normalized.map((option) => ({
          groupKey,
          value: option.value,
          label: option.label,
          active: option.active,
          sortOrder: option.sortOrder,
        })),
      });
    });

    return this.listOptions(groupKey);
  }
}
