import {
  transferBillingContext,
  transferBillingRows,
  applyTransferBillingTerms,
} from './worksite-transfer-billing';
import { correctionRevisionMarker, omitCorrectedHistory, type AnnexCorrectionSourceContext } from './annex-correction-scope';
import {
  applyCustomerPricing,
  customerPricingKey,
} from './annex-customer-pricing';
import { applySavedAnnexRules } from './annex-live-rules';
import { applyCatalogQuantityBasis } from './annex-quantity-basis';
import { dailyRentals } from './annex-daily-scope';
import {
  applyDailyBillingStart,
  billingStartRuleSchema,
  billingStartSettingKey,
} from './annex-billing-start';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { PrismaService } from '../prisma/prisma.service';
import { civilDate } from '../common/civil-date';
import { applyCommercialComposition } from './annex-commercial-source';
import { inventoryToAnnex } from './annex-inventory';
import { effectiveAnnexRows, reversalFields } from './annex-ledger-reversals';
import type { AnnexInput } from './annex-input';
import { calculateAnnex } from './annex-engine';
import { annexInputSchema, defaultAnnexPolicy } from './annex-input';
import {
  worksiteMinimumKey,
  minimumSettings,
  resolveMinimums,
  previousFortnight,
} from './annex-minimums';
@Injectable()
export class AnnexSourceService {
  constructor(private readonly prisma: PrismaService) {}
  async chargeOptions(customerWorksiteId: string) {
    if (!z.string().uuid().safeParse(customerWorksiteId).success)
      throw new BadRequestException('Obra inválida');
    const site = await this.prisma.customerWorksite.findUnique({
      where: { id: customerWorksiteId },
      select: { id: true },
    });
    if (!site) throw new NotFoundException('Obra no encontrada');
    const skuSelect = {
      id: true,
      name: true,
      price: true,
      replacementValue: true,
    } as const;
    // Include every historical delivery, even if its equipment has already returned.
    const rows = await this.prisma.stockLedger.findMany({
      where: {
        customerWorksiteId,
        reversedByDocumentId: null,
        AND: [
          {
            OR: [
              { movementType: 'OUT', quantity: { lt: 0 } },
              { movementType: 'ON_SITE', quantity: { gt: 0 } },
            ],
          },
          {
            OR: [
              { refDocumentId: null },
              { document: { status: 'CONFIRMED' } },
            ],
          },
        ],
      },
      select: {
        ownerWarehouseId: true,
        ownerWarehouse: { select: { name: true } },
        sku: { select: skuSelect },
        asset: {
          select: { id: true, publicCode: true, sku: { select: skuSelect } },
        },
      },
      distinct: ['assetId', 'skuId', 'ownerWarehouseId'],
    });
    const options = new Map<
      string,
      {
        id: string;
        skuId: string;
        assetId?: string;
        label: string;
        price: string | null;
        replacementValue: string | null;
        owners?: Array<{ id: string; name: string }>;
      }
    >();
    for (const row of rows) {
      const sku = row.asset?.sku ?? row.sku;
      if (!sku) continue;
      const id = row.asset ? `asset:${row.asset.id}` : `sku:${sku.id}`;
      const previous = options.get(id);
      options.set(id, {
        id,
        skuId: sku.id,
        ...(row.asset ? { assetId: row.asset.id } : {}),
        label: row.asset ? `${row.asset.publicCode} · ${sku.name}` : sku.name,
        price: sku.price?.toString() ?? null,
        replacementValue: sku.replacementValue?.toString() ?? null,
        ...(row.ownerWarehouseId
          ? {
              owners: [
                ...(previous?.owners ?? []),
                { id: row.ownerWarehouseId, name: row.ownerWarehouse.name },
              ],
            }
          : {}),
      });
    }
    return [...options.values()].sort((a, b) =>
      a.label.localeCompare(b.label, 'es', { numeric: true }),
    );
  }
  private preparePeriod(
    customerWorksiteId: string,
    from: string,
    to: string,
    through: string,
  ) {
    if (!z.string().uuid().safeParse(customerWorksiteId).success)
      throw new BadRequestException('Obra inválida');
    [from, to, through].forEach(civilDate);
    const period = { from, to, through };
    const policy = defaultAnnexPolicy();
    calculateAnnex({ period, policy, rentals: [], machineDays: [] });
    return { period, policy };
  }

