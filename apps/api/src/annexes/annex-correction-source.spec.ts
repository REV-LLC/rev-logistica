import { Prisma } from '@prisma/client';
import { AnnexSourceService } from './annex-source.service';
import { calculateAnnex } from './annex-engine';
import { defaultAnnexPolicy, type AnnexInput } from './annex-input';
import { omitCorrectedHistory } from './annex-correction-scope';

const site = '00000000-0000-4000-8000-000000000001';
const docId = '00000000-0000-4000-8000-000000000002';
const newSku = '00000000-0000-4000-8000-000000000003';
const oldSku = '00000000-0000-4000-8000-000000000004';
const modeId = '00000000-0000-4000-8000-000000000005';
const ledgerId = 'delivery';
const pendingReason =
  'Corrección histórica: el equipo correcto no tiene modalidad comercial vigente; requiere revisión';
function fixture() {
  const old: AnnexInput = {
    period: { from: '2026-10-01', to: '2026-10-15', through: '2026-10-15' },
    policy: { ...defaultAnnexPolicy(), holidayCalendarConfirmed: true },
    rentals: [
      {
        id: ledgerId,
        skuId: oldSku,
        assetId: 'old-asset',
        label: 'Rana anterior',
        quantity: '1',
        deliveredOn: '2026-09-08',
        source: { reference: ledgerId, documentId: docId, origin: 'INVENTORY' },
        returns: [],
        waivedDays: [],
        pricing: { basePrice: '99999' },
        commercial: {
          status: 'RESOLVED',
          parts: [],
          basePrice: '99999',
          mode: {
            id: modeId,
            name: 'Modalidad anterior',
            unit: 'DAY',
            minimum: { value: '10', basis: 'PER_RENTAL' },
            pricing: { source: 'FIXED', amount: '99999' },
            conditions: [],
            parts: [],
          },
        },
      },
    ],
    machineDays: [],
  };
  const sku = {
    id: newSku,
    name: 'VIBROCOMPACTADOR',
    chargeType: 'DAY',
    price: new Prisma.Decimal(350),
    assetFamilyId: null,
  };
  const snapshot = { status: 'REVIEW', reason: pendingReason, parts: [] };
  const document = {
    id: docId,
    status: 'CONFIRMED',
    type: 'REMISSION',
    customerWorksiteId: site,
    docDate: new Date('2026-09-08T13:37:00Z'),
    items: [
      {
        id: 'document-item',
        assetId: 'new-asset',
        skuId: newSku,
        componentParentAssetId: null,
        condition: 'owner',
        commercialSnapshot: snapshot,
        asset: { id: 'new-asset', skuId: newSku, sku },
        sku,
        accessory: null,
      },
    ],
  };
  const row = {
    id: ledgerId,
    refDocumentId: docId,
    refDocumentType: 'REMISSION',
    customerWorksiteId: site,
    warehouseId: null,
    assetId: 'new-asset',
    skuId: newSku,
    ownerWarehouseId: 'owner',
    effectiveAt: document.docDate,
    createdAt: document.docDate,
    movementType: 'ON_SITE',
    quantity: new Prisma.Decimal(1),
    reversedByDocumentId: null,
    sku,
    asset: { sku },
    document: {
      id: docId,
      status: 'CONFIRMED',
      type: 'REMISSION',
      docDate: document.docDate,
      consecutive: 'RM-TEST',
      items: document.items,
      notes: null,
    },
  };
  const tx = {
    customerWorksite: {
      findUnique: jest.fn(async () => ({ id: site, customerId: 'customer' })),
    },
    stockLedger: {
      aggregate: jest.fn(async () => ({ _max: { effectiveAt: null } })),
      findMany: jest.fn(async () => [row]),
    },
    document: {
      findMany: jest.fn(async () => [document]),
      findUnique: jest.fn(async () => document),
    },
    accessoryMovement: { findMany: jest.fn(async () => []) },
    legacyEquipmentOrigin: { findMany: jest.fn(async () => []) },
    implementIdentityBridge: { findMany: jest.fn(async () => []) },
    annexDraft: {
      findMany: jest.fn(async () => [
        {
          revisions: [
            {
              input: old,
              result: calculateAnnex(old),
              reason: 'Anexo antiguo',
            },
          ],
        },
      ]),
      findFirst: jest.fn(async () => null),
    },
    appSetting: { findUnique: jest.fn(async () => null) },
  };
  const prisma = { $transaction: jest.fn(async (fn) => fn(tx)) };
  return { old, tx, prisma, service: new AnnexSourceService(prisma as never) };
}

describe('source after historical physical-identity correction', () => {
  it('normal unsaved live cuts use the corrected document snapshot, not the old asset commercial mode', async () => {
    const f = fixture();
    const result = await f.service.prepare(
      site,
      '2026-11-01',
      '2026-11-15',
      '2026-11-15',
      true,
    );
    expect(result.input.rentals).toHaveLength(1);
    expect(result.input.rentals[0]).toMatchObject({
      assetId: 'new-asset',
      skuId: newSku,
      commercial: { status: 'REVIEW', reason: pendingReason },
    });
    expect(result.input.rentals[0].commercial?.mode).toBeUndefined();
    expect(result.result.lines).toEqual([]);
    expect(
      result.sourceIssues.some((issue) => issue.code === 'COMMERCIAL_REVIEW'),
    ).toBe(true);
    expect(result.revision).toBe(0);
    expect(f.prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('prepares within the existing transaction without invoking another transaction', async () => {
    const f = fixture();
    const result = await f.service.prepareInTransaction(
      f.tx as never,
      site,
      '2026-11-01',
      '2026-11-15',
      '2026-11-15',
      false,
      {
        documentId: docId,
        ledgerIds: [ledgerId],
        documentItemIds: ['document-item'],
        correctionId: 'correction-1',
      },
    );
    expect(result.input.rentals[0].commercial?.reason).toBe(pendingReason);
    expect(result.input.rentals[0].priorBillableDays).toBe('39');
    expect(f.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('invoice-tagged normal live queries remain frozen until the correction adds a new revision', async () => {
    const f = fixture();
    f.tx.annexDraft.findFirst.mockResolvedValue({
      id: 'saved',
      revision: 4,
      revisions: [
        {
          input: f.old,
          result: calculateAnnex(f.old),
          invoiceNumber: 'FE-4048',
          sourceIssues: [],
        },
      ],
    } as never);
    const result = await f.service.prepare(
      site,
      '2026-11-01',
      '2026-11-15',
      '2026-11-15',
      true,
    );
    expect(result.input.rentals[0].assetId).toBe('old-asset');
    expect(result.invoiceNumber).toBe('FE-4048');
    expect(f.tx.stockLedger.findMany).not.toHaveBeenCalled();
  });

  it('omits paid-day credits and commercial snapshots of the old identity, keeping unrelated history', () => {
    const f = fixture();
    f.old.rentals.push({
      ...f.old.rentals[0],
      id: 'another',
      source: { reference: 'another', origin: 'INVENTORY' },
      assetId: 'other',
    });
    const result = calculateAnnex(f.old);
    const filtered = omitCorrectedHistory(f.old, result, {
      documentId: docId,
      ledgerIds: [ledgerId],
    });
    expect(filtered.input.rentals.map((rental) => rental.id)).toEqual([
      'another',
    ]);
    expect(
      filtered.result.lines.every((line) => line.key.startsWith('another:')),
    ).toBe(true);
    expect(f.old.rentals).toHaveLength(2);
  });
});
