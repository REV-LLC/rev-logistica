import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { Role } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

/** Never falls back to DATABASE_URL: these tests may only touch an explicitly selected local QA database. */
export function correctionTestDatabaseUrl(
  value = process.env.CORRECTION_TEST_DATABASE_URL,
): string | undefined {
  if (!value) return undefined;
  const url = new URL(value);
  if (
    url.search ||
    url.hash ||
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    !['15442', '5432'].includes(url.port) ||
    !/^\/corrections_[a-z0-9_]+$/.test(url.pathname)
  ) {
    throw new Error(
      'CORRECTION_TEST_DATABASE_URL must target localhost:{15442,5432}/corrections_*; remote and production databases are forbidden.',
    );
  }
  return url.toString();
}

/** db push cannot install PostgreSQL constraint triggers. Apply the real idempotent migration to the guarded QA database. */
export async function installCorrectionHistoryFence(value: string) {
  const databaseUrl = correctionTestDatabaseUrl(value);
  if (!databaseUrl)
    throw new Error('An explicit correction QA database is required.');
  const sql = readFileSync(
    join(
      __dirname,
      '../../../prisma/migrations/20261215000001_correction_history_fence/migration.sql',
    ),
    'utf8',
  );
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

export async function createCorrectionFlowFixture(
  prisma: PrismaService,
  serial = false,
  historicalAt?: Date,
) {
  const tag = randomUUID();
  const actor = await prisma.user.create({
    data: {
      email: `correction-${tag}@qa.invalid`,
      passwordHash: 'qa-not-a-login-hash',
      role: Role.OFFICE,
    },
  });
  const owner = await prisma.owner.create({
    data: { name: `QA owner ${tag}`, category: 'INTERNAL' },
  });
  const warehouse = await prisma.warehouse.create({
    data: { name: `QA bodega ${tag}`, type: 'OWN', ownerCompanyId: owner.id },
  });
  const customer = await prisma.customer.create({
    data: { name: `QA cliente ${tag}` },
  });
  const worksites = await Promise.all(
    ['Alameda', 'Unicentro'].map((name) =>
      prisma.worksite.create({ data: { name: `QA ${name} ${tag}` } }),
    ),
  );
  const sites = await Promise.all(
    worksites.map((worksite) =>
      prisma.customerWorksite.create({
        data: { customerId: customer.id, worksiteId: worksite.id },
      }),
    ),
  );
  const family = await prisma.assetFamily.create({
    data: {
      code: `QA-${tag}`,
      name: `QA familia ${tag}`,
      controlType: serial ? 'SERIAL' : 'BULK',
    },
  });
  const skus = await Promise.all(
    ['Rana', 'Vibrocompactador'].map((name) =>
      prisma.sku.create({
        data: {
          name: `QA ${name} ${tag}`,
          assetFamilyId: family.id,
          price: 350,
        },
      }),
    ),
  );
  const assets = serial
    ? await Promise.all(
        skus.map((sku, index) =>
          prisma.asset.create({
            data: {
              publicCode: `QA-${tag}-${index}`,
              skuId: sku.id,
              internalNumber: index + 1,
              warehouseOwnerId: warehouse.id,
              warehouseCurrentId: index ? warehouse.id : null,
            },
          }),
        ),
      )
    : [];
  const originalAt = historicalAt ?? new Date('2026-09-08T13:37:42.123Z');
  const document = await prisma.document.create({
    data: {
      type: 'REMISSION',
      status: 'CONFIRMED',
      consecutive: `QA-${tag}`,
      createdBy: actor.id,
      warehouseId: warehouse.id,
      customerWorksiteId: sites[0].id,
      docDate: originalAt,
      createdAt: originalAt,
      notes: 'Nota que debe conservarse',
    },
  });
  const item = await prisma.documentItem.create({
    data: {
      documentId: document.id,
      ...(serial ? { assetId: assets[0].id } : { skuId: skus[0].id }),
      quantity: serial ? 1 : 28,
      condition: warehouse.id,
      conditionNote: 'Estado original',
      createdAt: originalAt,
      ...(serial
        ? {
            commercialSnapshot: {
              status: 'REVIEW',
              reason: 'OLD-EQUIPMENT-SNAPSHOT-MUST-NOT-SURVIVE',
              price: '999999',
            },
          }
        : {}),
    },
  });
  const ledger = await prisma.stockLedger.create({
    data: {
      ...(serial ? { assetId: assets[0].id } : { skuId: skus[0].id }),
      warehouseId: warehouse.id,
      ownerWarehouseId: warehouse.id,
      customerWorksiteId: sites[0].id,
      movementType: 'OUT',
      quantity: serial ? -1 : -28,
      refDocumentId: document.id,
      refDocumentType: 'REMISSION',
      effectiveAt: originalAt,
      createdAt: originalAt,
      createdBy: actor.id,
    },
  });
  const files = await Promise.all(
    ['GENERATED_DOCUMENT_PDF', 'PHOTO_EVIDENCE', 'SIGNATURE_RECEIVED'].map(
      (fileType, index) =>
        prisma.fileObject.create({
          data: {
            documentId: document.id,
            entityId: document.id,
            entityType: 'DOCUMENT',
            fileType,
            storageKey: `https://qa.invalid/${tag}/original-${index}`,
            objectKey: `qa/${tag}/original-${index}`,
            createdBy: actor.id,
            createdAt: originalAt,
            mimeType: index ? 'image/png' : 'application/pdf',
            category: index ? 'ORIGINAL' : 'GENERATED_DOCUMENT_PDF_V3',
            sizeBytes: 123,
          },
        }),
    ),
  );
  const extraDocuments: string[] = [];
  const extraUsers: string[] = [];
  return {
    tag,
    actor,
    owner,
    warehouse,
    customer,
    worksites,
    sites,
    family,
    skus,
    assets,
    originalAt,
    document,
    item,
    ledger,
    files,
    extraDocuments,
    extraUsers,
    request: () => ({
      requestId: randomUUID(),
      reason: 'La remisión física identifica la obra correcta.',
      customerWorksiteId: sites[1].id,
      replacements: [],
    }),
    async state() {
      return JSON.parse(
        JSON.stringify(
          await prisma.document.findUniqueOrThrow({
            where: { id: document.id },
            include: {
              items: { orderBy: { id: 'asc' } },
              ledger: { orderBy: { id: 'asc' } },
              files: { orderBy: { id: 'asc' } },
            },
          }),
        ),
      );
    },
    async cleanup() {
      const docs = [document.id, ...extraDocuments];
      await prisma.documentCorrection.deleteMany({
        where: { documentId: { in: docs } },
      });
      await prisma.fileObject.deleteMany({
        where: { documentId: { in: docs } },
      });
      await prisma.stockLedger.deleteMany({
        where: { refDocumentId: { in: docs } },
      });
      await prisma.documentItem.deleteMany({
        where: { documentId: { in: extraDocuments } },
      });
      await prisma.documentItem.deleteMany({
        where: { documentId: document.id },
      });
      await prisma.document.deleteMany({ where: { id: { in: docs } } });
      await prisma.asset.deleteMany({
        where: { id: { in: assets.map((asset) => asset.id) } },
      });
      await prisma.sku.deleteMany({
        where: { id: { in: skus.map((sku) => sku.id) } },
      });
      await prisma.assetFamily.delete({ where: { id: family.id } });
      await prisma.customerWorksite.deleteMany({
        where: { id: { in: sites.map((site) => site.id) } },
      });
      await prisma.worksite.deleteMany({
        where: { id: { in: worksites.map((site) => site.id) } },
      });
      await prisma.customer.delete({ where: { id: customer.id } });
      await prisma.warehouse.delete({ where: { id: warehouse.id } });
      await prisma.owner.delete({ where: { id: owner.id } });
      await prisma.user.deleteMany({
        where: { id: { in: [actor.id, ...extraUsers] } },
      });
    },
  };
}
export type CorrectionFlowFixture = Awaited<
  ReturnType<typeof createCorrectionFlowFixture>
>;
