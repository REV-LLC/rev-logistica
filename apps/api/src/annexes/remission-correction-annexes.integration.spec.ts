import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AnnexSourceService } from './annex-source.service';
import { calculateAnnex } from './annex-engine';
import type { AnnexInput } from './annex-input';
import { CorrectionAnnexesService } from './correction-annexes.service';
import { DocumentPdfSnapshotService, GENERATED_DOCUMENT_PDF, GENERATED_DOCUMENT_PDF_CATEGORY } from '../documents/document-pdf-snapshot.service';
import { RemissionCorrectionPlanner } from '../documents/remission-correction-planner.service';
import { RemissionCorrectionsService } from '../documents/remission-corrections.service';
import { CorrectionSimulation, type CorrectionPlan } from '../documents/remission-correction.contract';
import { InventoryService } from '../inventory/inventory.service';

const url = process.env.CORRECTION_TEST_DATABASE_URL;
if (url) {
  const parsed = new URL(url);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) || !/^\/corrections_[a-z0-9_]+$/.test(parsed.pathname)) {
    throw new Error('Historical correction tests require an isolated local corrections_* database');
  }
}
const suite = url ? describe : describe.skip;
const originalDate = new Date('2026-09-08T13:37:00.000Z');
const periods = [
  { from: '2026-10-16', to: '2026-10-31', through: '2026-10-31' },
  { from: '2026-11-01', to: '2026-11-15', through: '2026-11-15' },
];
type Saved = Awaited<ReturnType<PrismaClient['annexDraft']['findMany']>>[number] & { revisions: Array<{ input: Prisma.JsonValue; result: Prisma.JsonValue; revision: number; invoiceNumber: string | null; reason: string }> };

