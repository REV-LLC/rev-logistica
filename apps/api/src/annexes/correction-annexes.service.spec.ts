import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  CorrectionAnnexesService,
  correctionAnnexHash,
  type CorrectionAnnexRequest,
} from './correction-annexes.service';
import { AnnexSourceService } from './annex-source.service';
import { calculateAnnex } from './annex-engine';
import { defaultAnnexPolicy, type AnnexInput } from './annex-input';
import { isCorrectionRental } from './annex-correction-scope';
import { applySavedAnnexRules } from './annex-live-rules';

const doc = '00000000-0000-4000-8000-000000000001';
const ledger = '00000000-0000-4000-8000-000000000002';
const item = '00000000-0000-4000-8000-000000000003';
const sourceSite = '00000000-0000-4000-8000-000000000004';
const targetSite = '00000000-0000-4000-8000-000000000005';
const sku = '00000000-0000-4000-8000-000000000006';
type Rental = AnnexInput['rentals'][number];
const rental = (patch: Partial<Rental> = {}): Rental => ({
  id: ledger,
  skuId: sku,
  label: 'PLAQUETA 0.70 X 1.40',
  quantity: '28',
  deliveredOn: '2026-09-08',
  billingStartsOn: '2026-09-08',
  source: { reference: ledger, documentId: doc, origin: 'INVENTORY' },
  returns: [],
  waivedDays: [],
  pricing: { basePrice: '350' },
  ...patch,
});
const other = () =>
  rental({
    id: 'unrelated',
    skuId: 'unrelated-sku',
    label: 'Renglón ajeno',
    quantity: '2',
    source: { reference: 'unrelated-ledger', origin: 'INVENTORY' },
    pricing: { basePrice: '100' },
  });
function input(
  rows: Rental[],
  from = '2026-10-16',
  to = '2026-10-31',
): AnnexInput {
  return {
    period: { from, to, through: to },
    policy: { ...defaultAnnexPolicy(), holidayCalendarConfirmed: true },
    rentals: rows,
    machineDays: [],
    observations: 'Conservar observación',
    transport: {
      outbound: { quantity: '1', unitPrice: '10000' },
      return: { quantity: '0', unitPrice: '0' },
    },
    additionalCharges: [
      {
        id: 'repair',
        description: 'Reparación ajena',
        type: 'REPAIR',
        quantity: '2',
        unitPrice: '150',
      },
    ],
  };
}
function draft(
  id: string,
  siteId: string,
  value: AnnexInput,
  invoiceNumber: string | null = null,
  revision = 3,
) {
  return {
    id,
    customerWorksiteId: siteId,
    annexCode: id,
    annexYear: 2026,
    periodFrom: new Date(value.period.from + 'T00:00:00Z'),
    periodTo: new Date(value.period.to + 'T00:00:00Z'),
    revision,
    revisions: [
      {
        id: id + '-old',
        revision,
        input: value,
        result: calculateAnnex(value),
        sourceIssues: [],
        through: new Date(value.period.through + 'T00:00:00Z'),
        invoiceNumber,
        reason: 'Guardado original',
      },
    ],
  };
}
function fixture(
  records: ReturnType<typeof draft>[],
  fresh: (siteId: string, from: string, through: string) => AnnexInput,
) {
  const state = { drafts: structuredClone(records), created: [] as unknown[] };
  const tx = {
    $queryRaw: jest.fn(async () => [{ id: sourceSite }, { id: targetSite }]),
    annexDraft: {
      findMany: jest.fn(async () => structuredClone(state.drafts)),
      updateMany: jest.fn(
        async ({ where }: { where: { id: string; revision: number } }) => {
          const row = state.drafts.find(
            (d) => d.id === where.id && d.revision === where.revision,
          );
          if (!row) return { count: 0 };
          row.revision++;
          return { count: 1 };
        },
      ),
      create: jest.fn(() => {
        throw new Error('No artificial cuts');
      }),
    },
    annexDraftRevision: {
      create: jest.fn(async ({ data }: { data: unknown }) => {
        const row = data as ReturnType<typeof draft>['revisions'][number] & {
          draftId: string;
        };
        state.created.push(structuredClone(data));
        state.drafts
          .find((d) => d.id === row.draftId)!
          .revisions.unshift({ ...structuredClone(row), id: 'new-id' });
        return { ...row, id: 'new-id' };
      }),
    },
  };
  const source = {
    prepareInTransaction: jest.fn(
      async (
        _tx: unknown,
        siteId: string,
        from: string,
        _to: string,
        through: string,
      ) => ({
        input: fresh(siteId, from, through),
        result: {},
        sourceIssues: [],
        ledgerCount: 1,
      }),
    ),
  };
  const service = new CorrectionAnnexesService(
    source as unknown as AnnexSourceService,
  );
  const request: CorrectionAnnexRequest = {
    documentId: doc,
    ledgerIds: [ledger],
    documentItemIds: [item],
    wholeDocument: true,
    siteIds: [sourceSite, targetSite],
    fromDate: new Date('2026-09-08T13:37:00Z'),
    reason: 'Obra correcta Unicentro',
    actorId: 'real-actor',
    correctionId: 'correction-1',
  };
  return {
    state,
    tx,
    source,
    service,
    request,
    run: () =>
      service.rebuild(tx as unknown as Prisma.TransactionClient, request),
  };
}

