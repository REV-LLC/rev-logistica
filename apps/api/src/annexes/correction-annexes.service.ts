import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { inventoryBusinessDay } from '../inventory/business-date-ledger-order';
import { AnnexSourceService } from './annex-source.service';
import { annexInputSchema, type AnnexInput } from './annex-input';
import { calculateAnnex } from './annex-engine';
import { isDailyRental } from './annex-daily-scope';
import { applySavedAnnexRules } from './annex-live-rules';
import type { SourceIssue } from './annex-inventory';
import {
  correctionLine,
  correctionRevisionMarker,
  isCorrectionReference,
  isCorrectionRental,
  sameAnnexRentalIdentity,
  type AnnexCorrectionScope,
} from './annex-correction-scope';

type Result = ReturnType<typeof calculateAnnex>;
type Rental = AnnexInput['rentals'][number];
export type CorrectionAnnexRequest = AnnexCorrectionScope & {
  siteIds: string[];
  fromDate: Date;
  reason: string;
  actorId: string;
  correctionId: string;
};
export type CorrectionAnnexTotals = Result['totals'] & {
  subtotal: string;
  vat: string;
  total: string;
  transportTotal: string;
  additionalChargesTotal: string;
};
export type CorrectionAnnexEffect = {
  draftId: string;
  annexCode: string;
  annexYear: number;
  siteId: string;
  period: AnnexInput['period'];
  expectedRevision: number;
  newRevision: number;
  invoiceNumber: string | null;
  beforeTotals: CorrectionAnnexTotals;
  afterTotals: CorrectionAnnexTotals;
  beforeHash: string;
  afterHash: string;
  removedRentalIds: string[];
  addedRentalIds: string[];
  updatedRentalIds: string[];
  rentalsAfter: Array<{
    id: string;
    skuId: string;
    assetId?: string;
    deliveredOn: string;
    billingStartsOn?: string;
  }>;
  sourceIssues: SourceIssue[];
};

