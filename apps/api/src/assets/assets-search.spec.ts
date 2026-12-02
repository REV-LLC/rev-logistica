import { AssetsService } from './assets.service';

describe('sidebar equipment search', () => {
  const findMany = jest.fn(async (_query: any) => []);
  const service = new AssetsService({ asset: { findMany } } as any, {} as any);
  beforeEach(() => findMany.mockClear());
  it('searches public code, serial, description, brand, model and family while excluding deleted equipment', async () => {
    await service.listAssets({ search: '  Honda  ', take: 12 });
    const query = findMany.mock.calls[0][0];
    expect(query.take).toBe(12);
    expect(query.where.deletedAt).toBeNull();
    for (const field of [
      'publicCode',
      'serialOrEngine',
      'description',
      'brand',
      'model',
    ])
      expect(query.where.OR).toContainEqual({
        [field]: { contains: 'Honda', mode: 'insensitive' },
      });
    expect(query.where.OR).toContainEqual({
      sku: { name: { contains: 'Honda', mode: 'insensitive' } },
    });
    expect(query.where.OR).toContainEqual({
      sku: {
        assetFamily: { name: { contains: 'Honda', mode: 'insensitive' } },
      },
    });
  });
  it('supports internal numbers without overflowing the PostgreSQL integer column', async () => {
    await service.listAssets({ search: '0042' });
    expect(findMany.mock.calls[0][0].where.OR).toContainEqual({
      internalNumber: 42,
    });
    await service.listAssets({ search: '999999999999' });
    expect(
      findMany.mock.calls[1][0].where.OR.some(
        (item: any) => 'internalNumber' in item,
      ),
    ).toBe(false);
  });
  it('retains exact serial search and rejects ambiguous filters', async () => {
    await service.listAssets({ serial: 'SN123' });
    expect(findMany.mock.calls[0][0].where).toEqual({
      deletedAt: null,
      serialOrEngine: 'SN123',
    });
    await expect(
      service.listAssets({ serial: 'SN123', search: 'Honda' }),
    ).rejects.toThrow('Use serial or search');
  });
});