suite('historical corrections: real PostgreSQL planner, saved annexes and live history', () => {
  const prisma = new PrismaClient({ datasourceUrl: url });
  const source = new AnnexSourceService(prisma as never);
  const correctionAnnexes = new CorrectionAnnexesService(source);
  const pdf = new DocumentPdfSnapshotService(prisma as never, {} as never);
  const inventory = new InventoryService(prisma as never, { get: async () => undefined, set: async () => undefined, del: async () => undefined } as never);
  const planner = new RemissionCorrectionPlanner(pdf, correctionAnnexes);
  const corrections = new RemissionCorrectionsService(prisma as never, planner, pdf, inventory);
  let userId: string, ownerId: string, warehouseId: string, familyId: string, customerId: string;
  let sourceSite: string, destinationSite: string, skuId: string, unrelatedSkuId: string;
  let docId: string, itemId: string, ledgerId: string, originalPdfId: string;
  let familyIds: string[], siteIds: string[], projectIds: string[], documentIds: string[], skuIds: string[], assetIds: string[];

  const staged = (document: any, correction: { id: string }, actorId: string, original = false) => ({
    documentId: document.id, entityType: 'DOCUMENT', entityId: document.id,
    fileType: GENERATED_DOCUMENT_PDF, category: GENERATED_DOCUMENT_PDF_CATEGORY,
    displayName: 'QA.pdf', originalName: 'QA.pdf',
    objectKey: `document/${document.id}/corrections/${correction.id}${original ? '-original' : ''}.pdf`,
    storageKey: `https://storage.invalid/qa/${correction.id}${original ? '-original' : ''}.pdf`,
    storageProvider: 'R2', mimeType: 'application/pdf', sizeBytes: 100, createdBy: actorId,
  });

  beforeEach(async () => {
    familyIds = []; siteIds = []; projectIds = []; documentIds = []; skuIds = []; assetIds = [];
    jest.spyOn(pdf, 'stageCorrection').mockImplementation(async (document, correction, actor) => staged(document, correction, actor));
    jest.spyOn(pdf, 'stageCorrectionOriginal').mockImplementation(async (document, correctionId, actor) => staged(document, { id: correctionId }, actor, true));
    userId = (await prisma.user.create({ data: { email: `correction-annex-${randomUUID()}@example.invalid`, passwordHash: 'unused', role: 'OFFICE' } })).id;
    ownerId = (await prisma.owner.create({ data: { name: 'QA propietario ficticio' } })).id;
    warehouseId = (await prisma.warehouse.create({ data: { name: 'QA bodega aislada', ownerCompanyId: ownerId, type: 'OWN' } })).id;
    familyId = (await prisma.assetFamily.create({ data: { code: `QA-${randomUUID()}`, name: 'QA referencias ficticias', controlType: 'BULK' } })).id; familyIds.push(familyId);
    skuId = await createSku('QA PANEL', 350);
    unrelatedSkuId = await createSku('QA REFERENCIA AJENA', 175);
    customerId = (await prisma.customer.create({ data: { name: 'QA cliente ficticio' } })).id;
    sourceSite = await createSite('QA OBRA ORIGEN'); destinationSite = await createSite('QA OBRA DESTINO');
    const correctionDocument = await remission(sourceSite, skuId, '28', originalDate);
    docId = correctionDocument.id; itemId = correctionDocument.items[0].id; ledgerId = correctionDocument.ledger[0].id;
    await remission(sourceSite, unrelatedSkuId, '2', new Date('2026-09-01T14:00:00Z'));
    await remission(destinationSite, unrelatedSkuId, '3', new Date('2026-09-01T14:00:00Z'));
    originalPdfId = (await prisma.fileObject.create({ data: { documentId: docId, entityType: 'DOCUMENT', entityId: docId,
      fileType: GENERATED_DOCUMENT_PDF, category: GENERATED_DOCUMENT_PDF_CATEGORY, storageKey: `https://storage.invalid/${randomUUID()}.pdf`,
      objectKey: `qa/${randomUUID()}.pdf`, createdBy: userId, mimeType: 'application/pdf', sizeBytes: 100 } })).id;
    await prisma.fileObject.createMany({ data: ['SIGNATURE_RECEIVED', 'PHOTO_EVIDENCE'].map(fileType => ({
      documentId: docId, entityType: 'DOCUMENT', entityId: docId, fileType, storageKey: `https://storage.invalid/${randomUUID()}.jpg`, createdBy: userId, mimeType: 'image/jpeg' })) });
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    if (siteIds?.length) {
      await prisma.annexDraftRevision.deleteMany({ where: { draft: { customerWorksiteId: { in: siteIds } } } });
      await prisma.annexDraft.deleteMany({ where: { customerWorksiteId: { in: siteIds } } });
      await prisma.annexConsultationCode.deleteMany({ where: { customerWorksiteId: { in: siteIds } } });
    }
    if (documentIds?.length) {
      await prisma.documentCorrection.deleteMany({ where: { documentId: { in: documentIds } } });
      await prisma.fileObject.deleteMany({ where: { documentId: { in: documentIds } } });
      await prisma.stockLedger.deleteMany({ where: { refDocumentId: { in: documentIds } } });
      await prisma.documentItem.deleteMany({ where: { documentId: { in: documentIds } } });
      await prisma.document.deleteMany({ where: { id: { in: documentIds } } });
    }
    if (assetIds?.length) await prisma.asset.deleteMany({ where: { id: { in: assetIds } } });
    if (skuIds?.length) await prisma.sku.deleteMany({ where: { id: { in: skuIds } } });
    if (familyIds?.length) await prisma.assetFamily.deleteMany({ where: { id: { in: familyIds } } });
    if (siteIds?.length) await prisma.customerWorksite.deleteMany({ where: { id: { in: siteIds } } });
    if (projectIds?.length) await prisma.worksite.deleteMany({ where: { id: { in: projectIds } } });
    if (customerId) await prisma.customer.delete({ where: { id: customerId } });
    if (warehouseId) await prisma.warehouse.delete({ where: { id: warehouseId } });
    if (ownerId) await prisma.owner.delete({ where: { id: ownerId } });
    if (userId) await prisma.user.delete({ where: { id: userId } });
  });
  afterAll(() => prisma.$disconnect());

  async function createSku(name: string, price: number) {
    const row = await prisma.sku.create({ data: { name, assetFamilyId: familyId, price, chargeType: 'DAY' } });
    skuIds.push(row.id); return row.id;
  }
  async function createSite(name: string) {
    const worksite = await prisma.worksite.create({ data: { name } }); projectIds.push(worksite.id);
    const site = await prisma.customerWorksite.create({ data: { customerId, worksiteId: worksite.id } }); siteIds.push(site.id); return site.id;
  }
  async function remission(siteId: string, referenceId: string, quantity: string, date: Date) {
    const row = await prisma.document.create({ data: { type: 'REMISSION', status: 'CONFIRMED', customerWorksiteId: siteId, docDate: date,
      notes: 'Entrega: ON_SITE', createdBy: userId, consecutive: `QA-${randomUUID()}`,
      items: { create: { skuId: referenceId, quantity, condition: warehouseId } },
      ledger: { create: { skuId: referenceId, quantity, movementType: 'ON_SITE', ownerWarehouseId: warehouseId,
        customerWorksiteId: siteId, effectiveAt: date, refDocumentType: 'REMISSION', createdBy: userId } },
    }, include: { items: true, ledger: true } });
    documentIds.push(row.id); return row;
  }
  async function saved(siteId: string, periodIndex: number, invoiceNumber: string | null = null) {
    const p = periods[periodIndex];
    const prepared = await source.prepare(siteId, p.from, p.to, p.through);
    const input = structuredClone(prepared.input);
    const unrelated = input.rentals.find(rental => rental.skuId === unrelatedSkuId)!;
    expect(unrelated).toBeDefined();
    unrelated.pricing = { basePrice: '175.00', effectivePrice: '77.25', adjustmentSource: 'MANUAL', adjustmentReason: 'QA decisión manual ajena' };
    unrelated.waivedDays = [{ date: p.from, reason: 'QA día pactado ajeno' }];
    unrelated.dayAdjustments = [{ from: p.from.slice(0, -2) + String(Number(p.from.slice(-2)) + 1).padStart(2, '0'),
      to: p.from.slice(0, -2) + String(Number(p.from.slice(-2)) + 1).padStart(2, '0'), days: 0, quantity: unrelated.quantity }];
    input.policy.minimumDaysByRental = { ...input.policy.minimumDaysByRental, [unrelated.id]: 20 };
    input.policy.holidayCalendarConfirmed = true;
    input.worksiteRates = [{ skuId: unrelatedSkuId, quantityBasis: 'UNIT', unitPrice: null, thisCutOnly: true }];
    input.transport = { outbound: { quantity: '1', unitPrice: '28000' }, return: { quantity: '2', unitPrice: '6500' } };
    input.additionalCharges = [{ id: randomUUID(), type: 'REPAIR', skuId: unrelatedSkuId, description: 'QA reparación ajena', quantity: '2', unitPrice: '123.45' }];
    input.observations = 'QA conservar observaciones y acuerdos';
    const code = `QA-${randomUUID()}`;
    await prisma.annexConsultationCode.create({ data: { year: 2026, code, baseCode: code, ordinal: 1, customerWorksiteId: siteId,
      periodFrom: new Date(p.from + 'T00:00:00Z'), periodTo: new Date(p.to + 'T00:00:00Z'), through: new Date(p.through + 'T00:00:00Z') } });
    return prisma.annexDraft.create({ data: { annexYear: 2026, annexCode: code, customerWorksiteId: siteId,
      periodFrom: new Date(p.from + 'T00:00:00Z'), periodTo: new Date(p.to + 'T00:00:00Z'),
      revisions: { create: { revision: 1, through: new Date(p.through + 'T00:00:00Z'), input: input as Prisma.InputJsonValue,
        result: calculateAnnex(input) as unknown as Prisma.InputJsonValue, sourceIssues: prepared.sourceIssues as unknown as Prisma.InputJsonValue,
        invoiceNumber, reason: 'QA corte guardado antes de corregir', createdBy: userId } } }, include: { revisions: true } });
  }
  const request = () => ({ requestId: randomUUID(), reason: 'QA corregir la obra equivocada con historial original', customerWorksiteId: destinationSite, replacements: [] });
  async function domainState() {
    return JSON.parse(JSON.stringify({
      documents: await prisma.document.findMany({ where: { id: { in: documentIds } }, orderBy: { id: 'asc' }, include: { items: { orderBy: { id: 'asc' } } } }),
      ledger: await prisma.stockLedger.findMany({ where: { refDocumentId: { in: documentIds } }, orderBy: { id: 'asc' } }),
      drafts: await prisma.annexDraft.findMany({ where: { customerWorksiteId: { in: siteIds } }, orderBy: { id: 'asc' }, include: { revisions: { orderBy: { revision: 'asc' } } } }),
      files: await prisma.fileObject.findMany({ where: { documentId: { in: documentIds } }, orderBy: { id: 'asc' } }),
    }));
  }
  async function simulateAgain(body: ReturnType<typeof request>, correctionId: string): Promise<CorrectionPlan> {
    try {
      await prisma.$transaction(async tx => { throw new CorrectionSimulation(await planner.plan(tx, docId, body, userId, correctionId)); }, { isolationLevel: 'Serializable', timeout: 60000 });
    } catch (error) { if (error instanceof CorrectionSimulation) return error.plan; throw error; }
    throw new Error('Simulation must always roll back');
  }
  async function confirm(preview: any) {
    return corrections.confirm(docId, preview.id, { fingerprint: preview.fingerprint, acknowledgeInvoicedAnnexes: true }, userId) as Promise<any>;
  }
  function assertUnrelated(old: Saved, latest: Saved) {
    const before = old.revisions[0], after = latest.revisions[0];
    const a = before.input as unknown as AnnexInput, b = after.input as unknown as AnnexInput;
    expect(b.rentals.find(rental => rental.skuId === unrelatedSkuId)).toEqual(a.rentals.find(rental => rental.skuId === unrelatedSkuId));
    expect(b.transport).toEqual(a.transport); expect(b.additionalCharges).toEqual(a.additionalCharges); expect(b.observations).toBe(a.observations);
    expect(b.worksiteRates).toEqual(a.worksiteRates); expect(b.policy).toEqual(a.policy);
    const unrelatedId = a.rentals.find(rental => rental.skuId === unrelatedSkuId)!.id;
    const lines = (result: Prisma.JsonValue) => (result as unknown as ReturnType<typeof calculateAnnex>).lines.filter(line => line.key.startsWith(unrelatedId + ':'));
    expect(lines(after.result)).toEqual(lines(before.result));
    expect(latest.revisions.find(revision => revision.revision === 1)).toMatchObject(before);
  }

  it('rolls preview back deterministically, revises saved source/destination cuts and retains invoices, unrelated decisions and original live dates', async () => {
    const originals = [await saved(sourceSite, 0), await saved(sourceSite, 1, 'QA-FE-SOURCE'), await saved(destinationSite, 0), await saved(destinationSite, 1, 'QA-FE-DESTINATION')];
    const frozenBefore = await source.prepare(sourceSite, periods[1].from, periods[1].to, periods[1].through, true);
    expect(frozenBefore.invoiceNumber).toBe('QA-FE-SOURCE'); expect(frozenBefore.input.rentals.some(rental => rental.id === ledgerId)).toBe(true);
    const before = await domainState(); const body = request();
    const preview = await corrections.preview(docId, body, userId);
    expect(preview.status).toBe('PREVIEW'); expect((preview.preview as any).blockers).toEqual([]);
    expect((preview.preview as any).annexes).toHaveLength(4);
    const octoberSource = (preview.preview as any).annexes.find((effect: any) => effect.siteId === sourceSite && effect.period.from === periods[0].from);
    expect(new Prisma.Decimal(octoberSource.beforeTotals.rentalNet).minus(octoberSource.afterTotals.rentalNet).toString()).toBe('156800');
    expect(await domainState()).toEqual(before);
    const second = await simulateAgain(body, preview.id);
    expect(second.fingerprint).toBe(preview.fingerprint); expect(await domainState()).toEqual(before);
    await expect(corrections.confirm(docId, preview.id, { fingerprint: preview.fingerprint, acknowledgeInvoicedAnnexes: false }, userId)).rejects.toBeInstanceOf(BadRequestException);
    expect(await domainState()).toEqual(before);
    const result = await confirm(preview);
    expect(result.status).toBe('APPLIED'); expect(result.annexes).toHaveLength(4);
    const drafts = await prisma.annexDraft.findMany({ where: { customerWorksiteId: { in: siteIds } }, include: { revisions: { orderBy: { revision: 'desc' } } } });
    for (const original of originals) {
      const latest = drafts.find(row => row.id === original.id)!;
      expect(latest.revision).toBe(2); expect(latest.revisions).toHaveLength(2);
      expect(latest.revisions[0].invoiceNumber).toBe(original.revisions[0].invoiceNumber);
      expect(latest.revisions[0].createdBy).toBe(userId); expect(latest.revisions[0].reason).toContain(preview.id);
      assertUnrelated(original, latest);
    }
    const changed = await prisma.document.findUniqueOrThrow({ where: { id: docId } });
    const movement = await prisma.stockLedger.findUniqueOrThrow({ where: { id: ledgerId } });
    expect(changed).toMatchObject({ customerWorksiteId: destinationSite, correctionVersion: 1, docDate: originalDate });
    expect(movement).toMatchObject({ customerWorksiteId: destinationSite, effectiveAt: originalDate, quantity: new Prisma.Decimal(28), ownerWarehouseId: warehouseId });
    const frozenAfter = await source.prepare(sourceSite, periods[1].from, periods[1].to, periods[1].through, true);
    expect(frozenAfter.invoiceNumber).toBe('QA-FE-SOURCE'); expect(frozenAfter.input.rentals.some(rental => rental.id === ledgerId)).toBe(false);
    const destinationFrozen = await source.prepare(destinationSite, periods[1].from, periods[1].to, periods[1].through, true);
    expect(destinationFrozen.invoiceNumber).toBe('QA-FE-DESTINATION'); expect(destinationFrozen.input.rentals.some(rental => rental.id === ledgerId)).toBe(true);
    for (const [from, to] of [['2026-09-01', '2026-09-15'], ['2026-12-01', '2026-12-15']]) {
      const live = await source.prepare(destinationSite, from, to, to, true);
      expect(live.revision).toBe(0);
      expect(live.input.rentals.find(rental => rental.id === ledgerId)).toMatchObject({ deliveredOn: '2026-09-08', billingStartsOn: '2026-09-08', quantity: '28' });
      expect(live.result.lines.filter(line => line.key.startsWith(ledgerId + ':')).map(line => line.date).sort()[0]).toBe(from === '2026-09-01' ? '2026-09-08' : from);
    }
    expect(await prisma.annexDraft.count({ where: { customerWorksiteId: { in: siteIds } } })).toBe(4);
    expect(await prisma.fileObject.findUnique({ where: { id: originalPdfId } })).toMatchObject({ fileType: 'ARCHIVED_DOCUMENT_PDF', historicalEvidence: true });
    expect(await prisma.fileObject.count({ where: { documentId: docId, fileType: { in: ['SIGNATURE_RECEIVED', 'PHOTO_EVIDENCE'] }, historicalEvidence: true } })).toBe(2);
    const audit = await prisma.documentCorrection.findUniqueOrThrow({ where: { id: preview.id } });
    expect(audit).toMatchObject({ createdBy: userId, reason: body.reason, status: 'APPLIED' });
    expect((audit.beforeState as any).document).toMatchObject({ customerWorksiteId: sourceSite, docDate: originalDate.toISOString() });
    expect((audit.afterState as any).document).toMatchObject({ customerWorksiteId: destinationSite, correctionVersion: 1, docDate: originalDate.toISOString() });
    const appliedState = await domainState(); expect(await confirm(preview)).toEqual(result); expect(await domainState()).toEqual(appliedState);
  }, 60000);

  it('creates no saved cut when none existed and the corrected uncut live period starts at the original delivery', async () => {
    const preview = await corrections.preview(docId, request(), userId);
    expect(preview.status).toBe('PREVIEW'); expect((preview.preview as any).annexes).toEqual([]);
    await confirm(preview);
    expect(await prisma.annexDraft.count({ where: { customerWorksiteId: { in: siteIds } } })).toBe(0);
    const live = await source.prepare(destinationSite, '2026-09-01', '2026-09-15', '2026-09-15', true);
    expect(live.input.rentals.find(rental => rental.id === ledgerId)).toMatchObject({ quantity: '28', deliveredOn: '2026-09-08', billingStartsOn: '2026-09-08' });
    expect(live.result.lines.filter(line => line.key.startsWith(ledgerId + ':'))[0].date).toBe('2026-09-08');
    const removed = await source.prepare(sourceSite, '2026-09-01', '2026-09-15', '2026-09-15', true);
    expect(removed.input.rentals.some(rental => rental.id === ledgerId)).toBe(false);
  }, 60000);

  it('rolls the document, ledger and earlier annex writes back when a later saved cut has an unsupported dependency', async () => {
    await saved(sourceSite, 0); const late = await saved(destinationSite, 1, 'QA-FE-BLOCKED');
    const input = structuredClone(late.revisions[0].input) as unknown as AnnexInput;
    input.machineDays = [{ assetId: randomUUID(), label: 'QA reporte histórico por horas', date: periods[1].from, status: 'PENDING', reports: [], pricing: { basePrice: '100' } }];
    await prisma.annexDraftRevision.update({ where: { id: late.revisions[0].id }, data: { input: input as Prisma.InputJsonValue } });
    const before = await domainState();
    const preview = await corrections.preview(docId, request(), userId);
    expect(preview.status).toBe('BLOCKED'); expect((preview.preview as any).blockers.join(' ')).toMatch(/Anexo QA-.*hora\/metro/);
    expect(await domainState()).toEqual(before);
    expect((preview.preview as any).annexes).toEqual([]);
    await expect(confirm(preview)).rejects.toBeInstanceOf(ConflictException);
    expect(await domainState()).toEqual(before);
  }, 60000);

  it('rejects confirmation after a saved annex revision changes without publishing document or PDF changes', async () => {
    const original = await saved(sourceSite, 0);
    const preview = await corrections.preview(docId, request(), userId);
    expect(preview.status).toBe('PREVIEW');
    await prisma.$transaction(async tx => {
      await tx.annexDraft.update({ where: { id: original.id }, data: { revision: { increment: 1 } } });
      const { id: _id, createdAt: _createdAt, ...revision } = original.revisions[0];
      await tx.annexDraftRevision.create({ data: { ...revision, revision: 2, reason: 'QA otro usuario guardó su revisión' } });
    });
    const before = await domainState();
    await expect(confirm(preview)).rejects.toBeInstanceOf(ConflictException);
    expect(await domainState()).toEqual(before);
    expect(await prisma.documentCorrection.findUnique({ where: { id: preview.id } })).toMatchObject({ status: 'BLOCKED' });
    expect(pdf.stageCorrection).not.toHaveBeenCalled();
  }, 60000);

  it('revises only existing origin cuts and leaves an unsaved destination entirely live at the original date', async () => {
    await saved(sourceSite, 0); await saved(sourceSite, 1, 'QA-FE-ORIGIN-ONLY');
    const preview = await corrections.preview(docId, request(), userId);
    expect(preview.status).toBe('PREVIEW');
    expect((preview.preview as any).annexes).toHaveLength(2);
    expect((preview.preview as any).annexes.every((effect: any) => effect.siteId === sourceSite)).toBe(true);
    await confirm(preview);
    expect(await prisma.annexDraft.count({ where: { customerWorksiteId: destinationSite } })).toBe(0);
    for (const period of [{ from: '2026-09-01', to: '2026-09-15', through: '2026-09-15' }, ...periods]) {
      const live = await source.prepare(destinationSite, period.from, period.to, period.through, true);
      expect(live.revision).toBe(0);
      expect(live.input.rentals.find(rental => rental.id === ledgerId)).toMatchObject({ deliveredOn: '2026-09-08', billingStartsOn: '2026-09-08', quantity: '28' });
    }
    expect(await prisma.annexDraft.count({ where: { customerWorksiteId: destinationSite } })).toBe(0);
  }, 60000);

  it('replaces the physical equipment and commercial snapshot in saved/invoiced and future uncut annexes without inheriting the old mode or manual tariff', async () => {
    const serialFamily = await prisma.assetFamily.create({ data: { code: `QA-${randomUUID()}`, name: 'QA equipos seriales ficticios', controlType: 'SERIAL' } });
    familyIds.push(serialFamily.id);
    const oldSku = await prisma.sku.create({ data: { name: 'QA EQUIPO ANTERIOR', assetFamilyId: serialFamily.id, price: 1250 } });
    const correctSku = await prisma.sku.create({ data: { name: 'QA EQUIPO CORRECTO', assetFamilyId: serialFamily.id, price: 4350 } });
    skuIds.push(oldSku.id, correctSku.id);
    const oldAsset = await prisma.asset.create({ data: { skuId: oldSku.id, internalNumber: 1, publicCode: `QA-${randomUUID()}`, warehouseOwnerId: warehouseId } });
    const correctAsset = await prisma.asset.create({ data: { skuId: correctSku.id, internalNumber: 2, publicCode: `QA-${randomUUID()}`, warehouseOwnerId: warehouseId, warehouseCurrentId: warehouseId } });
    assetIds.push(oldAsset.id, correctAsset.id);
    const oldMode = { status: 'RESOLVED', parts: [], basePrice: '99999', mode: { id: randomUUID(), name: 'QA modalidad del equipo anterior', unit: 'DAY',
      minimum: { value: '10', basis: 'PER_RENTAL' }, pricing: { source: 'FIXED', amount: '99999' }, conditions: [], parts: [] } };
    await prisma.documentItem.update({ where: { id: itemId }, data: { assetId: oldAsset.id, skuId: null, quantity: 1, commercialSnapshot: oldMode } });
    await prisma.stockLedger.update({ where: { id: ledgerId }, data: { assetId: oldAsset.id, skuId: null, quantity: 1 } });
    const sameDocumentOtherItem = await prisma.documentItem.create({ data: { documentId: docId, skuId: unrelatedSkuId, quantity: 2, condition: warehouseId } });
    const sameDocumentOtherLedger = await prisma.stockLedger.create({ data: { refDocumentId: docId, refDocumentType: 'REMISSION', skuId: unrelatedSkuId,
      customerWorksiteId: sourceSite, ownerWarehouseId: warehouseId, quantity: 2, movementType: 'ON_SITE', effectiveAt: originalDate, createdBy: userId } });
    const originals = [await saved(sourceSite, 0), await saved(sourceSite, 1, 'QA-FE-REPLACEMENT')];
    for (const draft of originals) {
      const value = structuredClone(draft.revisions[0].input) as unknown as AnnexInput;
      const oldRental = value.rentals.find(rental => rental.assetId === oldAsset.id)!;
      expect(oldRental.commercial?.mode?.name).toBe(oldMode.mode.name);
      oldRental.pricing = { basePrice: '99999.00', effectivePrice: '90.00', adjustmentSource: 'MANUAL', adjustmentReason: 'QA acuerdo exclusivo del anterior' };
      oldRental.waivedDays = [{ date: value.period.from, reason: 'QA día pactado solo para anterior' }];
      value.policy.minimumDaysByRental = { ...value.policy.minimumDaysByRental, [oldRental.id]: 50 };
      await prisma.annexDraftRevision.update({ where: { id: draft.revisions[0].id }, data: { input: value as Prisma.InputJsonValue, result: calculateAnnex(value) as unknown as Prisma.InputJsonValue } });
    }
    const before = await domainState();
    const frozenBefore = await source.prepare(sourceSite, periods[1].from, periods[1].to, periods[1].through, true);
    expect(frozenBefore.input.rentals.find(rental => rental.id === ledgerId)?.assetId).toBe(oldAsset.id);
    const body = { requestId: randomUUID(), reason: 'QA corregir equipo elegido por error con trazabilidad', replacements: [{ itemId, assetId: correctAsset.id }] };
    const preview = await corrections.preview(docId, body, userId);
    expect(preview.status).toBe('PREVIEW'); expect((preview.preview as any).blockers).toEqual([]);
    expect((preview.preview as any).annexes).toHaveLength(2);
    expect((preview.preview as any).warnings.join(' ')).toMatch(/modalidad comercial pendiente/);
    expect(await domainState()).toEqual(before);
    await confirm(preview);
    const changedItem = await prisma.documentItem.findUniqueOrThrow({ where: { id: itemId } });
    expect(changedItem).toMatchObject({ assetId: correctAsset.id, quantity: new Prisma.Decimal(1), condition: warehouseId });
    expect(changedItem.commercialSnapshot).toMatchObject({ status: 'REVIEW', parts: [] });
    const snapshots = await prisma.annexDraft.findMany({ where: { id: { in: originals.map(draft => draft.id) } }, include: { revisions: { orderBy: { revision: 'desc' } } } });
    for (const draft of snapshots) {
      const beforeInput = draft.revisions[1].input as unknown as AnnexInput;
      const afterInput = draft.revisions[0].input as unknown as AnnexInput;
      expect(draft.revisions[0].invoiceNumber).toBe(draft.revisions[1].invoiceNumber);
      const replacement = afterInput.rentals.find(rental => rental.id === ledgerId)!;
      expect(replacement).toMatchObject({ assetId: correctAsset.id, skuId: correctSku.id, deliveredOn: '2026-09-08', billingStartsOn: '2026-09-08', commercial: { status: 'REVIEW' }, waivedDays: [] });
      expect(replacement.commercial?.mode).toBeUndefined();
      expect(replacement.pricing.effectivePrice).toBeUndefined();
      expect(afterInput.policy.minimumDaysByRental?.[ledgerId]).not.toBe(50);
      expect(afterInput.rentals.filter(rental => rental.id !== ledgerId)).toEqual(beforeInput.rentals.filter(rental => rental.id !== ledgerId));
      const unaffected = (value: Prisma.JsonValue) => (value as unknown as ReturnType<typeof calculateAnnex>).lines.filter(line => !line.key.startsWith(ledgerId + ':'));
      expect(unaffected(draft.revisions[0].result)).toEqual(unaffected(draft.revisions[1].result));
      expect(afterInput.transport).toEqual(beforeInput.transport); expect(afterInput.additionalCharges).toEqual(beforeInput.additionalCharges);
      expect(afterInput.rentals.some(rental => rental.source.reference === sameDocumentOtherLedger.id || rental.source.reference === sameDocumentOtherItem.id)).toBe(true);
    }
    for (const [from, to] of [['2026-11-01', '2026-11-15'], ['2026-12-01', '2026-12-15']]) {
      const live = await source.prepare(sourceSite, from, to, to, true);
      const replacement = live.input.rentals.find(rental => rental.id === ledgerId)!;
      expect(replacement).toMatchObject({ assetId: correctAsset.id, skuId: correctSku.id, commercial: { status: 'REVIEW' } });
      expect(replacement.commercial?.mode).toBeUndefined();
      expect(live.result.lines.some(line => line.key.startsWith(ledgerId + ':'))).toBe(false);
      expect(live.sourceIssues.some(issue => issue.code === 'COMMERCIAL_REVIEW')).toBe(true);
    }
    expect(await prisma.asset.findUnique({ where: { id: oldAsset.id } })).toMatchObject({ warehouseCurrentId: warehouseId });
    expect(await prisma.asset.findUnique({ where: { id: correctAsset.id } })).toMatchObject({ warehouseCurrentId: null });
    expect(await prisma.stockLedger.findUnique({ where: { id: ledgerId } })).toMatchObject({ assetId: correctAsset.id, effectiveAt: originalDate, ownerWarehouseId: warehouseId });
    const audit = await prisma.documentCorrection.findUniqueOrThrow({ where: { id: preview.id } });
    expect((audit.beforeState as any).document.items.find((item: any) => item.id === itemId)).toMatchObject({ assetId: oldAsset.id, commercialSnapshot: oldMode });
    expect((audit.afterState as any).document.items.find((item: any) => item.id === itemId)).toMatchObject({ assetId: correctAsset.id, commercialSnapshot: { status: 'REVIEW' } });
  }, 60000);

  it('detects a concurrent saved-input change even when revision and monetary totals are unchanged', async () => {
    const original = await saved(sourceSite, 0);
    const preview = await corrections.preview(docId, request(), userId);
    expect(preview.status).toBe('PREVIEW');
    const value = structuredClone(original.revisions[0].input) as unknown as AnnexInput;
    value.observations = 'QA otro cambio sin diferencia monetaria';
    await prisma.annexDraftRevision.update({ where: { id: original.revisions[0].id }, data: { input: value as Prisma.InputJsonValue } });
    const before = await domainState();
    await expect(confirm(preview)).rejects.toBeInstanceOf(ConflictException);
    expect(await domainState()).toEqual(before); expect(pdf.stageCorrection).not.toHaveBeenCalled();
  }, 60000);

});