function canonical(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.keys(value)
    .sort()
    .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
    .map(
      (key) =>
        `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`,
    )
    .join(',')}}`;
}
export const correctionAnnexHash = (value: unknown) =>
  createHash('sha256').update(canonical(value)).digest('hex');

function totals(result: Result): CorrectionAnnexTotals {
  const value = {
    ...result?.totals,
    subtotal: result?.summary?.subtotal,
    vat: result?.tax?.vat,
    total: result?.tax?.total,
    transportTotal: result?.transport?.total,
    additionalChargesTotal: result?.additionalChargesTotal,
  };
  const required = [
    'rentalGross',
    'rentalDiscount',
    'rentalNet',
    'subtotal',
    'vat',
    'total',
    'transportTotal',
    'additionalChargesTotal',
  ] as const;
  if (
    required.some(
      (key) =>
        typeof value[key] !== 'string' || !/^-?\d+(?:\.\d+)?$/.test(value[key]),
    )
  ) {
    throw new BadRequestException(
      'El resultado histórico no contiene importes completos.',
    );
  }
  return value;
}

function issues(value: unknown): SourceIssue[] {
  if (
    !Array.isArray(value) ||
    value.some(
      (issue) =>
        !issue ||
        typeof issue !== 'object' ||
        !['code', 'reference', 'message'].every(
          (key) => typeof issue[key] === 'string',
        ),
    )
  ) {
    throw new BadRequestException(
      'Las advertencias históricas no son legibles.',
    );
  }
  return structuredClone(value) as SourceIssue[];
}

function preserveRelatedRules(
  fresh: AnnexInput,
  saved: AnnexInput,
  affected: Rental[],
  related: Rental[],
) {
  const eligible = affected.filter((old) =>
    related.some(
      (current) =>
        current.id === old.id && sameAnnexRentalIdentity(current, old),
    ),
  );
  const ruleInput = structuredClone(saved);
  ruleInput.rentals = eligible;
  for (const old of affected) {
    if (
      !eligible.some((rental) => rental.id === old.id) &&
      ruleInput.policy.minimumDaysByRental
    )
      delete ruleInput.policy.minimumDaysByRental[old.id];
  }
  const applied = applySavedAnnexRules(
    { ...structuredClone(fresh), rentals: related, machineDays: [] },
    ruleInput,
  );
  const input = structuredClone(saved);
  input.rentals = [
    ...saved.rentals.filter(
      (rental) => !affected.some((old) => old.id === rental.id),
    ),
    ...applied.input.rentals,
  ];
  const minimums = { ...input.policy.minimumDaysByRental };
  for (const old of affected) delete minimums[old.id];
  for (const rental of related) {
    const days = applied.input.policy.minimumDaysByRental?.[rental.id];
    if (days !== undefined) minimums[rental.id] = days;
  }
  if (Object.keys(minimums).length || input.policy.minimumDaysByRental)
    input.policy.minimumDaysByRental = minimums;
  return { input, issues: applied.issues };
}

@Injectable()
export class CorrectionAnnexesService {
  constructor(private readonly source: AnnexSourceService) {}

  /** Caller owns commit/rollback. This method never opens or commits a separate transaction. */
  async rebuild(
    tx: Prisma.TransactionClient,
    request: CorrectionAnnexRequest,
  ): Promise<CorrectionAnnexEffect[]> {
    const sites = [...new Set(request.siteIds)].sort();
    if (!sites.length) return [];
    if (
      !Number.isFinite(request.fromDate.getTime()) ||
      !request.reason.trim() ||
      !request.correctionId ||
      !request.actorId
    ) {
      throw new BadRequestException(
        'Faltan fecha, actor o motivo para revisar los anexos.',
      );
    }
    const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM "CustomerWorksite" WHERE id IN (${Prisma.join(sites)}) ORDER BY id FOR UPDATE
    `);
    if (locked.length !== sites.length)
      throw new NotFoundException(
        'No se encontró una de las obras de los anexos.',
      );
    const from = inventoryBusinessDay(request.fromDate);
    const drafts = await tx.annexDraft.findMany({
      where: {
        customerWorksiteId: { in: sites },
        periodTo: { gte: new Date(`${from}T00:00:00Z`) },
      },
      orderBy: [
        { periodFrom: 'asc' },
        { customerWorksiteId: 'asc' },
        { id: 'asc' },
      ],
      include: { revisions: { orderBy: { revision: 'desc' }, take: 1 } },
      take: 61,
    });
    if (drafts.length > 60)
      throw new BadRequestException(
        'Hay más de 60 anexos históricos por revisar; la corrección requiere conciliación por lotes.',
      );
    const effects: CorrectionAnnexEffect[] = [];
    for (const draft of drafts) {
      const label = `Anexo ${draft.annexCode} (${draft.periodFrom.toISOString().slice(0, 10)} a ${draft.periodTo.toISOString().slice(0, 10)})`;
      try {
        const previous = draft.revisions[0];
        if (!previous || previous.revision !== draft.revision)
          throw new ConflictException(
            'Cambió su revisión durante la consulta.',
          );
        const parsed = annexInputSchema.safeParse(previous.input);
        if (!parsed.success)
          throw new BadRequestException(
            'Sus reglas guardadas no son compatibles con el motor actual.',
          );
        const saved = parsed.data;
        if (
          saved.period.from !== draft.periodFrom.toISOString().slice(0, 10) ||
          saved.period.to !== draft.periodTo.toISOString().slice(0, 10) ||
          saved.period.through !== previous.through.toISOString().slice(0, 10)
        )
          throw new BadRequestException(
            'Las fechas de la revisión no coinciden con su período guardado.',
          );
        const affected = saved.rentals.filter((rental) =>
          isCorrectionRental(rental, request),
        );
        const previousIssues = issues(previous.sourceIssues);
        const relevantOldIssues = previousIssues.filter((issue) =>
          isCorrectionReference(issue.reference, request),
        );
        if (
          saved.period.through < from &&
          !affected.length &&
          !relevantOldIssues.length
        )
          continue;
        const fresh = await this.source.prepareInTransaction(
          tx,
          draft.customerWorksiteId,
          saved.period.from,
          saved.period.to,
          saved.period.through,
          false,
          { ...request },
        );
        const related = fresh.input.rentals.filter((rental) =>
          isCorrectionRental(rental, request),
        );
        const relevantNewIssues = fresh.sourceIssues.filter((issue) =>
          isCorrectionReference(issue.reference, request),
        );
        if (
          !affected.length &&
          !related.length &&
          !relevantOldIssues.length &&
          !relevantNewIssues.length
        )
          continue;
        if (
          saved.machineDays.length ||
          saved.rentals.some((rental) => !isDailyRental(rental))
        ) {
          throw new BadRequestException(
            'Contiene reportes por hora/metro o modalidades históricas que no pueden recalcularse automáticamente.',
          );
        }
        for (const charge of saved.additionalCharges ?? []) {
          if (
            charge.assetId &&
            affected.some((old) => old.assetId === charge.assetId) &&
            !related.some((current) => current.assetId === charge.assetId)
          ) {
            throw new BadRequestException(
              `El cargo «${charge.description}» está asociado al equipo corregido y requiere revisión antes de cambiarlo de obra o identidad.`,
            );
          }
        }
        const { input, issues: manualIssues } = preserveRelatedRules(
          fresh.input,
          saved,
          affected,
          related,
        );
        delete input.sourceCorrectionVersion;
        const result = calculateAnnex(input);
        const before = previous.result as unknown as Result;
        const beforeTotals = totals(before),
          afterTotals = totals(result);
        const changedIds = [
          ...new Set([...affected, ...related].map((rental) => rental.id)),
        ];
        const unrelated = (value: Result) => {
          if (
            !Array.isArray(value.lines) ||
            value.lines.some((line) => typeof line.key !== 'string')
          )
            throw new BadRequestException(
              'Sus renglones históricos no son legibles.',
            );
          return value.lines
            .filter((line) => !correctionLine(line.key, changedIds))
            .map(canonical)
            .sort();
        };
        if (
          canonical(unrelated(before)) !== canonical(unrelated(result)) ||
          beforeTotals.transportTotal !== afterTotals.transportTotal ||
          beforeTotals.additionalChargesTotal !==
            afterTotals.additionalChargesTotal
        ) {
          throw new BadRequestException(
            'Cambiaría renglones o importes ajenos a la remisión; revisa sus mínimos compartidos y reglas históricas.',
          );
        }
        const nextIssues = [
          ...previousIssues.filter(
            (issue) => !isCorrectionReference(issue.reference, request),
          ),
          ...fresh.sourceIssues.filter(
            (issue) =>
              isCorrectionReference(issue.reference, request) ||
              issue.reference === draft.customerWorksiteId,
          ),
          ...manualIssues,
        ];
        const sourceIssues = [
          ...new Map(
            nextIssues.map((issue) => [canonical(issue), issue]),
          ).values(),
        ];
        const beforeHash = correctionAnnexHash({
          input: previous.input,
          result: previous.result,
          sourceIssues: previous.sourceIssues,
        });
        const afterHash = correctionAnnexHash({ input, result, sourceIssues });
        if (beforeHash === afterHash) continue;
        const claimed = await tx.annexDraft.updateMany({
          where: { id: draft.id, revision: previous.revision },
          data: { revision: { increment: 1 } },
        });
        if (claimed.count !== 1)
          throw new ConflictException(
            'Cambió su revisión; vuelve a generar la vista previa.',
          );
        await tx.annexDraftRevision.create({
          data: {
            draftId: draft.id,
            revision: previous.revision + 1,
            through: previous.through,
            invoiceNumber: previous.invoiceNumber,
            input: input as Prisma.InputJsonValue,
            result: result as unknown as Prisma.InputJsonValue,
            sourceIssues: sourceIssues as unknown as Prisma.InputJsonValue,
            reason: `${correctionRevisionMarker(request.correctionId)} ${request.reason}`,
            createdBy: request.actorId,
          },
        });
        const oldById = new Map(affected.map((rental) => [rental.id, rental]));
        const nextById = new Map(related.map((rental) => [rental.id, rental]));
        effects.push({
          draftId: draft.id,
          annexCode: draft.annexCode,
          annexYear: draft.annexYear,
          siteId: draft.customerWorksiteId,
          period: saved.period,
          expectedRevision: previous.revision,
          newRevision: previous.revision + 1,
          invoiceNumber: previous.invoiceNumber,
          beforeTotals,
          afterTotals,
          beforeHash,
          afterHash,
          removedRentalIds: affected
            .filter((rental) => !nextById.has(rental.id))
            .map((rental) => rental.id),
          addedRentalIds: related
            .filter((rental) => !oldById.has(rental.id))
            .map((rental) => rental.id),
          updatedRentalIds: related
            .filter(
              (rental) =>
                oldById.has(rental.id) &&
                canonical(oldById.get(rental.id)) !== canonical(rental),
            )
            .map((rental) => rental.id),
          rentalsAfter: input.rentals
            .filter((rental) => isCorrectionRental(rental, request))
            .map((rental) => ({
              id: rental.id,
              skuId: rental.skuId,
              ...(rental.assetId ? { assetId: rental.assetId } : {}),
              deliveredOn: rental.deliveredOn,
              ...(rental.billingStartsOn
                ? { billingStartsOn: rental.billingStartsOn }
                : {}),
            })),
          sourceIssues,
        });
      } catch (error) {
        if (error instanceof ConflictException)
          throw new ConflictException(`${label}: ${error.message}`);
        if (error instanceof BadRequestException)
          throw new BadRequestException(`${label}: ${error.message}`);
        throw error;
      }
    }
    return effects;
  }
}
