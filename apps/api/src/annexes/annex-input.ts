import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import {
  modeSchema,
  groupSchema,
} from '../commercial-profiles/commercial-profile.input';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const id = z.string().trim().min(1).max(120);
const decimal = z.string().regex(/^\d{1,10}(\.\d{1,6})?$/);
const money = z.string().regex(/^\d{1,10}(\.\d{1,2})?$/);
const reason = z.string().trim().min(1).max(500);
const pricing = z
  .object({
    basePrice: money,
    // A manual increase belongs to this annex revision, never to the SKU/customer.
    basePriceOverride: money.optional(),
    discountPercent: decimal.optional(),
    effectivePrice: money.optional(),
    adjustmentReason: reason.optional(),
    adjustmentSource: z.enum(['MANUAL', 'CUSTOMER', 'WORKSITE']).optional(),
  })
  .strict()
  .refine(
    (p) => !(p.discountPercent !== undefined && p.effectivePrice !== undefined),
    'Usa descuento o precio efectivo, no ambos',
  )
  .transform((p) => {
    const raised = p.effectivePrice !== undefined &&
      new Prisma.Decimal(p.effectivePrice).gt(p.basePrice);
    const override = raised
      ? Prisma.Decimal.max(p.basePriceOverride ?? '0', p.effectivePrice!).toFixed(2)
      : p.basePriceOverride;
    if (override === undefined) return p;
    return {
      ...p,
      basePrice: Prisma.Decimal.max(p.basePrice, override).toFixed(2),
      basePriceOverride: override,
      adjustmentSource: 'MANUAL' as const,
    };
  });
const source = z
  .object({
    reference: id,
    documentId: z.string().uuid().optional(),
    documentNumber: z.string().max(120).optional(),
    origin: z.enum(['PHYSICAL', 'DIGITAL', 'INVENTORY']),
  })
  .strict();
const commercial = z
  .object({
    status: z.enum(['RESOLVED', 'REVIEW']),
    schemaVersion: z.literal(2).optional(),
    contextualZero: z.boolean().optional(),
    selectedModeId: z.string().uuid().optional(),
    minimumReview: z.boolean().optional(),
    parentDocumentItemId: id.optional(),
    frozenProfile: z
      .object({
        id,
        version: z.number().int(),
        effectiveFrom: date,
        groups: z.array(groupSchema).max(100),
        modes: z.array(modeSchema).max(100),
      })
      .strict()
      .optional(),
    catalog: z
      .object({ unit: z.string(), price: money.nullable() })
      .strict()
      .optional(),
    profileId: z.string().optional(),
    version: z.number().int().optional(),
    effectiveFrom: date.optional(),
    mode: modeSchema.optional(),
    basePrice: money.optional(),
    reason: z.string().optional(),
    parts: z
      .array(
        z
          .object({
            documentItemId: id,
            parentAssetId: id.optional(),
            parentDocumentItemId: id.optional(),
            assetId: id.optional(),
            skuId: id.optional(),
            familyId: id.optional(),
            accessoryId: id.optional(),
            label: z.string(),
            quantity: z.number().positive(),
            treatment: z.enum(['INCLUDED', 'INDEPENDENT', 'REVIEW']),
          })
          .strict(),
      )
      .max(1000),
  })
  .strict();
const includedIn = z
  .object({ assetId: id, label: z.string(), documentItemId: id })
  .strict();
const metering = z
  .object({
    minimumMeters: decimal,
    priorUnits: decimal.optional(),
    pricing,
    reports: z
      .array(z.object({ date, meters: decimal, source }).strict())
      .max(1000),
  })
  .strict();
const machineSchema = z
  .object({
    assetId: id,
    rentalId: id.optional(),
    commercial: commercial.optional(),
    includedIn: includedIn.optional(),
    label: z.string().trim().min(1).max(200),
    date,
    status: z.enum(['REPORTED', 'NO_WORK', 'PENDING']),
    confirmationReason: reason.optional(),
    reports: z
      .array(
        z
          .object({
            source,
            employeeId: id,
            hours: decimal,
          })
          .strict(),
      )
      .max(100),
    pricing,
    waiverReason: reason.optional(),
  })
  .strict();
const baseRentalSchema = z
  .object({
    id,
    skuId: id,
    label: z.string().trim().min(1).max(200),
    assetId: id.optional(),
    accessoryId: id.optional(),
    commercialInterval: z
      .object({ from: date, to: date, rentalId: id })
      .strict()
      .optional(),
    minimumHistoryRanges: z
      .array(z.object({ from: date, to: date, rentalId: id }).strict())
      .max(1000)
      .optional(),
    deliveredOn: date,
    billingStartsOn: date.optional(),
    billingStartExclusive: z.boolean().optional(),
    quantity: decimal,
    billingAreaM2: decimal.optional(),
    source,
    returns: z
      .array(
        z
          .object({
            date,
            billingCutoffDate: date.optional(),
            loss: z.boolean().optional(),
            continuesRental: z.boolean().optional(),
            quantity: decimal,
            source,
          })
          .strict(),
      )
      .max(200),
    pricing,
    commercial: commercial.optional(),
    includedIn: includedIn.optional(),
    metering: metering.optional(),
    allowsCutting: z.boolean().optional(),
    priorBillableDays: decimal.optional(),
    cutting: z
      .object({
        minimumMeters: decimal,
        pricing,
        reports: z
          .array(z.object({ date, meters: decimal, source }).strict())
          .max(1000),
      })
      .strict()
      .optional(),
    waivedDays: z.array(z.object({ date, reason }).strict()).max(31),
    dayAdjustments: z
      .array(
        z
          .object({
            from: date,
            to: date,
            days: z.number().int().min(0).max(999),
            quantity: decimal,
          })
          .strict(),
      )
      .max(31)
      .optional(),
  })
  .strict();
