import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { z } from 'zod';

export const correctionRequestSchema = z
  .object({
    requestId: z.string().uuid(),
    reason: z.string().trim().min(10).max(2000),
    customerWorksiteId: z.string().uuid().optional(),
    replacements: z
      .array(
        z
          .object({ itemId: z.string().uuid(), assetId: z.string().uuid() })
          .strict(),
      )
      .max(20)
      .default([]),
  })
  .strict();
export type CorrectionRequest = z.infer<typeof correctionRequestSchema>;
export const correctionConfirmationSchema = z
  .object({
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    acknowledgeInvoicedAnnexes: z.boolean(),
  })
  .strict();

export function parseCorrectionRequest(value: unknown): CorrectionRequest {
  const parsed = correctionRequestSchema.safeParse(value);
  if (!parsed.success)
    throw new BadRequestException(
      parsed.error.issues
        .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
        .join('; '),
    );
  return parsed.data;
}
export function jsonValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, entry]) => [key, canonical(entry)]),
    );
  return value;
}
export function correctionHash(value: unknown) {
  return createHash('sha256')
    .update(JSON.stringify(canonical(jsonValue(value))))
    .digest('hex');
}
export function correctionAssetLabel(asset: {
  description?: string | null;
  internalNumber?: number | null;
  serialOrEngine?: string | null;
  sku?: { name: string } | null;
}) {
  return [
    asset.sku?.name ?? asset.description ?? 'Equipo',
    asset.internalNumber != null ? `#${asset.internalNumber}` : '',
    asset.serialOrEngine ?? '',
  ]
    .filter(Boolean)
    .join(' / ');
}
export function correctionSiteLabel(site: {
  alias?: string | null;
  worksite: { name: string };
  customer: { name: string };
}) {
  return `${site.customer.name} - ${site.alias ? `${site.alias} / ` : ''}${site.worksite.name}`;
}
export type CorrectionPreview = {
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  siteChange: {
    before: { id: string; label: string; customer: string };
    after: { id: string; label: string; customer: string };
  } | null;
  itemChanges: Array<{
    itemId: string;
    before: Record<string, unknown>;
    after: Record<string, unknown>;
    quantity: string;
  }>;
  inventoryEffects: Array<{
    label: string;
    before: string;
    after: string;
    effectiveAt: string;
    ledgerId: string;
    quantity: string;
  }>;
  annexes: any[];
  blockers: string[];
  warnings: string[];
  preserved: {
    docDate: string;
    files: boolean;
    quantities: boolean;
    ledgerDates: Array<{ id: string; effectiveAt: string }>;
  };
  pdf: {
    archivePrevious: true;
    originalPhotos: number;
    originalSignature: boolean;
  };
  liveSites: string[];
};
export type CorrectionPlan = {
  preview: CorrectionPreview;
  fingerprint: string;
  pdfDocument?: any;
  beforePdfDocument?: any;
  auditBefore?: unknown;
  auditAfter?: Record<string, unknown>;
  cache: { siteIds: string[]; warehouseIds: string[] };
};

/** Always thrown out of the enclosing transaction: proposals cannot publish writes. */
export class CorrectionSimulation extends Error {
  constructor(readonly plan: CorrectionPlan) {
    super('Rollback correction preview');
  }
}
