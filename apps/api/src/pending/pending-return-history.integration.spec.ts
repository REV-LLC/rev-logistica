import { Prisma } from '@prisma/client';
import { PendingService } from './pending.service';
import { PrismaService } from '../prisma/prisma.service';
import { DocumentsService } from '../documents/documents.service';
import { InventoryService } from '../inventory/inventory.service';
import {
  correctionTestDatabaseUrl,
  createCorrectionFlowFixture,
} from '../documents/testing/correction-flow.fixture';
import {
  GUIDE_MOVEMENT_EVENT,
  queueExpiredGuideMovement,
} from './guide-movement-outbox';
const url = correctionTestDatabaseUrl(
  process.env.RETURN_HISTORY_TEST_DATABASE_URL ?? '',
);
(url ? describe : describe.skip)(
  'pending guide confirmations with PostgreSQL',
  () => {
    const db = new PrismaService({ datasourceUrl: url });
    const day = (v: string) => new Date(`${v}T12:00:00Z`);
    const inventory = (client = db) =>
      new InventoryService(
        client,
        {
          get: async () => undefined,
          set: async () => undefined,
          del: async () => undefined,
        } as never,
        {} as never,
      );
    const docs = (client = db) =>
      new DocumentsService(
        client,
        inventory(client),
        { sendFinalIfNeeded: async () => undefined } as never,
        {} as never,
        {} as never,
      );
    const setup = async () => {
      const f = await createCorrectionFlowFixture(db, true, day('2026-09-01'));
      const asset = f.assets[0];
      await db.asset.update({
        where: { id: asset.id },
        data: { registrationNumber: `QA-${asset.id}` },
      });
      const file = await db.fileObject.create({
        data: {
          fileType: 'MOBILITY_GUIDE',
          storageKey: `qa/${asset.id}.pdf`,
          createdBy: f.actor.id,
        },
      });
      await db.mobilityGuide.create({
        data: {
          assetId: asset.id,
          fileObjectId: file.id,
          name: 'QA guía',
          issuedAt: day('2026-08-12'),
          expiresAt: day('2026-09-11'),
          createdByUserId: f.actor.id,
        },
      });
      return f;
    };
    const payload = (f: Awaited<ReturnType<typeof setup>>) => ({
      type: 'RETURN' as const,
      warehouseId: f.warehouse.id,
      customerWorksiteId: f.sites[0].id,
      recipientPhone: '3001111111',
      notes: 'Fecha documento: 2026-09-15',
      items: [{ assetId: f.assets[0].id, ownerWarehouseId: f.warehouse.id }],
    });
    const topics = (entityId?: string) =>
      db.notificationTopic.findMany({
        where: {
          eventType: GUIDE_MOVEMENT_EVENT,
          ...(entityId ? { entityId } : {}),
        },
        include: { recipients: true },
      });
    afterAll(() => db.$disconnect());
    it('queues a direct return after successful stock posting and deduplicates replay', async () => {
      const f = await setup();
      const result = await docs().createDirectDocument(payload(f), f.actor.id);
      expect(
        await db.stockLedger.count({ where: { refDocumentId: result.id } }),
      ).toBe(1);
      await db.$transaction((tx) =>
        queueExpiredGuideMovement(tx, result.id, f.actor.id),
      );
      const rows = await topics(result.id);
      expect(rows).toHaveLength(1);
      expect(rows[0].messageTemplate).toContain('2026-09-11');
      expect(rows[0].recipients.some((r) => r.userId === f.actor.id)).toBe(
        true,
      );
    });
    it('queues a physical remission after a prior return with a valid guide', async () => {
      const f = await setup();
      await db.stockLedger.create({
        data: {
          movementType: 'ADJUST',
          quantity: 1,
          assetId: f.assets[0].id,
          ownerWarehouseId: f.warehouse.id,
          warehouseId: f.warehouse.id,
          createdBy: f.actor.id,
          effectiveAt: day('2026-08-31'),
          isOpeningBalance: true,
        },
      });
      const svc = docs();
      const returned = await svc.createDirectDocument(
        { ...payload(f), notes: 'Fecha documento: 2026-09-04' },
        f.actor.id,
      );
      expect(await topics(returned.id)).toEqual([]);
      const remission = await svc.createDirectDocument(
        { ...payload(f), type: 'REMISSION', inventorySourceMode: 'WAREHOUSE' },
        f.actor.id,
      );
      expect(await topics(remission.id)).toHaveLength(1);
    });
    it('queues on request approval, not while a request is still in draft', async () => {
      const f = await setup();
      const request = await db.document.create({
        data: {
          type: 'RETURN',
          status: 'DRAFT',
          docDate: day('2026-09-15'),
          warehouseId: f.warehouse.id,
          customerWorksiteId: f.sites[0].id,
          createdBy: f.actor.id,
          items: {
            create: { assetId: f.assets[0].id, condition: f.warehouse.id },
          },
        },
      });
      expect(await topics(request.id)).toEqual([]);
      await docs().approveRequestDocument(request.id, f.actor.id);
      expect(await topics(request.id)).toHaveLength(1);
    });
    it('rolls back the event with stock and document when the caller cannot commit', async () => {
      const f = await setup();
      const before = (await topics()).length;
      const fail = new Error('QA atomic rollback');
      const proxy = new Proxy(db, {
        get(target, key) {
          if (key === '$transaction')
            return (fn: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
              db.$transaction(async (tx) => {
                await fn(tx);
                throw fail;
              });
          const val = Reflect.get(target, key, target);
          return typeof val === 'function' ? val.bind(target) : val;
        },
      });
      await expect(
        docs(proxy).createDirectDocument(payload(f), f.actor.id),
      ).rejects.toBe(fail);
      expect(
        await db.document.count({
          where: { customerWorksiteId: f.sites[0].id, type: 'RETURN' },
        }),
      ).toBe(0);
      expect((await topics()).length).toBe(before);
    });
    it('reviews an active worker outside payroll only while both scheduled entries are missing', async () => {
      const f = await setup();
      const employee = await db.employee.create({ data: {
        name: 'Operario QA asistencia', role: 'HEAVY_MACHINERY_OPERATOR', active: true,
        payrollEnabled: false, createdAt: day('2026-09-01'),
      } });
      const source = new PendingService(db, { listReminders: async () => [] } as never, {} as never);
      const alerts = async () => (await source.list(day('2026-12-16'))).items.filter(
        item => item.sourceId === employee.id && item.kind === 'ATTENDANCE_MISSING_TWO_DAYS',
      );
      expect(await alerts()).toEqual([expect.objectContaining({ details: { dates: ['2026-12-15', '2026-12-14'], requiresReview: true } })]);
      await db.worksiteAttendance.create({ data: { employeeId: employee.id, customerWorksiteId: f.sites[0].id, enteredAt: day('2026-12-15') } });
      expect(await alerts()).toEqual([]);
    });
  },
);
