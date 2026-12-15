import { InventoryService } from '../inventory/inventory.service';
import { AssetsService } from '../assets/assets.service';
import { Prisma } from '@prisma/client';
import { calculateAnnex } from '../annexes/annex-engine';
import { Test, type TestingModule } from '@nestjs/testing';
import { type INestApplication } from '@nestjs/common';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { WorksiteTransfersController } from './worksite-transfers.controller';
import { UppercaseBodyMiddleware } from '../common/middleware/uppercase-body.middleware';
import { json } from 'express';
import http from 'supertest';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AnnexSourceService } from '../annexes/annex-source.service';
import { CorrectionAnnexesService } from '../annexes/correction-annexes.service';
import { DocumentPdfSnapshotService } from '../documents/document-pdf-snapshot.service';
import { WorksiteTransferPlanner } from './worksite-transfer-planner.service';
import { WorksiteTransfersService } from './worksite-transfers.service';
import {
  correctionTestDatabaseUrl,
  createCorrectionFlowFixture,
  type CorrectionFlowFixture,
} from '../documents/testing/correction-flow.fixture';
const url = correctionTestDatabaseUrl(
  process.env.WORKSITE_TRANSFER_TEST_DATABASE_URL ?? '',
);
const qa = url ? describe : describe.skip;
qa('worksite transfers PostgreSQL domain integration', () => {
  jest.setTimeout(60000);
  const db = new PrismaService({ datasourceUrl: url });
  const source = new AnnexSourceService(db);
  const annexes = new CorrectionAnnexesService(source);
  const pdf = new DocumentPdfSnapshotService(db, {} as never);
  const planner = new WorksiteTransferPlanner(source, annexes, pdf);
  const service = new WorksiteTransfersService(db, planner, pdf);
  let f: CorrectionFlowFixture;
  let app: INestApplication;
  let module: TestingModule;
  const req = (
    mode = 'PHYSICAL',
    arrivedAt: string | null = '2026-09-12T13:00:00Z',
  ) => ({
    requestId: randomUUID(),
    mode,
    originSiteId: f.sites[0].id,
    destinationSiteId: f.sites[1].id,
    reason: 'Traslado solicitado por el cliente',
    ...(mode === 'PHYSICAL'
      ? {
          departedAt: '2026-09-10T13:00:00Z',
          ...(arrivedAt ? { arrivedAt } : {}),
        }
      : {}),
    items: [{ sourceLedgerId: f.ledger.id, quantity: '2' }],
  });
  const confirm = (p: any) =>
    service.confirm(
      p.id,
      { fingerprint: p.fingerprint, acknowledgeInvoicedAnnexes: true },
      f.actor.id,
    );
  beforeAll(async () => {
    await db.$connect();
    process.env.AUTH_BYPASS_LOCAL = 'false';
    process.env.AUTH_BYPASS_ENABLED = 'false';
    module = await Test.createTestingModule({
      imports: [JwtModule.register({ secret: randomUUID() })],
      controllers: [WorksiteTransfersController],
      providers: [
        { provide: PrismaService, useValue: db },
        JwtAuthGuard,
        RolesGuard,
        { provide: WorksiteTransfersService, useValue: service },
      ],
    }).compile();
    app = module.createNestApplication();
    app.use(json());
    const uppercase = new UppercaseBodyMiddleware();
    app.use(uppercase.use.bind(uppercase));
    await app.init();
    await app.listen(0, '127.0.0.1');
  });
  beforeEach(async () => {
    f = await createCorrectionFlowFixture(
      db,
      false,
      new Date('2026-09-08T13:37:00Z'),
    );
    jest.spyOn(pdf, 'stageTransfer').mockImplementation(async (d, c, a) => ({
      documentId: d.id,
      entityId: d.id,
      entityType: 'DOCUMENT',
      fileType: 'GENERATED_DOCUMENT_PDF',
      category: 'GENERATED_DOCUMENT_PDF_V3',
      displayName: 'QA.pdf',
      originalName: 'QA.pdf',
      objectKey: `document/${d.id}/worksite-transfers/${c}.pdf`,
      storageKey: `https://qa.invalid/${c}/${d.id}.pdf`,
      storageProvider: 'R2',
      mimeType: 'application/pdf',
      sizeBytes: 123,
      createdBy: a,
    }));
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    if (f) {
      await db.stockLedger.deleteMany({
        where: { refDocumentId: { in: f.extraDocuments } },
      });
      await db.documentItem.deleteMany({
        where: { documentId: { in: f.extraDocuments } },
      });
      await db.document.deleteMany({ where: { id: { in: f.extraDocuments } } });
      await db.appSetting.deleteMany({
        where: {
          key: {
            in: f.sites.map((site) => `annex-minimums:worksite:${site.id}`),
          },
        },
      });
      await db.annexDraftRevision.deleteMany({
        where: {
          draft: { customerWorksiteId: { in: f.sites.map((s) => s.id) } },
        },
      });
      await db.annexDraft.deleteMany({
        where: { customerWorksiteId: { in: f.sites.map((s) => s.id) } },
      });
      const transfers = await db.worksiteTransfer.findMany({
        where: { originSiteId: f.sites[0].id },
      });
      const ids = transfers.map((t) => t.id);
      const docs = transfers.flatMap((t) =>
        [t.outboundDocumentId, t.inboundDocumentId].filter(Boolean),
      ) as string[];
      await db.worksiteTransferCommand.deleteMany({
        where: { transferId: { in: ids } },
      });
      await db.worksiteTransferLine.deleteMany({
        where: { transferId: { in: ids } },
      });
      await db.worksiteTransfer.updateMany({
        where: { id: { in: ids } },
        data: { outboundDocumentId: null, inboundDocumentId: null },
      });
      await db.fileObject.deleteMany({ where: { documentId: { in: docs } } });
      await db.stockLedger.deleteMany({
        where: { worksiteTransferId: { in: ids } },
      });
      await db.documentItem.deleteMany({ where: { documentId: { in: docs } } });
      await db.document.deleteMany({ where: { id: { in: docs } } });
      await db.worksiteTransfer.deleteMany({ where: { id: { in: ids } } });
      await f.cleanup();
    }
  });
  afterAll(async () => {
    await app?.close();
    await db.$disconnect();
  });
  it('splits the billing day on arrival, preserves owner and original movements, and is idempotent', async () => {
    const request = req();
    const p = await service.preview(request, f.actor.id);
    expect(p.preview.originBillsThrough).toBe('2026-09-12');
    expect(p.preview.destinationBillsFrom).toBe('2026-09-13');
    expect(await service.preview(request, f.actor.id)).toEqual(p);
    const result = await confirm(p);
    expect(await confirm(p)).toEqual(result);
    const origin = await source.prepare(
      f.sites[0].id,
      '2026-09-01',
      '2026-09-15',
      '2026-09-15',
      false,
    );
    const destination = await source.prepare(
      f.sites[1].id,
      '2026-09-01',
      '2026-09-15',
      '2026-09-15',
      false,
    );
    expect(destination.input.rentals[0].billingStartsOn).toBe('2026-09-13');
    expect(
      destination.result.lines
        .filter((l) => l.kind === 'DAY')
        .map((l) => l.date),
    ).toEqual(['2026-09-13', '2026-09-14', '2026-09-15']);
    expect(origin.input.rentals[0].returns[0].billingCutoffDate).toBe(
      '2026-09-12',
    );
    expect(
      await db.stockLedger.findUnique({ where: { id: f.ledger.id } }),
    ).toMatchObject({
      effectiveAt: f.ledger.effectiveAt,
      quantity: f.ledger.quantity,
    });
    expect(
      await db.stockLedger.count({
        where: { worksiteTransferId: p.transferId, warehouseId: { not: null } },
      }),
    ).toBe(0);
  });
  it('keeps origin billing in transit and receives with the actual arrival date', async () => {
    const p = await service.preview(req('PHYSICAL', null), f.actor.id);
    await confirm(p);
    const transit = await source.prepare(
      f.sites[0].id,
      '2026-09-01',
      '2026-09-15',
      '2026-09-15',
      false,
    );
    expect(transit.input.rentals[0].returns).toHaveLength(0);
    const receipt = await service.preview(
      {
        requestId: randomUUID(),
        arrivedAt: '2026-09-14T17:00:00Z',
        reason: 'Recepción confirmada en obra destino',
      },
      f.actor.id,
      p.transferId,
    );
    await confirm(receipt);
    const destination = await source.prepare(
      f.sites[1].id,
      '2026-09-01',
      '2026-09-15',
      '2026-09-15',
      false,
    );
    expect(destination.input.rentals[0].billingStartsOn).toBe('2026-09-15');
    expect(
      await db.fileObject.count({
        where: {
          documentId: (
            await db.worksiteTransfer.findUniqueOrThrow({
              where: { id: p.transferId },
            })
          ).outboundDocumentId,
          fileType: 'ARCHIVED_DOCUMENT_PDF',
        },
      }),
    ).toBe(1);
  });
  it('corrects only selected quantities with the original billing date', async () => {
    const p = await service.preview(req('CORRECTION'), f.actor.id);
    await confirm(p);
    const dest = await source.prepare(
      f.sites[1].id,
      '2026-09-01',
      '2026-09-15',
      '2026-09-15',
      false,
    );
    expect(dest.input.rentals[0].deliveredOn).toBe('2026-09-08');
    expect(dest.input.rentals[0].quantity).toBe('2');
    expect(dest.input.rentals[0].billingStartsOn).toBe('2026-09-08');
    const origin = await source.prepare(
      f.sites[0].id,
      '2026-09-01',
      '2026-09-15',
      '2026-09-15',
      false,
    );
    expect(origin.input.rentals[0].quantity).toBe(
      f.ledger.quantity.abs().minus(2).toString(),
    );
    expect(
      (await db.document.findUniqueOrThrow({ where: { id: f.document.id } }))
        .customerWorksiteId,
    ).toBe(f.sites[0].id);
  });
  it('rolls back after PDF failure and retries the same command', async () => {
    const p = await service.preview(req(), f.actor.id);
    (pdf.stageTransfer as jest.Mock).mockRejectedValueOnce(
      new Error('storage down'),
    );
    await expect(confirm(p)).rejects.toThrow('PDF');
    expect(
      await db.stockLedger.count({
        where: { worksiteTransferId: p.transferId },
      }),
    ).toBe(0);
    await confirm(p);
    expect(
      await db.stockLedger.count({
        where: { worksiteTransferId: p.transferId },
      }),
    ).toBe(2);
  });
  it('rejects stale previews and inactive actors without partial writes', async () => {
    const p = await service.preview(req(), f.actor.id);
    await db.document.update({
      where: { id: f.document.id },
      data: { notes: 'Otra modificación concurrente' },
    });
    await expect(confirm(p)).rejects.toThrow('Cambió');
    expect(
      await db.stockLedger.count({
        where: { worksiteTransferId: p.transferId },
      }),
    ).toBe(0);
    await db.user.update({
      where: { id: f.actor.id },
      data: { active: false },
    });
    await expect(service.context(f.sites[0].id, f.actor.id)).rejects.toThrow(
      'activos',
    );
  });
  it('same-day arrival belongs entirely to origin and confirmation races apply once', async () => {
    const p = await service.preview(
      req('PHYSICAL', '2026-09-10T17:00:00Z'),
      f.actor.id,
    );
    const results = await Promise.all([confirm(p), confirm(p)]);
    expect(results[0]).toEqual(results[1]);
    expect(
      await db.stockLedger.count({
        where: { worksiteTransferId: p.transferId },
      }),
    ).toBe(2);
    const dest = await source.prepare(
      f.sites[1].id,
      '2026-09-01',
      '2026-09-15',
      '2026-09-15',
    );
    expect(dest.input.rentals[0].billingStartsOn).toBe('2026-09-11');
    expect(
      dest.result.lines
        .filter((l) => l.kind === 'DAY')
        .some((l) => l.date === '2026-09-10'),
    ).toBe(false);
  });
  it('competing transfers cannot consume the same remaining stock', async () => {
    const first = req();
    first.items[0].quantity = '28';
    const second = { ...first, requestId: randomUUID() };
    const a = await service.preview(first, f.actor.id),
      b = await service.preview(second, f.actor.id);
    const outcomes = await Promise.allSettled([confirm(a), confirm(b)]);
    expect(outcomes.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      await db.worksiteTransfer.count({
        where: { originSiteId: f.sites[0].id, status: 'ARRIVED' },
      }),
    ).toBe(1);
  });
  it('rebuilds invoice annex revisions, preserving transport and manual pricing on corrected quantities', async () => {
    const prepared = await source.prepare(
      f.sites[0].id,
      '2026-09-01',
      '2026-09-15',
      '2026-09-15',
    );
    const input = structuredClone(prepared.input);
    input.rentals[0].pricing = {
      basePrice: '350.00',
      effectivePrice: '200.00',
      adjustmentSource: 'MANUAL',
      adjustmentReason: 'Acuerdo de prueba',
    };
    input.rentals[0].waivedDays = [
      { date: '2026-09-09', reason: 'Día pactado' },
    ];
    input.transport = {
      outbound: { quantity: '1', unitPrice: '5000' },
      return: { quantity: '0', unitPrice: '0' },
    };
    const code = `QA-${randomUUID()}`;
    const draft = await db.annexDraft.create({
      data: {
        annexYear: 2026,
        annexCode: code,
        customerWorksiteId: f.sites[0].id,
        periodFrom: new Date('2026-09-01'),
        periodTo: new Date('2026-09-15'),
        revisions: {
          create: {
            revision: 1,
            through: new Date('2026-09-15'),
            input: input as any,
            result: calculateAnnex(input) as any,
            sourceIssues: [],
            invoiceNumber: 'QA-FACTURA',
            reason: 'QA corte',
            createdBy: f.actor.id,
          },
        },
      },
    });
    const p = await service.preview(req('CORRECTION'), f.actor.id);
    expect(p.preview.annexes).toHaveLength(1);
    await expect(
      service.confirm(
        p.id,
        { fingerprint: p.fingerprint, acknowledgeInvoicedAnnexes: false },
        f.actor.id,
      ),
    ).rejects.toThrow('facturados');
    await confirm(p);
    const revisions = await db.annexDraftRevision.findMany({
      where: { draftId: draft.id },
      orderBy: { revision: 'asc' },
    });
    expect(revisions).toHaveLength(2);
    expect(revisions[1].invoiceNumber).toBe('QA-FACTURA');
    expect((revisions[1].input as any).transport).toEqual(input.transport);
    const destination = await source.prepare(
      f.sites[1].id,
      '2026-09-01',
      '2026-09-15',
      '2026-09-15',
    );
    expect(destination.input.rentals[0].pricing.effectivePrice).toBe('200.00');
    expect(destination.input.rentals[0].waivedDays).toEqual(
      input.rentals[0].waivedDays,
    );
  });
  it('supports serialized stock without changing ownership', async () => {
    await f.cleanup();
    f = await createCorrectionFlowFixture(
      db,
      true,
      new Date('2026-09-08T13:37:00Z'),
    );
    await db.documentItem.update({
      where: { id: f.item.id },
      data: { commercialSnapshot: Prisma.DbNull },
    });
    const request = req();
    request.items[0].quantity = '1';
    const p = await service.preview(request, f.actor.id);
    await confirm(p);
    const location = await db.stockLedger.findFirst({
      where: { assetId: f.assets[0].id },
      orderBy: { appendOrder: 'desc' },
    });
    expect(location?.customerWorksiteId).toBe(f.sites[1].id);
    expect(location?.ownerWarehouseId).toBe(f.warehouse.id);
  });
  it('preserves ordinary billing after the commercial v2 cutoff', async () => {
    await db.document.update({
      where: { id: f.document.id },
      data: { docDate: new Date('2026-11-08T13:37:00Z') },
    });
    await db.stockLedger.update({
      where: { id: f.ledger.id },
      data: { effectiveAt: new Date('2026-11-08T13:37:00Z') },
    });
    const request = req();
    request.departedAt = '2026-11-10T13:00:00Z';
    request.arrivedAt = '2026-11-12T17:00:00Z';
    const p = await service.preview(request, f.actor.id);
    await confirm(p);
    const dest = await source.prepare(
      f.sites[1].id,
      '2026-11-01',
      '2026-11-15',
      '2026-11-15',
    );
    expect(
      dest.result.lines.filter((l) => l.kind === 'DAY').map((l) => l.date),
    ).toEqual(['2026-11-13', '2026-11-14', '2026-11-15']);
  });
  it('enforces JWT, OFFICE/ADMIN roles and the real active actor over HTTP', async () => {
    const jwt = module.get(JwtService);
    const token = (role: string) =>
      jwt.sign({ sub: f.actor.id, role, email: f.actor.email });
    const path = `/worksite-transfers/context/${f.sites[0].id}`;
    await http(app.getHttpServer()).get(path).expect(401);
    await http(app.getHttpServer())
      .get(path)
      .set('Authorization', `Bearer ${token('DRIVER')}`)
      .expect(403);
    await http(app.getHttpServer())
      .get(path)
      .set('Authorization', `Bearer ${token('OFFICE')}`)
      .expect(200);
    await http(app.getHttpServer())
      .post('/worksite-transfers/preview')
      .set('Authorization', `Bearer ${token('OFFICE')}`)
      .send({ ...req(), createdBy: randomUUID() })
      .expect(400);
    const p = await http(app.getHttpServer())
      .post('/worksite-transfers/preview')
      .set('Authorization', `Bearer ${token('OFFICE')}`)
      .send(req())
      .expect(201);
    await http(app.getHttpServer())
      .post(`/worksite-transfers/commands/${p.body.id}/confirm`)
      .set('Authorization', `Bearer ${token('OFFICE')}`)
      .send({
        fingerprint: p.body.fingerprint,
        acknowledgeInvoicedAnnexes: true,
      })
      .expect(201);
  });
  it('continues the rental minimum across worksites without charging it at transfer departure', async () => {
    await db.appSetting.create({
      data: {
        category: 'ANNEX',
        key: `annex-minimums:worksite:${f.sites[0].id}`,
        value: { days: { [f.skus[0].id]: 10 }, hours: {} },
      },
    });
    const p = await service.preview(req(), f.actor.id);
    await confirm(p);
    const origin = await source.prepare(
      f.sites[0].id,
      '2026-09-01',
      '2026-09-15',
      '2026-09-15',
    );
    expect(origin.result.lines.some((l) => l.key.includes(':minimum:'))).toBe(
      false,
    );
    const transfer = await db.worksiteTransfer.findUniqueOrThrow({
      where: { id: p.transferId },
      include: { lines: true },
    });
    const line = transfer.lines[0];
    expect(line.minimumDays).toBe(10);
    expect(line.priorBillableDays.toString()).toBe('5');
    const returned = await db.document.create({
      data: {
        type: 'RETURN',
        status: 'CONFIRMED',
        consecutive: `QA-${randomUUID()}`,
        customerWorksiteId: f.sites[1].id,
        docDate: new Date('2026-09-15T18:00:00Z'),
        createdBy: f.actor.id,
        items: {
          create: {
            skuId: f.skus[0].id,
            quantity: 2,
            condition: f.warehouse.id,
            sourceDocumentItemId: line.inboundItemId,
            billingCutoffDate: new Date('2026-09-15T18:00:00Z'),
          },
        },
        ledger: {
          create: {
            skuId: f.skus[0].id,
            quantity: 2,
            ownerWarehouseId: f.warehouse.id,
            warehouseId: f.warehouse.id,
            customerWorksiteId: f.sites[1].id,
            movementType: 'IN',
            effectiveAt: new Date('2026-09-15T18:00:00Z'),
            createdBy: f.actor.id,
            refDocumentType: 'RETURN',
          },
        },
      },
    });
    f.extraDocuments.push(returned.id);
    const dest = await source.prepare(
      f.sites[1].id,
      '2026-09-01',
      '2026-09-15',
      '2026-09-15',
    );
    const minimum = dest.result.lines.find((l) => l.key.includes(':minimum:'));
    expect(minimum?.billableUnits).toBe('2');
  });
  it('keeps own serialized catalogue and asset card consistent during transit and arrival', async () => {
    await f.cleanup();
    f = await createCorrectionFlowFixture(
      db,
      true,
      new Date('2026-09-08T13:37:00Z'),
    );
    await db.documentItem.update({
      where: { id: f.item.id },
      data: { commercialSnapshot: Prisma.DbNull },
    });
    const opening = await db.document.create({
      data: {
        type: 'ADJUSTMENT',
        status: 'CONFIRMED',
        createdBy: f.actor.id,
        docDate: new Date('2026-09-01T13:00:00Z'),
        ledger: {
          create: {
            assetId: f.assets[0].id,
            quantity: 1,
            warehouseId: f.warehouse.id,
            ownerWarehouseId: f.warehouse.id,
            movementType: 'ADJUST',
            effectiveAt: new Date('2026-09-01T13:00:00Z'),
            isOpeningBalance: true,
            createdBy: f.actor.id,
          },
        },
      },
    });
    f.extraDocuments.push(opening.id);
    const inventory = new InventoryService(db, {
      get: async () => undefined,
      set: async () => undefined,
      del: async () => undefined,
    } as never);
    const assets = new AssetsService(db, {} as never);
    const request = req('PHYSICAL', null);
    request.items[0].quantity = '1';
    const p = await service.preview(request, f.actor.id);
    await confirm(p);
    const inTransit = (
      await inventory.getOwnerAssetCatalog(f.warehouse.id)
    ).serial.find((a) => a.assetId === f.assets[0].id)!;
    expect(inTransit.status).toBe('TRANSIT');
    expect(inTransit.isAvailableInOwnerWarehouse).toBe(false);
    expect(inTransit.balance?.isConsistent).toBe(true);
    expect((await assets.getAssetLocation(f.assets[0].id)).locationType).toBe(
      'IN_TRANSIT',
    );
    const receipt = await service.preview(
      {
        requestId: randomUUID(),
        arrivedAt: '2026-09-12T17:00:00Z',
        reason: 'Llegada validada para lectura compartida',
      },
      f.actor.id,
      p.transferId,
    );
    await confirm(receipt);
    const arrived = (
      await inventory.getOwnerAssetCatalog(f.warehouse.id)
    ).serial.find((a) => a.assetId === f.assets[0].id)!;
    expect(arrived.status).toBe('OUT');
    expect(arrived.location.id).toBe(f.sites[1].id);
    expect(arrived.isAvailableInOwnerWarehouse).toBe(false);
    expect((await assets.getAssetLocation(f.assets[0].id)).locationType).toBe(
      'CUSTOMER_WORKSITE',
    );
  });
  it('blocks a historical arrival that would silently consume an unrelated legacy return in destination', async () => {
    const delivery = await db.document.create({
      data: {
        type: 'REMISSION',
        status: 'CONFIRMED',
        createdBy: f.actor.id,
        customerWorksiteId: f.sites[1].id,
        docDate: new Date('2026-09-10T13:00:00Z'),
        items: {
          create: {
            skuId: f.skus[0].id,
            quantity: 5,
            condition: f.warehouse.id,
          },
        },
        ledger: {
          create: {
            skuId: f.skus[0].id,
            quantity: -5,
            movementType: 'OUT',
            warehouseId: f.warehouse.id,
            ownerWarehouseId: f.warehouse.id,
            customerWorksiteId: f.sites[1].id,
            effectiveAt: new Date('2026-09-10T13:00:00Z'),
            createdBy: f.actor.id,
            refDocumentType: 'REMISSION',
          },
        },
      },
    });
    f.extraDocuments.push(delivery.id);
    const returned = await db.document.create({
      data: {
        type: 'RETURN',
        status: 'CONFIRMED',
        createdBy: f.actor.id,
        customerWorksiteId: f.sites[1].id,
        docDate: new Date('2026-09-12T13:00:00Z'),
        items: {
          create: {
            skuId: f.skus[0].id,
            quantity: 1,
            condition: f.warehouse.id,
          },
        },
        ledger: {
          create: {
            skuId: f.skus[0].id,
            quantity: 1,
            movementType: 'IN',
            warehouseId: f.warehouse.id,
            ownerWarehouseId: f.warehouse.id,
            customerWorksiteId: f.sites[1].id,
            effectiveAt: new Date('2026-09-12T13:00:00Z'),
            createdBy: f.actor.id,
            refDocumentType: 'RETURN',
          },
        },
      },
    });
    f.extraDocuments.push(returned.id);
    await expect(
      service.preview(req('CORRECTION'), f.actor.id),
    ).rejects.toThrow('devoluciones anteriores');
    expect(
      await db.stockLedger.count({
        where: {
          customerWorksiteId: f.sites[1].id,
          worksiteTransferId: { not: null },
        },
      }),
    ).toBe(0);
  });
});
