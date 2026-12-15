import { serializedBalanceConsistency } from './serialized-balance-consistency';
import type { SerializedLedgerMovement } from './serialized-ledger-location';
const row = (
  id: string,
  overrides: Partial<SerializedLedgerMovement> = {},
): SerializedLedgerMovement => ({
  id,
  assetId: 'asset',
  ownerWarehouseId: 'owner',
  warehouseId: null,
  customerWorksiteId: null,
  movementType: 'ADJUST',
  quantity: 1,
  refDocumentId: null,
  refDocumentType: null,
  isOpeningBalance: false,
  effectiveAt: new Date('2026-09-01T12:00:00Z'),
  createdAt: new Date('2026-09-01T12:00:00Z'),
  ...overrides,
});
const opening = row('opening', {
  warehouseId: 'owner',
  isOpeningBalance: true,
});
const delivery = row('delivery', {
  warehouseId: 'owner',
  customerWorksiteId: 'origin',
  movementType: 'OUT',
  quantity: -1,
  refDocumentType: 'REMISSION',
});
const transit = row('transit', {
  worksiteTransferId: 'transfer',
  customerWorksiteId: 'origin',
  movementType: 'TRANSIT',
  quantity: 1,
  refDocumentType: 'RETURN',
});
describe('serialized custody while moving between worksites', () => {
  it('recognizes reserved transit with zero stock in either worksite or warehouse', () => {
    expect(
      serializedBalanceConsistency(
        [opening, delivery, transit],
        'owner',
        transit,
      ),
    ).toEqual({
      warehouseQuantity: 0,
      worksiteQuantity: 0,
      isConsistent: true,
      issue: null,
    });
  });
  it.each([
    ['missing delivery', [opening, transit], transit],
    ['duplicate departure', [opening, delivery, transit, transit], transit],
    [
      'missing transfer identity',
      [opening, delivery, transit],
      { ...transit, worksiteTransferId: null },
    ],
    [
      'wrong owner',
      [opening, delivery, transit],
      { ...transit, ownerWarehouseId: 'other' },
    ],
    [
      'unexpected warehouse',
      [opening, delivery, transit],
      { ...transit, warehouseId: 'owner' },
    ],
    [
      'wrong quantity',
      [opening, delivery, transit],
      { ...transit, quantity: 2 },
    ],
  ] as const)('rejects an ambiguous transit: %s', (_label, rows, latest) => {
    expect(
      serializedBalanceConsistency(rows, 'owner', latest).isConsistent,
    ).toBe(false);
  });
  it('resolves the destination after receipt without recreating warehouse availability', () => {
    const received = row('arrival', {
      worksiteTransferId: 'transfer',
      customerWorksiteId: 'destination',
      movementType: 'OUT',
      quantity: -1,
      refDocumentType: 'REMISSION',
    });
    expect(
      serializedBalanceConsistency(
        [opening, delivery, transit, received],
        'owner',
        received,
      ),
    ).toEqual({
      warehouseQuantity: 0,
      worksiteQuantity: 1,
      isConsistent: true,
      issue: null,
    });
  });
});
