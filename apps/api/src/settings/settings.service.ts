import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { APP_SETTING_DEFINITIONS, AppSettingKey } from './settings.constants';
import { validateWorkSchedule, WORK_SCHEDULE_KEY } from './work-schedule';

@Injectable()
export class SettingsService {
  constructor(private readonly prisma: PrismaService) {}

  async get<T extends boolean | number | string>(key: AppSettingKey): Promise<T> {
    const definition = APP_SETTING_DEFINITIONS[key];
    const row = await this.prisma.appSetting.findUnique({ where: { key }, select: { value: true } });
    return (row?.value ?? definition.defaultValue) as T;
  }

  async list(category?: string) {
    const keys = (Object.keys(APP_SETTING_DEFINITIONS) as AppSettingKey[])
      .filter((key) => !category || APP_SETTING_DEFINITIONS[key].category === category.toUpperCase());
    const rows = await this.prisma.appSetting.findMany({ where: { key: { in: keys } } });
    const byKey = new Map(rows.map((row) => [row.key, row]));
    return keys.map((key) => {
      const definition = APP_SETTING_DEFINITIONS[key];
      const row = byKey.get(key);
      return {
        key, value: row?.value ?? definition.defaultValue, category: definition.category,
        description: definition.description, updatedAt: row?.updatedAt ?? null,
      };
    });
  }

  async update(values: Record<string, unknown>, userId: string) {
    const entries = Object.entries(values);
    if (!entries.length) throw new BadRequestException('At least one setting is required');
    for (const [key, value] of entries) this.validate(key, value);

    await this.prisma.$transaction(async (tx) => {
      for (const [key, value] of entries) {
        const definition = APP_SETTING_DEFINITIONS[key as AppSettingKey];
        const existing = await tx.appSetting.findUnique({ where: { key }, select: { value: true } });
        const jsonValue = value as Prisma.InputJsonValue;
        await tx.appSetting.upsert({
          where: { key },
          create: { key, value: jsonValue, category: definition.category, description: definition.description },
          update: { value: jsonValue, category: definition.category, description: definition.description },
        });
        await tx.appSettingAudit.create({
          data: { settingKey: key, oldValue: existing?.value ?? Prisma.JsonNull, newValue: jsonValue, updatedByUserId: userId },
        });
      }
    });
    return this.list();
  }

  private validate(key: string, value: unknown) {
    if (key === 'pending.guide_alert_hector_user_id' && value !== '' && (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value))) throw new BadRequestException('Selecciona el UUID del usuario de Héctor');
    if (key === 'pending.holiday_calendar') {
      const calendar = value as {year?:unknown;dates?:unknown}|null;
      if (!calendar || typeof calendar!=='object' || Array.isArray(calendar) || Object.keys(calendar).some(k=>k!=='year'&&k!=='dates') || !Number.isInteger(calendar.year) || !Array.isArray(calendar.dates) || calendar.dates.length>366 || (calendar.year===0 && calendar.dates.length) || (calendar.year!==0 && (Number(calendar.year)<1900||Number(calendar.year)>9999)) || calendar.dates.some((d:unknown)=>typeof d!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(d)||!d.startsWith(`${calendar.year}-`)||Number.isNaN(Date.parse(d))||new Date(d).toISOString().slice(0,10)!==d)) throw new BadRequestException('Indica el año y fechas civiles válidas para los descansos adicionales');
      return;
    }
    if (key === WORK_SCHEDULE_KEY) {
      validateWorkSchedule(value);
      return;
    }
    const definition = APP_SETTING_DEFINITIONS[key as AppSettingKey];
    if (!definition) throw new BadRequestException(`Unknown setting: ${key}`);
    if (typeof value !== typeof definition.defaultValue) throw new BadRequestException(`Invalid value for ${key}`);
    if (typeof value === 'number') {
      const numericDefinition = definition as { min?: number; max?: number };
      if (!Number.isFinite(value) || (numericDefinition.min != null && value < numericDefinition.min)
        || (numericDefinition.max != null && value > numericDefinition.max)) {
        throw new BadRequestException(`Value out of range for ${key}`);
      }
    }
    if (typeof value === 'string') {
      const stringDefinition = definition as { minLength?: number; maxLength?: number };
      const normalizedValue = value.trim();
      if ((stringDefinition.minLength != null && normalizedValue.length < stringDefinition.minLength)
        || (stringDefinition.maxLength != null && normalizedValue.length > stringDefinition.maxLength)) {
        throw new BadRequestException(`Invalid length for ${key}`);
      }
    }
  }
}
