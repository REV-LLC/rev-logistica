import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { DocumentsService } from '../documents/documents.service';
import { InventoryService } from '../inventory/inventory.service';
import { AnnexSourceService } from './annex-source.service';
import { AnnexesService } from './annexes.service';
import {
  assertReturnHistory,
  returnHistoryIssues,
} from './return-history-validation';
import {
  correctionTestDatabaseUrl,
  createCorrectionFlowFixture,
} from '../documents/testing/correction-flow.fixture';
const url = correctionTestDatabaseUrl(
  process.env.RETURN_HISTORY_TEST_DATABASE_URL ?? '',
);
(url ? describe : describe.skip)(
  'retroactive return history PostgreSQL',
  () => {
    jest.setTimeout(60000);
    const db = new PrismaService({ datasourceUrl: url });
    let f: Awaited<ReturnType<typeof createCorrectionFlowFixture>>;
    const day = (v: string) => new Date(`${v}T12:00:00Z`);
    const inventory = new InventoryService(
      db,
      {
        get: async () => undefined,
        set: async () => undefined,
        del: async () => undefined,
      } as any,
      {} as any,
    );
    const docs = new DocumentsService(
      db,
      inventory,
      { sendFinalIfNeeded: async () => undefined } as any,
      {} as any,
      {} as any,
    );
    const history = async () => {
      f = await createCorrectionFlowFixture(db, false, day('2026-07-29'));
      await db.stockLedger.update({
        where: { id: f.ledger.id },
        data: { movementType: 'ON_SITE', quantity: 5 },
      });
      await db.document.update({
        where: { id: f.document.id },
        data: { type: 'CUTOVER' },
      });
      const posting = async (
        name: string,
        date: string,
        quantity: number,
        cutoff?: string,
      ) => {
        const document = await db.document.create({
          data: {
            type: quantity < 0 ? 'REMISSION' : 'RETURN',
            status: 'CONFIRMED',
            consecutive: `${name}-${f.actor.id}`,
            docDate: day(date),
            customerWorksiteId: f.sites[0].id,
            warehouseId: f.warehouse.id,
            createdBy: f.actor.id,
            items: {
              create: {
                skuId: f.skus[0].id,
                quantity: Math.abs(quantity),
                condition: f.warehouse.id,
                billingCutoffDate: cutoff ? day(cutoff) : null,
              },
            },
          },
        });
        await db.stockLedger.create({
          data: {
            movementType: quantity < 0 ? 'OUT' : 'IN',
            quantity,
            skuId: f.skus[0].id,
            ownerWarehouseId: f.warehouse.id,
            customerWorksiteId: f.sites[0].id,
            warehouseId: f.warehouse.id,
            refDocumentId: document.id,
            refDocumentType: document.type,
            createdBy: f.actor.id,
            effectiveAt: day(date),
          },
        });
        return document;
      };
      await posting('RM', '2026-08-04', -2);
      const returned = await posting('DV4', '2026-08-04', 4, '2026-07-30');
      return { posting, returned };
    };
    const payload = (quantity = 2) => ({
      type: 'RETURN' as const,
      warehouseId: f.warehouse.id,
      customerWorksiteId: f.sites[0].id,
      recipientPhone: '3001234567',
      notes: 'Fecha documento: 2026-07-31',
      items: [
        { skuId: f.skus[0].id, ownerWarehouseId: f.warehouse.id, quantity },
      ],
    });
    const count = () =>
      Promise.all([
        db.document.count(),
        db.documentItem.count(),
        db.stockLedger.count(),
      ]);
    afterAll(() => db.$disconnect());
    it('rejects direct backdating atomically when it invalidates an existing return cutoff', async () => {
      await history();
      const before = await count();
      await expect(
        docs.createDirectDocument(payload(), f.actor.id),
      ).rejects.toThrow('anterior a la entrega');
      expect(await count()).toEqual(before);
      expect(await returnHistoryIssues(db, f.sites[0].id)).toEqual([]);
    });
    it('keeps an invalid request draft and rolls approval, stock and cutoff edits back', async () => {
      const { returned } = await history();
      const draft = await db.document.create({
        data: {
          type: 'RETURN',
          status: 'DRAFT',
          docDate: day('2026-07-31'),
          warehouseId: f.warehouse.id,
          customerWorksiteId: f.sites[0].id,
          createdBy: f.actor.id,
          items: {
            create: {
              skuId: f.skus[0].id,
              condition: f.warehouse.id,
              quantity: 2,
            },
          },
        },
      });
      await expect(
        docs.approveRequestDocument(draft.id, f.actor.id),
      ).rejects.toThrow('anterior a la entrega');
      expect(
        (await db.document.findUniqueOrThrow({ where: { id: draft.id } }))
          .status,
      ).toBe('DRAFT');
      expect(
        await db.stockLedger.count({ where: { refDocumentId: draft.id } }),
      ).toBe(0);
      const item = await db.documentItem.findFirstOrThrow({
        where: { documentId: returned.id },
      });
      await expect(
        docs.updateDocumentItemBilling(
          returned.id,
          item.id,
          { billingCutoffDate: '2026-07-28' },
          f.actor.id,
        ),
      ).rejects.toThrow('anterior a la entrega');
      expect(
        (await db.documentItem.findUniqueOrThrow({ where: { id: item.id } }))
          .billingCutoffDate,
      ).toEqual(day('2026-07-30'));
    });
    it('allows only one of two individually valid concurrent retroactive returns', async () => {
      await history();
      const results = await Promise.allSettled([
        docs.createDirectDocument(payload(1), f.actor.id),
        docs.createDirectDocument(payload(1), f.actor.id),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(await returnHistoryIssues(db, f.sites[0].id)).toEqual([]);
    });
    it('returns a December partial annex, preserves unrelated lines and prevents saving incomplete results even if client omits issues', async () => {
      const { posting } = await history();
      await posting('DV2', '2026-07-31', 2, '2026-07-31');
      await db.stockLedger.create({
        data: {
          movementType: 'ON_SITE',
          quantity: 3,
          skuId: f.skus[1].id,
          ownerWarehouseId: f.warehouse.id,
          customerWorksiteId: f.sites[0].id,
          createdBy: f.actor.id,
          effectiveAt: day('2026-08-01'),
        },
      });
      const live = await new AnnexSourceService(db).prepare(
        f.sites[0].id,
        '2026-12-01',
        '2026-12-15',
        '2026-12-15',
        true,
      );
      expect(
        live.sourceIssues.some((i) => i.code === 'RETURN_ALLOCATION_REVIEW'),
      ).toBe(true);
      expect(live.input.rentals.some((r) => r.skuId === f.skus[0].id)).toBe(
        false,
      );
      expect(live.input.rentals.some((r) => r.skuId === f.skus[1].id)).toBe(
        true,
      );
      await expect(
        new AnnexesService(db, {} as any).save(
          {
            customerWorksiteId: f.sites[0].id,
            expectedRevision: 0,
            reason: 'QA incomplete',
            input: live.input,
            sourceIssues: [],
          },
          f.actor.id,
        ),
      ).rejects.toThrow('Anexo parcial');
    });
    it('persists an explicit direct commercial cutoff and rejects a cutoff after physical receipt', async () => {
      await history();
      const result = await docs.createDirectDocument(
        { ...payload(1), billingCutoffDate: '2026-07-30' },
        f.actor.id,
      );
      const item = await db.documentItem.findFirstOrThrow({
        where: { documentId: result.id },
      });
      expect(item.billingCutoffDate).toEqual(day('2026-07-30'));
      const before = await count();
      await expect(
        docs.createDirectDocument(
          { ...payload(1), billingCutoffDate: '2026-08-01' },
          f.actor.id,
        ),
      ).rejects.toThrow('posterior');
      expect(await count()).toEqual(before);
    });
    it('preserves frozen invoiced revisions instead of silently rewriting historical calculations', async () => {
      const { posting } = await history();
      const original = await new AnnexSourceService(db).prepare(
        f.sites[0].id,
        '2026-12-01',
        '2026-12-15',
        '2026-12-15',
        true,
      );
      const code = `QA-${f.actor.id}`;
      await db.annexConsultationCode.create({
        data: {
          year: 2026,
          code,
          baseCode: code,
          ordinal: 1,
          customerWorksiteId: f.sites[0].id,
          periodFrom: new Date('2026-12-01'),
          periodTo: new Date('2026-12-15'),
          through: new Date('2026-12-15'),
        },
      });
      const saved = await db.annexDraft.create({
        data: {
          annexYear: 2026,
          annexCode: code,
          customerWorksiteId: f.sites[0].id,
          periodFrom: new Date('2026-12-01T00:00:00Z'),
          periodTo: new Date('2026-12-15T00:00:00Z'),
          revision: 1,
          revisions: {
            create: {
              revision: 1,
              through: new Date('2026-12-15T00:00:00Z'),
              invoiceNumber: 'FE-QA',
              input: original.input as any,
              result: original.result as any,
              sourceIssues: original.sourceIssues as any,
              reason: 'QA frozen',
              createdBy: f.actor.id,
            },
          },
        },
      });
      await posting('DV2', '2026-07-31', 2, '2026-07-31');
      const frozen = await new AnnexSourceService(db).prepare(
        f.sites[0].id,
        '2026-12-01',
        '2026-12-15',
        '2026-12-15',
        true,
      );
      expect(frozen.invoiceNumber).toBe('FE-QA');
      expect(frozen.result).toEqual(
        JSON.parse(JSON.stringify(original.result)),
      );
      expect(
        await db.annexDraftRevision.count({ where: { draftId: saved.id } }),
      ).toBe(1);
    });
    it('includes imported serial history even when only the original ledger also stores a SKU',async()=>{
      f=await createCorrectionFlowFixture(db,true,day('2026-07-29'));
      await db.stockLedger.update({where:{id:f.ledger.id},data:{skuId:f.skus[0].id}});
      const doc=await db.document.create({data:{type:'RETURN',status:'CONFIRMED',docDate:day('2026-08-04'),customerWorksiteId:f.sites[0].id,createdBy:f.actor.id}});
      await db.stockLedger.create({data:{movementType:'IN',quantity:1,assetId:f.assets[0].id,ownerWarehouseId:f.warehouse.id,customerWorksiteId:f.sites[0].id,warehouseId:f.warehouse.id,refDocumentId:doc.id,refDocumentType:'RETURN',effectiveAt:day('2026-08-04'),createdBy:f.actor.id}});
      expect(await returnHistoryIssues(db,f.sites[0].id,doc.id)).toEqual([]);
    });
  },
);