const rentalSchema = baseRentalSchema
  .extend({
    modeArchive: z
      .object({
        metering: metering.optional(),
        dayAdjustments: baseRentalSchema.shape.dayAdjustments,
        waivedDays: baseRentalSchema.shape.waivedDays.optional(),
        machineDays: z.array(machineSchema).max(31).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
const transportCharge = z
  .object({
    quantity: z.string().regex(/^\d{1,4}$/),
    unitPrice: money,
  })
  .strict();
export const annexInputSchema = z
  .object({
    // Decisions for subsequent cuts, saved with the revision that authorized them.
    worksiteRates: z.array(z.object({
      skuId: z.string().uuid(),
      quantityBasis: z.enum(['UNIT', 'AREA_M2']),
      unitPrice: money.nullable(),
      tablePrice: pricing.optional(),
      thisCutOnly: z.literal(true).optional(),
    }).strict().refine(
            (rate) => Number(rate.tablePrice?.discountPercent ?? 0) <= 100, 'El descuento debe estar entre 0 y 100')
      .refine(
            (rate) => !(rate.tablePrice && rate.thisCutOnly) &&
      (rate.unitPrice === null || (!rate.tablePrice && !rate.thisCutOnly)),
      'Selecciona una sola regla de precio por referencia')).max(500).refine(
        (rates) => new Set(rates.map((rate) => rate.skuId + ':' + rate.quantityBasis)).size === rates.length,
      'Tarifa de obra duplicada para la misma referencia y unidad de cobro',
    ).optional(),
    additionalCharges: z
      .array(
        z
          .object({
            id: id,
            skuId: z.string().uuid().optional(),
            assetId: z.string().uuid().optional(),
            type: z.enum(['REPAIR', 'REPLACEMENT']),
            description: z.string().trim().min(1).max(300),
            quantity: z.string().regex(/^\d{1,4}$/),
            unitPrice: money,
            inventoryLoss: z.object({
              lossId: z.string().uuid().optional(),
              ownerWarehouseId: z.string().uuid(),
              date,
              reason: z.string().trim().min(5).max(500),
              responsible: z.string().trim().min(2).max(160),
            }).strict().optional(),
          })
          .strict(),
      )
      .max(200)
      .refine(
        (rows) => new Set(rows.map((row) => row.id)).size === rows.length,
        'Identificadores duplicados',
      )
      .optional(),
    observations: z.string().max(5000).optional(),
    transport: z
      .object({
        outbound: transportCharge,
        return: transportCharge,
        rows: z
          .array(
            z
              .object({
                id,
                direction: z.enum(['outbound', 'return']),
                description: z.string().trim().min(1).max(300),
                quantity: z.string().regex(/^\d{1,4}$/),
                unitPrice: money,
              })
              .strict(),
          )
          .max(200)
          .refine(
            (rows) => new Set(rows.map((row) => row.id)).size === rows.length,
            'Identificadores duplicados',
          )
          .optional(),
      })
      .strict()
      .optional(),
    sourceCorrectionVersion: z.number().int().nonnegative().optional(),
    period: z.object({ from: date, to: date, through: date }).strict(),
    policy: z
      .object({
        version: id,
        vatPercent: z.union([z.literal(0), z.literal(19)]).optional(),
        includeReturnDay: z.boolean(),
        excludedWeekdays: z.array(z.number().int().min(0).max(6)).max(7),
        excludeHolidays: z.boolean(),
        holidays: z.array(date).max(31),
        holidayCalendarConfirmed: z.boolean(),
        minimumHoursPerMachineDay: decimal,
        minimumHoursByAsset: z.record(id, decimal).optional(),
        minimumDaysByRental: z
          .record(id, z.number().int().min(0).max(999))
          .optional(),
        minimumDaysBySku: z
          .record(id, z.number().int().min(0).max(999))
          .optional(),
        rememberMinimums: z
          .object({
            days: z.record(id, z.number().int().min(0).max(999)),
            hours: z.record(
              id,
              decimal.refine((value) => Number(value) <= 24, 'Máximo 24 horas'),
            ),
          })
          .strict()
          .optional(),
      })
      .strict(),
    rentals: z.array(rentalSchema).max(500),
    machineDays: z
      .array(
        machineSchema
          .extend({ rentalContext: rentalSchema.optional() })
          .strict(),
      )
      .max(3000),
  })
  .strict();
export type AnnexInput = z.infer<typeof annexInputSchema>;
export function parseAnnexInput(value: unknown): AnnexInput {
  const parsed = annexInputSchema.safeParse(value);
  if (!parsed.success)
    throw new BadRequestException(
      parsed.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; '),
    );
  return parsed.data;
}

export function defaultAnnexPolicy(): AnnexInput['policy'] {
  return {
    version: 'REV-INITIAL-1',
    vatPercent: 19,
    includeReturnDay: true,
    excludedWeekdays: [],
    excludeHolidays: false,
    holidays: [],
    holidayCalendarConfirmed: false,
    minimumHoursPerMachineDay: '6',
  };
}