describe('historical remission annex revisions', () => {
  it('does not create artificial saved cuts when none exist', async () => {
    const f = fixture([], () => input([]));
    expect(await f.run()).toEqual([]);
    expect(f.source.prepareInTransaction).not.toHaveBeenCalled();
    expect(f.tx.annexDraft.create).not.toHaveBeenCalled();
    expect(f.state.created).toEqual([]);
  });

  it('revises source and existing destination cuts without altering other rows, transport, charges or previous revisions', async () => {
    const beforeSource = input([rental(), other()]),
      beforeTarget = input([other()]);
    const f = fixture(
      [
        draft('007102', sourceSite, beforeSource),
        draft('007103', targetSite, beforeTarget),
      ],
      (site) => input(site === sourceSite ? [other()] : [other(), rental()]),
    );
    const effects = await f.run();
    expect(effects).toHaveLength(2);
    const origin = effects.find((effect) => effect.siteId === sourceSite)!;
    expect(
      new Prisma.Decimal(origin.beforeTotals.rentalNet)
        .minus(origin.afterTotals.rentalNet)
        .toString(),
    ).toBe('156800');
    expect(origin.removedRentalIds).toEqual([ledger]);
    expect(
      effects.find((effect) => effect.siteId === targetSite)?.addedRentalIds,
    ).toEqual([ledger]);
    for (const [index, row] of f.state.drafts.entries()) {
      const latest = row.revisions[0],
        previous = row.revisions[1];
      expect(latest.input.transport).toEqual(previous.input.transport);
      expect(latest.input.additionalCharges).toEqual(
        previous.input.additionalCharges,
      );
      expect(latest.input.observations).toBe(previous.input.observations);
      expect(latest.input.rentals.find((r) => r.id === 'unrelated')).toEqual(
        other(),
      );
      expect(previous).toEqual(
        [
          draft('007102', sourceSite, beforeSource),
          draft('007103', targetSite, beforeTarget),
        ][index].revisions[0],
      );
      expect(latest.reason).toContain('[CORRECTION:correction-1]');
    }
    expect(
      effects.find((effect) => effect.siteId === targetSite)?.rentalsAfter[0],
    ).toMatchObject({
      deliveredOn: '2026-09-08',
      billingStartsOn: '2026-09-08',
    });
  });

  it('retains an external invoice reference while publishing a new corrected revision', async () => {
    const old = input([rental()], '2026-11-01', '2026-11-15');
    const f = fixture([draft('007111', sourceSite, old, 'FE-4048', 1)], () =>
      input([], '2026-11-01', '2026-11-15'),
    );
    const [effect] = await f.run();
    expect(effect).toMatchObject({
      expectedRevision: 1,
      newRevision: 2,
      invoiceNumber: 'FE-4048',
    });
    expect(effect.beforeTotals.rentalNet).toBe('147000.00');
    expect(effect.afterTotals.rentalNet).toBe('0.00');
    expect(f.state.drafts[0].revisions.map((r) => r.invoiceNumber)).toEqual([
      'FE-4048',
      'FE-4048',
    ]);
  });

  it('does not transfer the old equipment mode, manual tariff, waived days or minimum to a different asset', async () => {
    const old = rental({
      assetId: 'old-asset',
      quantity: '1',
      pricing: {
        basePrice: '350',
        effectivePrice: '20',
        adjustmentSource: 'MANUAL',
      },
      waivedDays: [{ date: '2026-10-20', reason: 'Acuerdo original' }],
    });
    const before = input([
      old,
      {
        ...other(),
        source: {
          reference: 'different-item',
          documentId: doc,
          origin: 'INVENTORY',
        },
      },
    ]);
    before.policy.minimumDaysByRental = { [ledger]: 40 };
    const replacement = rental({
      assetId: 'new-asset',
      skuId: 'new-sku',
      quantity: '1',
      pricing: { basePrice: '0' },
      commercial: {
        status: 'REVIEW',
        parts: [],
        reason: 'Corrección histórica: equipo correcto pendiente de modalidad',
      },
    });
    const fresh = input([
      replacement,
      {
        ...other(),
        pricing: { basePrice: '99999' },
        source: {
          reference: 'different-item',
          documentId: doc,
          origin: 'INVENTORY',
        },
      },
    ]);
    fresh.policy.minimumDaysByRental = { [ledger]: 3 };
    const f = fixture([draft('replace', sourceSite, before)], () => fresh);
    f.request.wholeDocument = false;
    const [effect] = await f.run();
    const saved = f.state.drafts[0].revisions[0].input;
    expect(saved.rentals.find((r) => r.id === ledger)).toMatchObject({
      assetId: 'new-asset',
      skuId: 'new-sku',
      pricing: { basePrice: '0' },
      waivedDays: [],
      commercial: { status: 'REVIEW' },
    });
    expect(saved.policy.minimumDaysByRental?.[ledger]).toBe(3);
    expect(saved.rentals.find((r) => r.id === 'unrelated')?.pricing).toEqual(
      other().pricing,
    );
    expect(effect.afterTotals.rentalNet).toBe('3200.00');
  });

  it('keeps applicable manual decisions when the physical identity remains the same', async () => {
    const old = rental({
      pricing: {
        basePrice: '350',
        effectivePrice: '20',
        adjustmentSource: 'MANUAL',
      },
      waivedDays: [{ date: '2026-10-20', reason: 'Acuerdo original' }],
    });
    const before = input([old]);
    const f = fixture([draft('manual', sourceSite, before)], () =>
      input([rental({ pricing: { basePrice: '400' } })]),
    );
    await f.run();
    const saved = f.state.drafts[0].revisions[0].input.rentals[0];
    expect(saved.pricing).toMatchObject({
      effectivePrice: '20',
      adjustmentSource: 'MANUAL',
    });
    expect(saved.waivedDays).toEqual(old.waivedDays);
  });

  it('blocks unsafe unrelated amount drift and a concurrent revision with the affected annex in the message', async () => {
    const record = draft('007102', sourceSite, input([rental(), other()]));
    record.revisions[0].result.lines.find((line) =>
      line.key.startsWith('unrelated:'),
    )!.net = '1.00';
    const f = fixture([record], () => input([other()]));
    await expect(f.run()).rejects.toThrow(/Anexo 007102.*importes ajenos/);
    expect(f.state.created).toEqual([]);
    const conflict = fixture(
      [draft('007102', sourceSite, input([rental()]))],
      () => input([]),
    );
    conflict.tx.annexDraft.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(conflict.run()).rejects.toBeInstanceOf(ConflictException);
    expect(conflict.state.created).toEqual([]);
  });

  it('rolls back earlier revisions when the caller aborts after a later dependency failure', async () => {
    const first = draft('first', sourceSite, input([rental()]));
    const second = draft('second', targetSite, input([rental()]));
    second.revisions[0].input.machineDays = [
      {
        assetId: 'hourly-asset',
        label: 'Equipo por horas',
        date: '2026-10-20',
        status: 'PENDING',
        reports: [],
        pricing: { basePrice: '100' },
      },
    ];
    const f = fixture([first, second], () => input([]));
    const snapshot = structuredClone(f.state);
    const transaction = async () => {
      try {
        await f.run();
      } catch (error) {
        Object.assign(f.state, structuredClone(snapshot));
        throw error;
      }
    };
    await expect(transaction()).rejects.toThrow(/Anexo second.*hora\/metro/);
    expect(f.state).toEqual(snapshot);
  });

  it('uses new earlier revisions when reconstructing subsequent cuts in the same transaction', async () => {
    const f = fixture(
      [
        draft('oct', sourceSite, input([rental()])),
        draft('nov', sourceSite, input([rental()], '2026-11-01', '2026-11-15')),
      ],
      (_site, from) =>
        input([], from, from === '2026-10-16' ? '2026-10-31' : '2026-11-15'),
    );
    f.source.prepareInTransaction.mockImplementation(
      async (_tx, _site, from) => {
        if (from === '2026-11-01')
          expect(f.state.drafts[0].revisions[0].reason).toContain(
            '[CORRECTION:correction-1]',
          );
        return {
          input: input(
            [],
            from,
            from === '2026-10-16' ? '2026-10-31' : '2026-11-15',
          ),
          result: {},
          sourceIssues: [],
          ledgerCount: 0,
        };
      },
    );
    expect(await f.run()).toHaveLength(2);
  });

  it('includes complete before/after fingerprints even when totals are equal', async () => {
    const f = fixture(
      [
        draft(
          'same-total',
          sourceSite,
          input([rental({ assetId: 'before', quantity: '1' })]),
        ),
      ],
      () => input([rental({ assetId: 'after', quantity: '1' })]),
    );
    const [effect] = await f.run();
    expect(effect.beforeTotals.total).toBe(effect.afterTotals.total);
    expect(effect.beforeHash).not.toBe(effect.afterHash);
    expect(effect.beforeHash).toMatch(/^[a-f0-9]{64}$/);
    expect(correctionAnnexHash({ b: 2, a: 1 })).toBe(
      correctionAnnexHash({ a: 1, b: 2 }),
    );
  });

  it('targets V2 item/interval references and keeps other lines from the same document out of a partial correction', () => {
    const scope = {
      documentId: doc,
      ledgerIds: [ledger],
      documentItemIds: [item],
    };
    expect(
      isCorrectionRental(
        rental({
          id: ledger + '@2026-10-01',
          source: { reference: item, origin: 'INVENTORY' },
        }),
        scope,
      ),
    ).toBe(true);
    expect(
      isCorrectionRental(
        rental({
          id: 'other',
          source: {
            reference: 'other-item',
            documentId: doc,
            origin: 'INVENTORY',
          },
        }),
        scope,
      ),
    ).toBe(false);
    expect(
      isCorrectionRental(
        rental({
          id: 'other',
          source: {
            reference: 'other-item',
            documentId: doc,
            origin: 'INVENTORY',
          },
        }),
        { ...scope, wholeDocument: true },
      ),
    ).toBe(true);
  });

  it('normal live saved-rule application also refuses a previous physical identity behind the same lot ID', () => {
    const old = input([
      rental({
        assetId: 'old',
        quantity: '1',
        pricing: {
          basePrice: '350',
          effectivePrice: '1',
          adjustmentSource: 'MANUAL',
        },
        waivedDays: [{ date: '2026-10-20', reason: 'Solo para anterior' }],
      }),
    ]);
    old.policy.minimumDaysByRental = { [ledger]: 50 };
    const current = input([
      rental({
        assetId: 'new',
        quantity: '1',
        skuId: 'new-sku',
        pricing: { basePrice: '400' },
      }),
    ]);
    const applied = applySavedAnnexRules(current, old).input;
    expect(applied.rentals[0].pricing).toEqual({ basePrice: '400' });
    expect(applied.rentals[0].waivedDays).toEqual([]);
    expect(applied.policy.minimumDaysByRental?.[ledger]).toBeUndefined();
  });
});
