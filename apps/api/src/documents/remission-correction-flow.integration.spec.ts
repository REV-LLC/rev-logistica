import { json } from 'express';
import { UppercaseBodyMiddleware } from '../common/middleware/uppercase-body.middleware';
import { FilesService } from '../files/files.service';
import { INestApplication } from '@nestjs/common';
import { JwtModule, JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { RemissionCorrectionsController } from './remission-corrections.controller';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Test, TestingModule } from '@nestjs/testing';
import { Prisma, Role } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AnnexSourceService } from '../annexes/annex-source.service';
import { CorrectionAnnexesService } from '../annexes/correction-annexes.service';
import { InventoryService } from '../inventory/inventory.service';
import { PrismaService } from '../prisma/prisma.service';
import { DocumentPdfService } from './document-pdf.service';
import {
  DocumentPdfSnapshotService,
  GENERATED_DOCUMENT_PDF,
  GENERATED_DOCUMENT_PDF_CATEGORY,
  type StagedDocumentPdf,
} from './document-pdf-snapshot.service';
import { RemissionCorrectionPlanner } from './remission-correction-planner.service';
import { RemissionCorrectionsService } from './remission-corrections.service';
import {
  correctionTestDatabaseUrl,
  installCorrectionHistoryFence,
  createCorrectionFlowFixture,
  type CorrectionFlowFixture,
} from './testing/correction-flow.fixture';

// Opt-in only: CORRECTION_TEST_DATABASE_URL=postgresql://...@localhost:15442/corrections_qa_pdf
// Apply the current Prisma schema to that disposable DB before running this suite.
const databaseUrl = correctionTestDatabaseUrl();
const qa = databaseUrl ? describe : describe.skip;

describe('correction integration database guard', () => {
  it('requires an explicit local corrections database and never uses DATABASE_URL', () => {
    expect(correctionTestDatabaseUrl('')).toBeUndefined();
    for (const url of [
      'postgresql://user:pass@production.example:15442/corrections_qa',
      'postgresql://u:p@localhost:15442/rev',
      'postgresql://u:p@localhost:5433/corrections_qa',
      'postgresql://u:p@127.0.0.1:15442/corrections_qa?host=production.example',
    ]) {
      // URL query overrides must not bypass the host allowlist.
      expect(() => correctionTestDatabaseUrl(url)).toThrow();
    }
    expect(
      correctionTestDatabaseUrl(
        'postgresql://u:p@127.0.0.1:15442/corrections_qa',
      ),
    ).toContain('corrections_qa');
    expect(
      correctionTestDatabaseUrl(
        'postgresql://u:p@127.0.0.1:5432/corrections_qa_ci',
      ),
    ).toContain('corrections_qa_ci');
  });
});