  async prepare(
    customerWorksiteId: string,
    from: string,
    to: string,
    through: string,
    live = false,
  ) {
    this.preparePeriod(customerWorksiteId, from, to, through);
    return this.prisma.$transaction(
      (tx) =>
        this.prepareInTransaction(
          tx,
          customerWorksiteId,
          from,
          to,
          through,
          live,
        ),
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        timeout: 30000,
      },
    );
  }

  /** Reuses the caller's transaction so document, ledger and saved annexes change atomically. */
  async prepareInTransaction(
    tx: Prisma.TransactionClient,
    customerWorksiteId: string,
    from: string,
    to: string,
    through: string,
    live = false,
    correction?: AnnexCorrectionSourceContext,
  ) {
    const { period, policy } = this.preparePeriod(
      customerWorksiteId,
      from,
      to,
      through,
    );
    const site = await tx.customerWorksite.findUnique({
      where: { id: customerWorksiteId },
      select: {
        id: true,
        correctionVersion: true,
        customerId: true,
        customer: { select: { name: true } },
        worksite: { select: { name: true } },
      },
    });
    if (!site) throw new NotFoundException('Obra no encontrada');
    const currentDraft = live
      ? await tx.annexDraft.findFirst({
          where: {
            customerWorksiteId,
            periodFrom: new Date(`${from}T00:00:00Z`),
            periodTo: new Date(`${to}T00:00:00Z`),
          },
          include: {
            revisions: { orderBy: { revision: 'desc' }, take: 1 },
          },
        })
      : null;
    const invoiced = currentDraft?.revisions[0];
    if (invoiced?.invoiceNumber) {
      const storedInput = annexInputSchema.safeParse(invoiced.input);
      if (!storedInput.success)
        throw new BadRequestException(
          'No se pudo leer la versión facturada del anexo',
        );
      return {
        site,
        input: {
          ...storedInput.data,
          ...((site.correctionVersion ?? 0) > 0
            ? { sourceCorrectionVersion: site.correctionVersion }
            : {}),
        },
        result: invoiced.result as unknown as ReturnType<typeof calculateAnnex>,
        sourceIssues: invoiced.sourceIssues as unknown as ReturnType<
          typeof inventoryToAnnex
        >['issues'],
        ledgerCount: 0,
        revision: currentDraft!.revision,
        invoiceNumber: invoiced.invoiceNumber,
        draftId: currentDraft!.id,
        consultedAt: new Date().toISOString(),
      };
    }
    const end = new Date(Date.parse(`${through}T05:00:00Z`) + 86400000);
    // A later physical return can carry an earlier billing cut. Load the
    // intervening ledger too so FIFO remains physical and quantities stay intact.
    const laterReturn = await tx.stockLedger.aggregate({
      where: {
        customerWorksiteId,
        effectiveAt: { gte: end },
        document: {
          status: 'CONFIRMED',
          type: 'RETURN',
          items: { some: { billingCutoffDate: { lt: end } } },
        },
      },
      _max: { effectiveAt: true },
    });
    const physicalEnd = laterReturn._max.effectiveAt
      ? new Date(laterReturn._max.effectiveAt.getTime() + 1)
      : end;
    const physicalRows = await tx.stockLedger.findMany({
      where: { customerWorksiteId, effectiveAt: { lt: physicalEnd } },
      orderBy: [
        { effectiveAt: 'asc' },
        { appendOrder: { sort: 'asc', nulls: 'first' } },
        { createdAt: 'asc' },
        { id: 'asc' },
      ],
      take: 50001,
      select: {
        id: true,
        customerWorksiteId: true,
        warehouseId: true,
        refDocumentId: true,
        skuId: true,
        movementType: true,
        quantity: true,
        effectiveAt: true,
        ownerWarehouseId: true,
        assetId: true,
        reversedByDocumentId: true,
        sku: {
          select: {
            id: true,
            name: true,
            price: true,
            areaM2: true,
            rentalQuantityBasis: true,
            chargeType: true,
            minimumChargeHours: true,
            assetFamily: { select: { name: true } },
          },
        },
        asset: {
          select: {
            sku: {
              select: {
                id: true,
                name: true,
                price: true,
                areaM2: true,
                rentalQuantityBasis: true,
                chargeType: true,
                minimumChargeHours: true,
                assetFamily: { select: { name: true } },
              },
            },
          },
        },
        document: {
          select: {
            id: true,
            status: true,
            consecutive: true,
            type: true,
            docDate: true,
            notes: true,
            items: {
              select: {
                skuId: true,
                assetId: true,
                condition: true,
                quantity: true,
                id: true,
                sourceDocumentItemId: true,
                continuesRental: true,
                billingCutoffDate: true,
              },
            },
          },
        },
      },
    });
    if (physicalRows.length > 50000)
      throw new BadRequestException(
        'El historial excede el límite de preparación; requiere procesamiento por lotes',
      );
    const reversalIds = [
      ...new Set(
        physicalRows.flatMap((row) =>
          row.reversedByDocumentId ? [row.reversedByDocumentId] : [],
        ),
      ),
    ];
    // A correction posted after the cut can cancel an earlier posting.
    // Read only its evidence; never add subsequent movements to this annex.
    const transferContext = await transferBillingContext(
      tx,
      customerWorksiteId,
    );
    if (transferContext.length > 10000)
      throw new BadRequestException(
        'El historial de traslados requiere procesamiento por lotes',
      );
    const effectiveRows = reversalIds.length
      ? effectiveAnnexRows(
          physicalRows,
          await tx.stockLedger.findMany({
            where: {
              customerWorksiteId,
              effectiveAt: { gte: physicalEnd },
              OR: [
                { refDocumentId: { in: reversalIds } },
                { reversedByDocumentId: { in: reversalIds } },
              ],
            },
            select: reversalFields,
          }),
        )
      : physicalRows;
    const rows = transferBillingRows(effectiveRows, transferContext);
    const source = inventoryToAnnex(
      rows.map((row) => ({
        ...row,
        sku:
          (row.asset?.sku ?? row.sku)
            ? { ...(row.asset?.sku ?? row.sku)!, chargeType: 'DAY' }
            : null,
      })),
      period,
    );
    source.issues.push({
      code: 'CATALOG_PRICE_REVIEW',
      reference: site.id,
      message:
        'Tarifas tomadas del catálogo actual. Revisa su vigencia para este período',
    });
    const [saved, setting, customerPricing] = await Promise.all([
      tx.annexDraft.findMany({
        where: {
          customerWorksiteId,
          periodTo: { lt: new Date(`${from}T00:00:00Z`) },
        },
        orderBy: { periodFrom: 'desc' },
        include: {
          revisions: { orderBy: { revision: 'desc' }, take: 1 },
        },
      }),
      tx.appSetting.findUnique({
        where: { key: worksiteMinimumKey(customerWorksiteId) },
      }),
      tx.appSetting.findUnique({
        where: { key: customerPricingKey(site.customerId) },
      }),
    ]);
    const history = saved.flatMap((draft) => {
      const parsed = annexInputSchema.safeParse(draft.revisions[0]?.input);
      if (!parsed.success) return [];
      const historical = {
        input: parsed.data,
        result: draft.revisions[0].result as unknown as ReturnType<
          typeof calculateAnnex
        >,
      };
      // Rebuilt earlier cuts of this correction carry valid paid-day history.
      // Older snapshots of the erroneous delivery must not restore its mode or credits.
      const correctedHere =
        correction &&
        draft.revisions[0].reason?.includes(
          correctionRevisionMarker(correction.correctionId),
        );
      return [
        correction && !correction.preserveCommercialHistory && !correctedHere
          ? omitCorrectedHistory(
              historical.input,
              historical.result,
              correction,
            )
          : historical,
      ];
    });
    const priorCut = previousFortnight(from);
    const previous = history.find((h) => h.input.period.to === priorCut.to);
    const general = {
      days: {} as Record<string, number>,
      hours: {} as Record<string, string>,
    };
    const commercial = await applyCommercialComposition(
      tx,
      source.rentals,
      rows.filter(row => !source.issues.some(issue => ['INVENTORY_REVIEW', 'RETURN_ALLOCATION_REVIEW'].includes(issue.code) && issue.reference === `${row.assetId ?? row.sku?.id ?? row.id}:${row.ownerWarehouseId}`)),
      period,
      customerWorksiteId,
      history.map((h) => h.input),
      transferContext,
    );
    const daily = dailyRentals(commercial.rentals, commercial.machineDays);
    source.rentals = daily.rentals;
    const documentsByMovement = new Map(rows.map((row) => [row.id, row]));
    for (const rental of source.rentals) {
      for (const sourceRef of [
        rental.source,
        ...rental.returns.map((item) => item.source),
      ]) {
        const movement = documentsByMovement.get(
          sourceRef.reference.split(':cutoff:')[0],
        );
        if (movement?.refDocumentId && movement.document) {
          sourceRef.documentId = movement.refDocumentId;
          sourceRef.documentNumber = movement.document.consecutive ?? undefined;
        }
      }
    }
    const billingSetting = await tx.appSetting.findUnique({
      where: { key: billingStartSettingKey },
    });
    const billingRule = billingSetting
      ? billingStartRuleSchema.parse(billingSetting.value)
      : null;
    applyDailyBillingStart(source.rentals, rows, billingRule);
    applyTransferBillingTerms(
      { period, policy, rentals: source.rentals, machineDays: [] },
      transferContext,
      customerWorksiteId,
      false,
    );
    source.machineDays = [];
    if (daily.excluded)
      source.issues.push({
        code: 'DAILY_SCOPE_EXCLUDED',
        reference: site.id,
        message:
          'Se excluyeron equipos por hora, mediciones por metro y sus piezas incluidas. Este anexo contiene únicamente alquileres por día.',
      });
    source.issues.push(...commercial.issues);
    policy.minimumDaysByRental = {};
    const reconstructedRentals: string[] = [];
    const creditedHistoryRanges = new Set<string>();
    for (const rental of source.rentals) {
      if (
        rental.commercial?.mode?.unit === 'DAY' &&
        !rental.commercial.contextualZero
      ) {
        const previousLot = previous?.input.rentals.find(
          (r) =>
            (r.assetId
              ? r.assetId === rental.assetId
              : r.skuId === rental.skuId) &&
            r.commercial?.mode?.id === rental.commercial?.mode?.id,
        );
        const siteSettings = minimumSettings(setting?.value);
        policy.minimumDaysByRental[rental.id] = previousLot
          ? (previous?.input.policy.minimumDaysByRental?.[previousLot.id] ??
            Number(rental.commercial.mode.minimum.value))
          : (siteSettings.days[
              `${rental.assetId ?? rental.skuId}:${rental.commercial.mode.id}:DAY`
            ] ??
            siteSettings.days[rental.skuId] ??
            Number(rental.commercial.mode.minimum.value));
      }
      // Preserve actual saved day overrides. Uncovered dates are reconstructed
      // from physical presence and marked for reconciliation, never silently certified.
      let priorDays = new Prisma.Decimal(0),
        reconstructed = false;
      for (
        let time = Date.parse(
          [
            rental.commercialInterval?.from ?? rental.deliveredOn,
            rental.billingStartsOn ?? rental.deliveredOn,
          ]
            .sort()
            .at(-1) + 'T00:00:00Z',
        );
        time < Date.parse(from + 'T00:00:00Z');
        time += 86400000
      ) {
        const date = new Date(time).toISOString().slice(0, 10);
        if (rental.commercialInterval && date > rental.commercialInterval.to)
          break;
        const cut = history.find(
          (h) => h.input.period.from <= date && h.input.period.through >= date,
        );
        if (cut) {
          const line = cut.result.lines.find(
            (l) => l.key === `${rental.id}:${date}` && l.kind === 'DAY',
          );
          if (line && !line.waived)
            priorDays = priorDays.plus(line.billableUnits);
        } else {
          reconstructed = true;
          if (!policy.excludedWeekdays.includes(new Date(time).getUTCDay()))
            priorDays = priorDays.plus(1);
        }
      }
      for (const range of rental.minimumHistoryRanges ?? []) {
        const key = `${range.rentalId}:${rental.commercial?.mode?.id}`;
        if (creditedHistoryRanges.has(key)) continue;
        creditedHistoryRanges.add(key);
        for (
          let time = Date.parse(range.from);
          time <= Date.parse(range.to) && time < Date.parse(from);
          time += 86400000
        ) {
          const date = new Date(time).toISOString().slice(0, 10);
          const cut = history.find(
            (h) =>
              h.input.period.from <= date && h.input.period.through >= date,
          );
          if (cut) {
            const line = cut.result.lines.find(
              (l) => l.key === `${range.rentalId}:${date}` && l.kind === 'DAY',
            );
            if (line && !line.waived)
              priorDays = priorDays.plus(line.billableUnits);
          } else {
            reconstructed = true;
            if (!policy.excludedWeekdays.includes(new Date(time).getUTCDay()))
              priorDays = priorDays.plus(1);
          }
        }
      }
      rental.priorBillableDays = priorDays.toString();
      if (reconstructed) reconstructedRentals.push(rental.id);
    }
    const siteMinimums = minimumSettings(setting?.value);
    for (const day of source.machineDays) {
      const previousDay = previous?.input.machineDays.find(
        (d) =>
          d.assetId === day.assetId &&
          (!d.commercial?.mode ||
            d.commercial.mode.id === day.commercial?.mode?.id),
      );
      general.hours[day.assetId] =
        (previousDay
          ? previous?.input.policy.minimumHoursByAsset?.[day.assetId]
          : undefined) ??
        siteMinimums.hours[`${day.assetId}:${day.commercial?.mode?.id}:HOUR`] ??
        siteMinimums.hours[day.assetId] ??
        day.commercial?.mode?.minimum.value ??
        '0';
    }
    const resolved = { days: siteMinimums.days, hours: general.hours };
    for (const rental of source.rentals) {
      if (
        reconstructedRentals.includes(rental.id) &&
        policy.minimumDaysByRental?.[rental.id]
      )
        source.issues.push({
          code: 'MINIMUM_HISTORY_RECONSTRUCTED',
          reference: rental.id,
          message:
            'Días anteriores reconstruidos del inventario: confirma los acuerdos y cobros anteriores antes de facturar',
        });
    }
    policy.minimumDaysBySku = resolved.days;
    policy.minimumHoursByAsset = resolved.hours;
    applyCatalogQuantityBasis(
      source.rentals,
      rows.flatMap((row) => (row.sku ? [row.sku] : [])),
    );
    const storedRevision = currentDraft?.revisions[0];
    const savedInput = storedRevision
      ? annexInputSchema.safeParse(storedRevision.input)
      : null;
    if (savedInput && !savedInput.success) {
      throw new BadRequestException(
        'No se pudieron leer las reglas guardadas de este anexo',
      );
    }
    applyCustomerPricing(
      source.rentals,
      customerPricing?.value,
      history.map((cut) => cut.input),
      savedInput?.data?.rentals,
    );
    let input: AnnexInput = {
      period,
      policy,
      rentals: source.rentals,
      machineDays: source.machineDays,
    };
    applyTransferBillingTerms(input, transferContext, customerWorksiteId);
    if (savedInput?.data) {
      const applied = applySavedAnnexRules(input, savedInput.data);
      input = applied.input;
      source.issues.push(...applied.issues);
    }
    if ((site.correctionVersion ?? 0) > 0)
      input.sourceCorrectionVersion = site.correctionVersion;
    const calculated = calculateAnnex(input);
    const incompleteGroups = source.issues.filter(i => ['RETURN_ALLOCATION_REVIEW', 'INVENTORY_REVIEW'].includes(i.code));
    return {
      site,
      input,
      result: { ...calculated,
        calculationCompleteness: incompleteGroups.length ? 'PARTIAL' as const : 'COMPLETE' as const,
        issues: [...calculated.issues, ...incompleteGroups.map(i => ({code:i.code, key:i.reference, message:i.message}))],
      },
      sourceIssues: source.issues,
      ledgerCount: rows.length,
      ...(live
        ? {
            revision: currentDraft?.revision ?? 0,
            invoiceNumber: currentDraft?.revisions[0]?.invoiceNumber ?? null,
            draftId: currentDraft?.id ?? null,
            consultedAt: new Date().toISOString(),
          }
        : {}),
    };
  }
}
