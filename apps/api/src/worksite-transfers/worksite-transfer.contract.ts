import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  correctionHash,
  jsonValue,
} from '../documents/remission-correction.contract';
export { correctionHash as transferHash, jsonValue };

const quantity = z
  .string()
  .regex(/^\d{1,10}(?:\.\d{1,6})?$/)
  .refine((value) => Number(value) > 0);
const openingReview = z
  .object({
    destinationSiteId: z.string().uuid(),
    originalDeliveredOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    billingStartsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    ownerWarehouseId: z.string().uuid(),
    acknowledgeImportedDate: z.literal(true),
  })
  .strict();
const instant = z.string().datetime({ offset: true });
export const dispatchTransferSchema = z
  .object({
    requestId: z.string().uuid(),
    mode: z.enum(['CORRECTION', 'PHYSICAL']),
    originSiteId: z.string().uuid(),
    destinationSiteId: z.string().uuid(),
    reason: z.string().trim().min(10).max(2000),
    departedAt: instant.optional(),
    arrivedAt: instant.optional(),
    items: z
      .array(
        z
          .object({
            sourceLedgerId: z.string().uuid(),
            quantity,
            openingReview: openingReview.optional(),
          })
          .strict(),
      )
      .min(1)
      .max(20),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.mode === 'CORRECTION' && (value.departedAt || value.arrivedAt))
      ctx.addIssue({
        code: 'custom',
        message:
          'La corrección conserva las fechas originales; no acepta fechas nuevas.',
      });
    if (value.mode === 'PHYSICAL' && !value.departedAt)
      ctx.addIssue({
        code: 'custom',
        message: 'Indica la fecha y hora reales de salida.',
      });
  });
export const receiveTransferSchema = z
  .object({
    requestId: z.string().uuid(),
    reason: z.string().trim().min(10).max(2000),
    arrivedAt: instant,
  })
  .strict();
export const confirmTransferSchema = z
  .object({
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    acknowledgeInvoicedAnnexes: z.boolean(),
  })
  .strict();
export type DispatchTransferRequest = z.infer<typeof dispatchTransferSchema>;
export type ReceiveTransferRequest = z.infer<typeof receiveTransferSchema>;
export function parseTransfer<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success)
    throw new BadRequestException(
      'Revisa los datos del traslado. ' +
        parsed.error.issues.map((issue) => issue.message).join('; '),
    );
  return parsed.data;
}
export function transferUuid(transferId: string, key: string) {
  const bytes = createHash('sha256')
    .update(`worksite-transfer:v1:${transferId}:${key}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 0x50;
  bytes[8] = (bytes[8] & 63) | 0x80;
  const value = bytes.toString('hex');
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}
export const transferCode = (number: number) =>
  `TR-${String(number).padStart(6, '0')}`;
export const nextTransferDay = (date: string) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + 86400000)
    .toISOString()
    .slice(0, 10);
export type TransferPreview = {
  code: string;
  mode: string;
  phase: string;
  origin: { id: string; name: string; customer: string };
  destination: { id: string; name: string; customer: string };
  items: Array<{
    sourceLedgerId: string;
    label: string;
    quantity: string;
    owner: string;
    originalDocument: string;
    deliveredOn: string;
    billingStartsOn: string;
    minimumDays: number;
    priorBillableDays: string;
  }>;
  departedAt: string | null;
  arrivedAt: string | null;
  originBillsThrough: string | null;
  destinationBillsFrom: string | null;
  annexes: any[];
  warnings: string[];
  blockers: string[];
  documents: Array<{ id: string; consecutive: string; kind: string }>;
};
export type TransferPlan = {
  preview: TransferPreview;
  fingerprint: string;
  pdfDocuments: any[];
  beforeState: unknown;
  afterState: unknown;
  warehouseIds: string[];
  siteIds: string[];
};
export class TransferSimulation extends Error {
  constructor(readonly plan: TransferPlan) {
    super('Rollback worksite transfer preview');
  }
}