qa('historical remission corrections with real PostgreSQL', () => {
  jest.setTimeout(60000);
  let prisma: PrismaService;
  let module: TestingModule;
  let application: INestApplication;
  const bypassBefore = {
    local: process.env.AUTH_BYPASS_LOCAL,
    deployed: process.env.AUTH_BYPASS_ENABLED,
  };
  let service: RemissionCorrectionsService;
  let source: AnnexSourceService;
  let pdf: DocumentPdfSnapshotService;
  let fixture: CorrectionFlowFixture | undefined;
  let stage: jest.SpyInstance;
  let stageOriginal: jest.SpyInstance;
  const input = (preview: any) => ({
    fingerprint: preview.fingerprint,
    acknowledgeInvoicedAnnexes: true,
  });
  const confirm = (preview: any, actor = fixture!.actor.id) =>
    service.confirm(fixture!.document.id, preview.id, input(preview), actor);
  const create = async (serial = false, historicalAt?: Date) =>
    (fixture = await createCorrectionFlowFixture(prisma, serial, historicalAt));
  function staged(
    document: { id: string },
    correctionId: string,
    actorId: string,
    original = false,
  ): StagedDocumentPdf {
    const objectKey = `document/${document.id}/corrections/${correctionId}${original ? '-original' : ''}.pdf`;
    return {
      documentId: document.id,
      entityId: document.id,
      entityType: 'DOCUMENT',
      fileType: GENERATED_DOCUMENT_PDF,
      category: GENERATED_DOCUMENT_PDF_CATEGORY,
      storageKey: `https://qa.invalid/${objectKey}`,
      objectKey,
      storageProvider: 'R2',
      displayName: 'qa-remission.pdf',
      originalName: 'qa-remission.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 123,
      createdBy: actorId,
    };
  }
  beforeAll(async () => {
    prisma = new PrismaService({ datasources: { db: { url: databaseUrl! } } });
    await prisma.$connect();
    await installCorrectionHistoryFence(databaseUrl!);
    process.env.AUTH_BYPASS_LOCAL = 'false';
    process.env.AUTH_BYPASS_ENABLED = 'false';
    module = await Test.createTestingModule({
      imports: [
        JwtModule.register({
          secret: randomUUID(),
          signOptions: { expiresIn: '5m' },
        }),
      ],
      controllers: [RemissionCorrectionsController],
      providers: [
        JwtAuthGuard,
        RolesGuard,
        { provide: PrismaService, useValue: prisma },
        {
          provide: CACHE_MANAGER,
          useValue: {
            get: async () => undefined,
            set: async () => undefined,
            del: async () => undefined,
          },
        },
        InventoryService,
        DocumentPdfService,
        DocumentPdfSnapshotService,
        AnnexSourceService,
        CorrectionAnnexesService,
        RemissionCorrectionPlanner,
        RemissionCorrectionsService,
      ],
    }).compile();
    service = module.get(RemissionCorrectionsService);
    source = module.get(AnnexSourceService);
    pdf = module.get(DocumentPdfSnapshotService);
    application = module.createNestApplication();
    application.use(json());
    const uppercase = new UppercaseBodyMiddleware();
    application.use(uppercase.use.bind(uppercase));
    await application.init();
    await application.listen(0, '127.0.0.1');
  });
  beforeEach(() => {
    stage = jest
      .spyOn(pdf, 'stageCorrection')
      .mockImplementation(async (document, correction, actorId) =>
        staged(document, correction.id, actorId),
      );
    stageOriginal = jest
      .spyOn(pdf, 'stageCorrectionOriginal')
      .mockImplementation(async (document, correctionId, actorId) =>
        staged(document, correctionId, actorId, true),
      );
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    if (fixture) await fixture.cleanup();
    fixture = undefined;
  });
  afterAll(async () => {
    await application?.close();
    await prisma?.$disconnect();
    for (const [key, value] of Object.entries({
      AUTH_BYPASS_LOCAL: bypassBefore.local,
      AUTH_BYPASS_ENABLED: bypassBefore.deployed,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('uses real JWT and role guards over HTTP and rejects injected actor/date fields', async () => {
    const f = await create();
    const url = `/documents/${f.document.id}/corrections`;
    const jwt = module.get(JwtService);
    const token = (id: string, role: Role) =>
      jwt.sign({ sub: id, role, email: 'qa@qa.invalid' });
    const previewCall = jest.spyOn(service, 'preview');
    await request(application.getHttpServer())
      .post(`${url}/preview`)
      .send(f.request())
      .expect(401);
    await request(application.getHttpServer())
      .post(`${url}/preview`)
      .set('Authorization', 'Bearer invalid-qa-token')
      .send(f.request())
      .expect(401);
    for (const [role, expected] of [
      [Role.DRIVER, 403],
      [Role.EMPLOYEE, 401],
    ] as const) {
      const user = await prisma.user.create({
        data: {
          role,
          email: `http-${role}-${f.tag}@qa.invalid`,
          passwordHash: 'qa-not-a-login-hash',
        },
      });
      f.extraUsers.push(user.id);
      const response = await request(application.getHttpServer())
        .post(`${url}/preview`)
        .set('Authorization', `Bearer ${token(user.id, role)}`)
        .send(f.request());
      expect({
        role,
        status: response.status,
        body: response.body,
      }).toMatchObject({ role, status: expected });
    }
    expect(previewCall).not.toHaveBeenCalled();
    const authorization = `Bearer ${token(f.actor.id, Role.OFFICE)}`;
    for (const injection of [
      { actorId: randomUUID() },
      { docDate: '2026-12-15T00:00:00Z' },
      { authorizedAt: '2026-12-15T00:00:00Z' },
    ]) {
      await request(application.getHttpServer())
        .post(`${url}/preview`)
        .set('Authorization', authorization)
        .send({ ...f.request(), ...injection })
        .expect(400);
    }
    expect(
      await prisma.documentCorrection.count({
        where: { documentId: f.document.id },
      }),
    ).toBe(0);
    const preview = (
      await request(application.getHttpServer())
        .post(`${url}/preview`)
        .set('Authorization', authorization)
        .send(f.request())
        .expect(201)
    ).body;
    expect(preview.status).toBe('PREVIEW');
    await request(application.getHttpServer())
      .post(`${url}/${preview.id}/confirm`)
      .set('Authorization', authorization)
      .send({
        ...input(preview),
        actorId: randomUUID(),
        effectiveAt: '2026-12-15T00:00:00Z',
      })
      .expect(400);
    const result = (
      await request(application.getHttpServer())
        .post(`${url}/${preview.id}/confirm`)
        .set('Authorization', authorization)
        .send(input(preview))
        .expect(201)
    ).body;
    expect(result.status).toBe('APPLIED');
    expect((await f.state()).docDate).toBe(f.originalAt.toISOString());
    expect(
      await prisma.documentCorrection.findUnique({ where: { id: preview.id } }),
    ).toMatchObject({ createdBy: f.actor.id, actorLabel: f.actor.email });
  });

  it('protects archived PDFs and original evidence from API and retention on real database records', async () => {
    const f = await create();
    const preview = await service.preview(
      f.document.id,
      f.request(),
      f.actor.id,
    );
    const result = (await confirm(preview)) as any;
    const files = new FilesService(prisma, {} as never, pdf);
    const storage = jest
      .spyOn(files as any, 'getR2Config')
      .mockImplementation(() => {
        throw new Error('Protected evidence must never contact storage');
      });
    for (const id of [...f.files.map((file) => file.id), result.pdf.fileId]) {
      await expect(
        files.deleteFile(id, { id: f.actor.id, role: Role.OFFICE }),
      ).rejects.toMatchObject({ status: 403 });
      await expect(files.deleteFileForRetention(id)).rejects.toMatchObject({
        status: 403,
      });
    }
    expect(storage).not.toHaveBeenCalled();
    expect(
      await prisma.fileObject.count({ where: { documentId: f.document.id } }),
    ).toBe(4);
  });

  it('a failed evidence deletion during PDF staging blocks correction and can be retried safely', async () => {
    const f = await create();
    const preview = await service.preview(
      f.document.id,
      f.request(),
      f.actor.id,
    );
    const files = new FilesService(prisma, {} as never, pdf);
    const send = jest
      .fn()
      .mockRejectedValueOnce(new Error('QA storage deletion unavailable'))
      .mockResolvedValue(undefined);
    jest
      .spyOn(files as any, 'getR2Config')
      .mockReturnValue({ bucket: 'QA-only' });
    jest.spyOn(files as any, 'createR2Client').mockReturnValue({ send });
    stage.mockImplementationOnce(async (document, correction, actorId) => {
      await expect(
        files.deleteFile(f.files[1].id, { id: f.actor.id, role: Role.OFFICE }),
      ).rejects.toThrow('QA storage deletion unavailable');
      return staged(document, correction.id, actorId);
    });
    await expect(confirm(preview)).rejects.toMatchObject({ status: 409 });
    expect((await f.state()).customerWorksiteId).toBe(f.sites[0].id);
    expect((await f.state()).correctionVersion).toBe(0);
    expect(
      await prisma.fileObject.findUnique({ where: { id: f.files[1].id } }),
    ).toMatchObject({
      deletionPendingAt: expect.any(Date),
      historicalEvidence: false,
    });
    await expect(
      files.deleteFile(f.files[1].id, { id: f.actor.id, role: Role.OFFICE }),
    ).resolves.toEqual({ ok: true });
    expect(
      await prisma.fileObject.findUnique({ where: { id: f.files[1].id } }),
    ).toBeNull();
    expect(
      await prisma.fileObject.findUnique({ where: { id: f.files[0].id } }),
    ).toMatchObject({ fileType: 'GENERATED_DOCUMENT_PDF' });
    expect(
      await prisma.documentCorrection.findUnique({ where: { id: preview.id } }),
    ).toMatchObject({ status: 'BLOCKED' });
  });

  it('rolls every preview mutation back and deduplicates the proposal request', async () => {
    const f = await create();
    const before = await f.state();
    const request = f.request();
    const preview = await service.preview(f.document.id, request, f.actor.id);
    expect(preview.status).toBe('PREVIEW');
    expect((preview.preview as any).blockers).toEqual([]);
    expect((preview.preview as any).siteChange.after.id).toBe(f.sites[1].id);
    expect(await f.state()).toEqual(before);
    expect(stage).not.toHaveBeenCalled();
    expect(
      await service.preview(f.document.id, request, f.actor.id),
    ).toMatchObject({ id: preview.id, fingerprint: preview.fingerprint });
    await expect(
      service.preview(
        f.document.id,
        { ...request, reason: 'Otra razón diferente para esta propuesta' },
        f.actor.id,
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(
      await prisma.documentCorrection.count({
        where: { documentId: f.document.id },
      }),
    ).toBe(1);
  });

  it('commits site correction with exact original dates/IDs, live annexes, evidence and persistent actor', async () => {
    const f = await create();
    const before = await f.state();
    const preview = await service.preview(
      f.document.id,
      f.request(),
      f.actor.id,
    );
    const result: any = await confirm(preview);
    const after = await f.state();
    expect(result).toMatchObject({
      status: 'APPLIED',
      documentId: f.document.id,
      correctionVersion: 1,
    });
    expect(after).toMatchObject({
      id: before.id,
      docDate: before.docDate,
      createdAt: before.createdAt,
      notes: before.notes,
      customerWorksiteId: f.sites[1].id,
      correctionVersion: 1,
    });
    expect(after.items).toEqual(before.items);
    expect(after.ledger).toEqual(
      before.ledger.map((row: any) => ({
        ...row,
        customerWorksiteId: f.sites[1].id,
      })),
    );
    for (const evidence of f.files.filter(
      (file) => file.fileType !== GENERATED_DOCUMENT_PDF,
    ))
      expect(
        after.files.find((file: any) => file.id === evidence.id),
      ).toMatchObject({
        storageKey: evidence.storageKey,
        objectKey: evidence.objectKey,
        createdAt: evidence.createdAt.toISOString(),
        historicalEvidence: true,
      });
    expect(
      after.files.find((file: any) => file.id === f.files[0].id),
    ).toMatchObject({
      fileType: 'ARCHIVED_DOCUMENT_PDF',
      category: 'CORRECTION_ORIGINAL_PDF',
      storageKey: f.files[0].storageKey,
      historicalEvidence: true,
    });
    expect(
      after.files.filter(
        (file: any) => file.fileType === GENERATED_DOCUMENT_PDF,
      ),
    ).toHaveLength(1);
    const audit = await prisma.documentCorrection.findUniqueOrThrow({
      where: { id: preview.id },
    });
    expect(audit).toMatchObject({
      status: 'APPLIED',
      createdBy: f.actor.id,
      actorLabel: f.actor.email,
      reason: f.request().reason,
    });
    expect(audit.confirmedAt).not.toBeNull();
    expect(audit.appliedAt).not.toBeNull();
    expect(stage.mock.calls[0][1]).toMatchObject({
      id: preview.id,
      actor: f.actor.email,
      authorizedAt: audit.confirmedAt!.toISOString(),
    });
    const from = await source.prepare(
      f.sites[0].id,
      '2026-09-01',
      '2026-09-15',
      '2026-09-15',
      true,
    );
    const to = await source.prepare(
      f.sites[1].id,
      '2026-09-01',
      '2026-09-15',
      '2026-09-15',
      true,
    );
    expect(from.input.rentals).toHaveLength(0);
    expect(to.input.rentals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          skuId: f.skus[0].id,
          quantity: '28',
          deliveredOn: '2026-09-08',
          billingStartsOn: '2026-09-08',
        }),
      ]),
    );
    expect(
      await prisma.annexDraft.count({
        where: { customerWorksiteId: { in: f.sites.map((site) => site.id) } },
      }),
    ).toBe(0);
    expect(
      await prisma.documentEmailDelivery.count({
        where: { documentId: f.document.id },
      }),
    ).toBe(0);
    expect(
      await prisma.documentMessageDelivery.count({
        where: { documentId: f.document.id },
      }),
    ).toBe(0);
  });

  it.each(['2026-09-08T13:37:42.123Z', '2026-11-08T13:37:42.123Z'])(
    'replaces serial equipment under commercial rules effective on %s, preserving original movement identity',
    async (date) => {
      const f = await create(true, new Date(date));
      const before = await f.state();
      const beforeAssets = await prisma.asset.findMany({
        where: { id: { in: f.assets.map((asset) => asset.id) } },
        orderBy: { id: 'asc' },
      });
      const request = {
        requestId: randomUUID(),
        reason: 'La entrega física corresponde al vibrocompactador.',
        replacements: [{ itemId: f.item.id, assetId: f.assets[1].id }],
      };
      const preview = await service.preview(f.document.id, request, f.actor.id);
      expect(preview.status).toBe('PREVIEW');
      expect(await f.state()).toEqual(before);
      expect(
        await prisma.asset.findMany({
          where: { id: { in: f.assets.map((asset) => asset.id) } },
          orderBy: { id: 'asc' },
        }),
      ).toEqual(beforeAssets);
      await confirm(preview);
      const after = await f.state();
      expect(after.items[0]).toMatchObject({
        id: f.item.id,
        assetId: f.assets[1].id,
        quantity: '1',
        condition: f.warehouse.id,
        conditionNote: f.item.conditionNote,
        commercialSnapshot: { status: 'REVIEW' },
      });
      expect(JSON.stringify(after.items[0].commercialSnapshot)).not.toContain(
        'OLD-EQUIPMENT',
      );
      expect(JSON.stringify(after.items[0].commercialSnapshot)).not.toContain(
        '999999',
      );
      expect(after.ledger[0]).toEqual({
        ...before.ledger[0],
        assetId: f.assets[1].id,
      });
      const assets = await prisma.asset.findMany({
        where: { id: { in: f.assets.map((asset) => asset.id) } },
      });
      expect(
        assets.find((asset) => asset.id === f.assets[0].id)?.warehouseCurrentId,
      ).toBe(f.warehouse.id);
      expect(
        assets.find((asset) => asset.id === f.assets[1].id)?.warehouseCurrentId,
      ).toBeNull();
      expect((preview.preview as any).warnings.join(' ')).toContain(
        'modalidad comercial pendiente',
      );
      const audit = await prisma.documentCorrection.findUniqueOrThrow({
        where: { id: preview.id },
      });
      expect(
        (audit.beforeState as any).document.items[0].commercialSnapshot.reason,
      ).toBe('OLD-EQUIPMENT-SNAPSHOT-MUST-NOT-SURVIVE');
      expect(
        (audit.afterState as any).document.items[0].commercialSnapshot,
      ).toEqual(after.items[0].commercialSnapshot);
      expect((audit.afterState as any).document.docDate).toBe(date);
      expect((audit.afterState as any).document.correctionVersion).toBe(1);
    },
  );

  it('invalidates inventory across independent API caches through the committed database version', async () => {
    const f = await create();
    const cache = new Map<string, unknown>();
    const replica = new InventoryService(prisma, {
      get: async (key: string) => cache.get(key),
      set: async (key: string, value: unknown) => {
        cache.set(key, value);
      },
      del: async () => true,
    } as any);
    expect((await replica.getOnSiteInventory(f.sites[0].id)).bulk).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ skuId: f.skus[0].id, quantity: 28 }),
      ]),
    );
    expect((await replica.getOnSiteInventory(f.sites[1].id)).bulk).toHaveLength(
      0,
    );
    const cacheSize = cache.size;
    const preview = await service.preview(
      f.document.id,
      f.request(),
      f.actor.id,
    );
    await confirm(preview);
    expect((await replica.getOnSiteInventory(f.sites[0].id)).bulk).toHaveLength(
      0,
    );
    expect((await replica.getOnSiteInventory(f.sites[1].id)).bulk).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ skuId: f.skus[0].id, quantity: 28 }),
      ]),
    );
    expect(cache.size).toBeGreaterThan(cacheSize); // The old cache was deliberately never evicted on this replica.
  });

  it('blocks provider-origin replacement until its original supplier dispatch evidence is available', async () => {
    const f = await create(true);
    await prisma.warehouse.update({
      where: { id: f.warehouse.id },
      data: { type: 'ALLY' },
    });
    const request = {
      requestId: randomUUID(),
      reason: 'Se seleccionó por error otro equipo del proveedor.',
      replacements: [{ itemId: f.item.id, assetId: f.assets[1].id }],
    };
    const blocked = await service.preview(f.document.id, request, f.actor.id);
    expect(blocked.status).toBe('BLOCKED');
    expect((blocked.preview as any).blockers.join(' ')).toContain(
      'comprobante original',
    );
    await prisma.fileObject.create({
      data: {
        documentId: f.document.id,
        fileType: 'COMPROBANTE_SALIDA_PROVEEDOR',
        providerWarehouseId: f.warehouse.id,
        createdBy: f.actor.id,
        storageKey: `https://qa.invalid/${f.tag}/supplier-proof`,
        objectKey: `qa/${f.tag}/supplier-proof`,
      },
    });
    const preview = await service.preview(
      f.document.id,
      { ...request, requestId: randomUUID() },
      f.actor.id,
    );
    expect(preview.status).toBe('PREVIEW');
    await confirm(preview);
    expect((await f.state()).ledger[0]).toMatchObject({
      id: f.ledger.id,
      ownerWarehouseId: f.warehouse.id,
      assetId: f.assets[1].id,
      effectiveAt: f.originalAt.toISOString(),
    });
  });

  it('confirms one proposal concurrently exactly once and returns the same result to both callers', async () => {
    const f = await create();
    const preview = await service.preview(
      f.document.id,
      f.request(),
      f.actor.id,
    );
    let entered = 0;
    let release!: () => void;
    const bothStaged = new Promise<void>((resolve) => {
      release = resolve;
    });
    stage.mockImplementation(async (document, correction, actorId) => {
      if (++entered === 2) release();
      let timeout: ReturnType<typeof setTimeout>;
      try {
        await Promise.race([
          bothStaged,
          new Promise((_, reject) => {
            timeout = setTimeout(
              () => reject(new Error('Concurrent staging barrier timed out')),
              10000,
            );
          }),
        ]);
      } finally {
        clearTimeout(timeout!);
      }
      return staged(document, correction.id, actorId);
    });
    const results = await Promise.all([confirm(preview), confirm(preview)]);
    expect(results[0]).toEqual(results[1]);
    expect((await f.state()).correctionVersion).toBe(1);
    expect(
      await prisma.fileObject.count({
        where: { documentId: f.document.id, fileType: GENERATED_DOCUMENT_PDF },
      }),
    ).toBe(1);
    expect(
      await prisma.documentCorrection.count({
        where: { documentId: f.document.id, status: 'APPLIED' },
      }),
    ).toBe(1);
    expect(await confirm(preview)).toEqual(results[0]);
    expect(stage).toHaveBeenCalledTimes(2);
  });

  it('rejects a second stale proposal after another correction without overwriting its PDF or inventory', async () => {
    const f = await create();
    const a = await service.preview(f.document.id, f.request(), f.actor.id);
    const b = await service.preview(f.document.id, f.request(), f.actor.id);
    await confirm(a);
    const applied = await f.state();
    await expect(confirm(b)).rejects.toMatchObject({ status: 409 });
    expect(await f.state()).toEqual(applied);
    expect(
      await prisma.documentCorrection.findUnique({ where: { id: b.id } }),
    ).toMatchObject({ status: 'BLOCKED' });
  });

  it('serializes competing proposals so only one correction can commit the same original state', async () => {
    const f = await create();
    const a = await service.preview(f.document.id, f.request(), f.actor.id);
    const b = await service.preview(f.document.id, f.request(), f.actor.id);
    let entered = 0;
    let release!: () => void;
    const bothStaged = new Promise<void>((resolve) => {
      release = resolve;
    });
    stage.mockImplementation(async (document, correction, actorId) => {
      if (++entered === 2) release();
      let timeout: ReturnType<typeof setTimeout>;
      try {
        await Promise.race([
          bothStaged,
          new Promise((_, reject) => {
            timeout = setTimeout(
              () => reject(new Error('Competing staging barrier timed out')),
              10000,
            );
          }),
        ]);
      } finally {
        clearTimeout(timeout!);
      }
      return staged(document, correction.id, actorId);
    });
    const results = await Promise.allSettled([confirm(a), confirm(b)]);
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toEqual([
      expect.objectContaining({
        reason: expect.objectContaining({ status: 409 }),
      }),
    ]);
    expect((await f.state()).correctionVersion).toBe(1);
    expect(
      await prisma.documentCorrection.count({
        where: { documentId: f.document.id, status: 'APPLIED' },
      }),
    ).toBe(1);
    expect(
      await prisma.fileObject.count({
        where: { documentId: f.document.id, fileType: GENERATED_DOCUMENT_PDF },
      }),
    ).toBe(1);
  });

  it.each([{ active: false }, { role: Role.EMPLOYEE }])(
    'rechecks actor permission after staging when it changes to %j',
    async (revoked) => {
      const f = await create();
      const before = await f.state();
      const preview = await service.preview(
        f.document.id,
        f.request(),
        f.actor.id,
      );
      stage.mockImplementationOnce(async (document, correction, actorId) => {
        await prisma.user.update({ where: { id: f.actor.id }, data: revoked });
        return staged(document, correction.id, actorId);
      });
      const publish = jest.spyOn(pdf, 'publishCorrection');
      await expect(confirm(preview)).rejects.toMatchObject({ status: 403 });
      expect(publish).not.toHaveBeenCalled();
      expect(await f.state()).toEqual(before);
      expect(
        await prisma.documentCorrection.count({
          where: { documentId: f.document.id, status: 'APPLIED' },
        }),
      ).toBe(0);
    },
  );

  it('leaves originals intact on storage failure and retries the same authorized proposal', async () => {
    const f = await create();
    const before = await f.state();
    const preview = await service.preview(
      f.document.id,
      f.request(),
      f.actor.id,
    );
    stage.mockRejectedValueOnce(new Error('Injected isolated storage outage'));
    await expect(confirm(preview)).rejects.toMatchObject({ status: 503 });
    expect(await f.state()).toEqual(before);
    const failed = await prisma.documentCorrection.findUniqueOrThrow({
      where: { id: preview.id },
    });
    expect(failed.status).toBe('PREVIEW');
    expect(failed.confirmedAt).not.toBeNull();
    await confirm(preview);
    expect(stage.mock.calls[1][1].authorizedAt).toBe(
      failed.confirmedAt!.toISOString(),
    );
    expect((await f.state()).correctionVersion).toBe(1);
  });

  it('rolls back the actual PDF publication and all document/ledger mutations if publication fails after DB writes', async () => {
    const f = await create();
    const before = await f.state();
    const preview = await service.preview(
      f.document.id,
      f.request(),
      f.actor.id,
    );
    const publish = pdf.publishCorrection.bind(pdf);
    jest
      .spyOn(pdf, 'publishCorrection')
      .mockImplementationOnce(async (...args) => {
        await publish(...args);
        throw new Error('Injected failure after actual SQL publication');
      });
    await expect(confirm(preview)).rejects.toThrow('Injected failure');
    expect(await f.state()).toEqual(before);
    expect(
      (
        await prisma.documentCorrection.findUniqueOrThrow({
          where: { id: preview.id },
        })
      ).status,
    ).toBe('PREVIEW');
    await confirm(preview);
    expect((await f.state()).correctionVersion).toBe(1);
  });

  it('creates an archived original from the pre-correction representation when no generated PDF exists', async () => {
    const f = await create();
    await prisma.fileObject.delete({ where: { id: f.files[0].id } });
    const preview = await service.preview(
      f.document.id,
      f.request(),
      f.actor.id,
    );
    await confirm(preview);
    expect(stageOriginal).toHaveBeenCalledTimes(1);
    expect(stageOriginal.mock.calls[0][0]).toMatchObject({
      customerWorksite: { worksite: { name: f.worksites[0].name } },
    });
    const files = await prisma.fileObject.findMany({
      where: { documentId: f.document.id },
    });
    expect(
      files.filter((file) => file.fileType === 'ARCHIVED_DOCUMENT_PDF'),
    ).toEqual([
      expect.objectContaining({
        objectKey: `document/${f.document.id}/corrections/${preview.id}-original.pdf`,
      }),
    ]);
  });

  it('checks real active user role on every operation and requires the proposing actor to confirm', async () => {
    const f = await create();
    const preview = await service.preview(
      f.document.id,
      f.request(),
      f.actor.id,
    );
    const other = await prisma.user.create({
      data: {
        email: `other-${f.tag}@qa.invalid`,
        passwordHash: 'qa',
        role: Role.ADMIN,
      },
    });
    f.extraUsers.push(other.id);
    await expect(confirm(preview, other.id)).rejects.toMatchObject({
      status: 403,
    });
    for (const role of [Role.EMPLOYEE, Role.DRIVER, Role.WAREHOUSE_TABLET]) {
      await prisma.user.update({ where: { id: f.actor.id }, data: { role } });
      await expect(
        service.preview(f.document.id, f.request(), f.actor.id),
      ).rejects.toMatchObject({ status: 403 });
      await expect(confirm(preview)).rejects.toMatchObject({ status: 403 });
    }
    await prisma.user.update({
      where: { id: f.actor.id },
      data: { role: Role.OFFICE, active: false },
    });
    await expect(confirm(preview)).rejects.toMatchObject({ status: 403 });
    expect((await f.state()).correctionVersion).toBe(0);
    expect(stage).not.toHaveBeenCalled();
  });

  it('blocks linked returns without simulating a partial historical move', async () => {
    const f = await create();
    const returned = await prisma.document.create({
      data: {
        type: 'RETURN',
        status: 'CONFIRMED',
        docDate: new Date('2026-09-12T13:37:00Z'),
        createdBy: f.actor.id,
        customerWorksiteId: f.sites[0].id,
        consecutive: `QA-RETURN-${f.tag}`,
      },
    });
    f.extraDocuments.push(returned.id);
    await prisma.documentItem.create({
      data: {
        documentId: returned.id,
        skuId: f.skus[0].id,
        quantity: 1,
        sourceDocumentItemId: f.item.id,
      },
    });
    const before = await f.state();
    const preview = await service.preview(
      f.document.id,
      f.request(),
      f.actor.id,
    );
    expect(preview.status).toBe('BLOCKED');
    expect((preview.preview as any).blockers.join(' ')).toContain(
      returned.consecutive,
    );
    await expect(confirm(preview)).rejects.toMatchObject({ status: 409 });
    expect(await f.state()).toEqual(before);
  });

  it.each(['ITEM_QUANTITY', 'LEDGER_QUANTITY', 'DUPLICATE_POSTING'])(
    'blocks inconsistent original serialized quantities/identity (%s)',
    async (variant) => {
      const f = await create(true);
      if (variant === 'ITEM_QUANTITY')
        await prisma.documentItem.update({
          where: { id: f.item.id },
          data: { quantity: 2 },
        });
      else if (variant === 'LEDGER_QUANTITY')
        await prisma.stockLedger.update({
          where: { id: f.ledger.id },
          data: { quantity: -2 },
        });
      else {
        await prisma.documentItem.create({
          data: {
            documentId: f.document.id,
            assetId: f.assets[1].id,
            quantity: 1,
            condition: f.warehouse.id,
          },
        });
        await prisma.stockLedger.create({
          data: {
            refDocumentId: f.document.id,
            refDocumentType: 'REMISSION',
            assetId: f.assets[0].id,
            quantity: -1,
            movementType: 'OUT',
            ownerWarehouseId: f.warehouse.id,
            warehouseId: f.warehouse.id,
            customerWorksiteId: f.sites[0].id,
            effectiveAt: f.originalAt,
            createdBy: f.actor.id,
          },
        });
      }
      const before = await f.state();
      const preview = await service.preview(
        f.document.id,
        f.request(),
        f.actor.id,
      );
      expect(preview.status).toBe('BLOCKED');
      expect((preview.preview as any).blockers.join(' ')).toContain(
        'entrega original individual',
      );
      expect(await f.state()).toEqual(before);
      expect(stage).not.toHaveBeenCalled();
    },
  );

  it.each(['LATER', 'SAME_DAY', 'LEGACY_TRACE'])(
    'checks every original bulk owner when a legacy item has no explicit owner (%s)',
    async (variant) => {
      const f = await create();
      const returnedAt = new Date(
        variant === 'SAME_DAY'
          ? '2026-09-08T05:00:00Z'
          : '2026-09-12T13:37:00Z',
      );
      const second = await prisma.warehouse.create({
        data: {
          name: `QA second owner ${f.tag}`,
          type: 'OWN',
          ownerCompanyId: f.owner.id,
        },
      });
      try {
        await prisma.documentItem.update({
          where: { id: f.item.id },
          data: { condition: null },
        });
        await prisma.stockLedger.update({
          where: { id: f.ledger.id },
          data: { quantity: -14 },
        });
        await prisma.stockLedger.create({
          data: {
            refDocumentId: f.document.id,
            refDocumentType: 'REMISSION',
            skuId: f.skus[0].id,
            quantity: -14,
            movementType: 'OUT',
            ownerWarehouseId: second.id,
            warehouseId: second.id,
            customerWorksiteId: f.sites[0].id,
            effectiveAt: f.originalAt,
            createdAt: f.originalAt,
            createdBy: f.actor.id,
          },
        });
        const returned = await prisma.document.create({
          data: {
            type: 'RETURN',
            status: 'CONFIRMED',
            createdBy: f.actor.id,
            docDate: returnedAt,
            consecutive: `QA-SECOND-OWNER-${f.tag}`,
            customerWorksiteId: f.sites[0].id,
          },
        });
        f.extraDocuments.push(returned.id);
        await prisma.stockLedger.create({
          data: {
            refDocumentId: returned.id,
            skuId: f.skus[0].id,
            quantity: 7,
            movementType: 'IN',
            ownerWarehouseId: second.id,
            warehouseId: second.id,
            customerWorksiteId:
              variant === 'LEGACY_TRACE' ? null : f.sites[0].id,
            effectiveAt: returnedAt,
            createdBy: f.actor.id,
          },
        });
        const before = await f.state();
        const preview = await service.preview(
          f.document.id,
          f.request(),
          f.actor.id,
        );
        expect(preview.status).toBe('BLOCKED');
        expect((preview.preview as any).blockers.join(' ')).toContain(
          returned.consecutive,
        );
        expect(await f.state()).toEqual(before);
        expect(stage).not.toHaveBeenCalled();
      } finally {
        await prisma.stockLedger.deleteMany({
          where: { ownerWarehouseId: second.id },
        });
        await prisma.warehouse.delete({ where: { id: second.id } });
      }
    },
  );

  it('blocks FIFO bulk returns without stable item links and stale proposals after a return arrives', async () => {
    const f = await create();
    const preview = await service.preview(
      f.document.id,
      f.request(),
      f.actor.id,
    );
    const returned = await prisma.document.create({
      data: {
        type: 'RETURN',
        status: 'CONFIRMED',
        docDate: new Date('2026-09-12T13:37:00Z'),
        createdBy: f.actor.id,
        consecutive: `QA-FIFO-${f.tag}`,
      },
    });
    f.extraDocuments.push(returned.id);
    await prisma.stockLedger.create({
      data: {
        refDocumentId: returned.id,
        skuId: f.skus[0].id,
        quantity: 1,
        movementType: 'IN',
        ownerWarehouseId: f.warehouse.id,
        warehouseId: f.warehouse.id,
        customerWorksiteId: f.sites[0].id,
        effectiveAt: new Date('2026-09-12T13:37:00Z'),
        createdBy: f.actor.id,
      },
    });
    const before = await f.state();
    const blocked = await service.preview(
      f.document.id,
      f.request(),
      f.actor.id,
    );
    expect(blocked.status).toBe('BLOCKED');
    expect((blocked.preview as any).blockers.join(' ')).toContain('FIFO');
    await expect(confirm(preview)).rejects.toMatchObject({ status: 409 });
    expect(await f.state()).toEqual(before);
    expect(stage).not.toHaveBeenCalled();
  });

  it('blocks replacement when the original or replacement serial has a later physical movement', async () => {
    const f = await create(true);
    const request = {
      requestId: randomUUID(),
      reason: 'El equipo seleccionado es distinto del entregado.',
      replacements: [{ itemId: f.item.id, assetId: f.assets[1].id }],
    };
    const later = await prisma.document.create({
      data: {
        type: 'RETURN',
        status: 'CONFIRMED',
        docDate: new Date('2026-09-12T13:37:00Z'),
        createdBy: f.actor.id,
        consecutive: `QA-SERIAL-RETURN-${f.tag}`,
      },
    });
    f.extraDocuments.push(later.id);
    await prisma.stockLedger.create({
      data: {
        refDocumentId: later.id,
        assetId: f.assets[0].id,
        quantity: 1,
        movementType: 'IN',
        ownerWarehouseId: f.warehouse.id,
        warehouseId: f.warehouse.id,
        customerWorksiteId: f.sites[0].id,
        effectiveAt: new Date('2026-09-12T13:37:00Z'),
        createdBy: f.actor.id,
      },
    });
    const before = await f.state();
    const preview = await service.preview(f.document.id, request, f.actor.id);
    expect(preview.status).toBe('BLOCKED');
    expect((preview.preview as any).blockers.join(' ')).toContain(
      later.consecutive,
    );
    expect(await f.state()).toEqual(before);
    expect(
      await prisma.asset.findUnique({ where: { id: f.assets[1].id } }),
    ).toMatchObject({ warehouseCurrentId: f.warehouse.id });
    expect(stage).not.toHaveBeenCalled();
  });

  it.each(['LINKED', 'FIFO'])(
    'fences a READ COMMITTED %s return that began before the final correction snapshot',
    async (origin) => {
      const f = await create();
      const before = await f.state();
      const preview = await service.preview(
        f.document.id,
        f.request(),
        f.actor.id,
      );
      const deferred = () => {
        let resolve!: () => void;
        return {
          promise: new Promise<void>((r) => {
            resolve = r;
          }),
          resolve: () => resolve(),
        };
      };
      const returnStarted = deferred();
      const releaseReturn = deferred();
      const finalSnapshot = deferred();
      let returning: Promise<void> | undefined;
      let writerPid = 0;
      let correctionPid = 0;
      let stagedReady = false;
      const planner = module.get(RemissionCorrectionPlanner);
      const load = planner.load.bind(planner);
      jest.spyOn(planner, 'load').mockImplementation(async (tx, documentId) => {
        const document = await load(tx, documentId);
        if (stagedReady && !correctionPid) {
          correctionPid = (
            await tx.$queryRaw<
              Array<{ pid: number }>
            >`SELECT pg_backend_pid() AS pid`
          )[0].pid;
          finalSnapshot.resolve();
        }
        return document;
      });
      stage.mockImplementationOnce(async (document, correction, actorId) => {
        returning = prisma.$transaction(
          async (tx) => {
            writerPid = (
              await tx.$queryRaw<
                Array<{ pid: number }>
              >`SELECT pg_backend_pid() AS pid`
            )[0].pid;
            const returned = await tx.document.create({
              data: {
                type: 'RETURN',
                status: 'DRAFT',
                docDate: new Date('2026-09-12T13:37:00Z'),
                createdBy: f.actor.id,
                customerWorksiteId: f.sites[0].id,
                consecutive: `QA-RACE-RETURN-${f.tag}`,
              },
            });
            f.extraDocuments.push(returned.id);
            returnStarted.resolve();
            await releaseReturn.promise;
            await tx.documentItem.create({
              data: {
                documentId: returned.id,
                skuId: f.skus[0].id,
                quantity: 1,
                ...(origin === 'LINKED'
                  ? { sourceDocumentItemId: f.item.id }
                  : {}),
              },
            });
            await module.get(InventoryService).moveIn(
              {
                documentId: returned.id,
                warehouseId: f.warehouse.id,
                customerWorksiteId: f.sites[0].id,
                items: [
                  {
                    skuId: f.skus[0].id,
                    quantity: 1,
                    ownerWarehouseId: f.warehouse.id,
                  },
                ],
              },
              f.actor.id,
              tx,
            );
            await tx.document.update({
              where: { id: returned.id },
              data: { status: 'CONFIRMED' },
            });
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
            timeout: 30000,
          },
        );
        await returnStarted.promise;
        stagedReady = true;
        return staged(document, correction.id, actorId);
      });
      const confirming = confirm(preview).then(
        (value) => ({ value, error: undefined }),
        (error) => ({ error, value: undefined }),
      );
      try {
        let timer: ReturnType<typeof setTimeout>;
        try {
          await Promise.race([
            finalSnapshot.promise,
            new Promise((_, reject) => {
              timer = setTimeout(
                () => reject(new Error('Final snapshot was not reached')),
                10000,
              );
            }),
          ]);
        } finally {
          clearTimeout(timer!);
        }
        // Observe the real PostgreSQL wait rather than guessing transaction order with sleeps.
        const deadline = Date.now() + 5000;
        let blocked = false;
        while (Date.now() < deadline) {
          const blockers = await prisma.$queryRaw<
            Array<{ pids: number[] }>
          >`SELECT pg_blocking_pids(${correctionPid}::int) AS pids`;
          if (blockers[0].pids.includes(writerPid)) {
            blocked = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(blocked).toBe(true);
        releaseReturn.resolve();
        const writerOutcome = await returning!.then(
          () => ({ error: undefined }),
          (error) => ({ error }),
        );
        const outcome = await confirming;
        if (!writerOutcome.error) {
          expect(outcome.error).toMatchObject({ status: 409 });
          expect(await f.state()).toEqual(before);
          expect(
            await prisma.documentCorrection.count({
              where: { documentId: f.document.id, status: 'APPLIED' },
            }),
          ).toBe(0);
        } else {
          // PostgreSQL may choose the older RC writer as the deadlock victim. That is safe only if all of its rows roll back.
          expect(['P2034', 'P2010']).toContain(writerOutcome.error.code);
          expect(
            await prisma.document.count({
              where: { id: { in: f.extraDocuments } },
            }),
          ).toBe(0);
          expect(
            await prisma.documentItem.count({
              where: { sourceDocumentItemId: f.item.id },
            }),
          ).toBe(0);
          if (outcome.error) {
            expect(outcome.error).toMatchObject({ status: 409 });
            expect(await f.state()).toEqual(before);
          } else expect((await f.state()).correctionVersion).toBe(1);
        }
      } finally {
        releaseReturn.resolve();
        await returning?.catch(() => undefined);
        await confirming;
      }
    },
  );

  it('blocks correction while any original evidence has a pending deletion claim', async () => {
    const f = await create();
    await prisma.fileObject.update({
      where: { id: f.files[1].id },
      data: { deletionPendingAt: new Date() },
    });
    const before = await f.state();
    const preview = await service.preview(
      f.document.id,
      f.request(),
      f.actor.id,
    );
    expect(preview.status).toBe('BLOCKED');
    expect((preview.preview as any).blockers.join(' ')).toContain(
      'eliminación de evidencia en curso',
    );
    await expect(confirm(preview)).rejects.toMatchObject({ status: 409 });
    expect(await f.state()).toEqual(before);
    expect(stage).not.toHaveBeenCalled();
  });

  it('rejects drafts and missing reasons before creating a proposal', async () => {
    const f = await create();
    await expect(
      service.preview(
        f.document.id,
        { ...f.request(), reason: '' },
        f.actor.id,
      ),
    ).rejects.toMatchObject({ status: 400 });
    await prisma.document.update({
      where: { id: f.document.id },
      data: { status: 'DRAFT' },
    });
    await expect(
      service.preview(f.document.id, f.request(), f.actor.id),
    ).rejects.toMatchObject({ status: 400 });
    expect(
      await prisma.documentCorrection.count({
        where: { documentId: f.document.id },
      }),
    ).toBe(0);
  });
});
