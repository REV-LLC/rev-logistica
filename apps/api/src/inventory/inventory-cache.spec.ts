import {
  deleteInventoryCacheKeys,
  inventoryCorrectionCacheSuffix,
} from './inventory-cache';

describe('inventory cache after historical corrections', () => {
  it('keeps legacy keys before the first correction', async () => {
    const prisma = {
      inventoryCorrectionEpoch: {
        findUnique: jest.fn().mockResolvedValue(null),
      },
    };
    const cache = { del: jest.fn().mockResolvedValue(true) };
    await deleteInventoryCacheKeys(prisma as never, cache, [
      'inventory:on-site:site',
    ]);
    expect(cache.del.mock.calls).toEqual([['inventory:on-site:site']]);
  });

  it('invalidates every active and legacy variant after epoch > 0', async () => {
    const prisma = {
      inventoryCorrectionEpoch: {
        findUnique: jest.fn().mockResolvedValue({ version: 3 }),
      },
    };
    const cache = { del: jest.fn().mockResolvedValue(true) };
    const keys = [
      'inventory:warehouse:warehouse',
      'inventory:warehouse:warehouse:default',
      'inventory:warehouse:warehouse:include-zero',
      'inventory:on-site:site',
    ];
    await deleteInventoryCacheKeys(prisma as never, cache, [...keys, keys[0]]);
    expect(cache.del.mock.calls.flat()).toEqual(
      keys.flatMap((key) => [key, `${key}:correction:3`]),
    );
    expect(prisma.inventoryCorrectionEpoch.findUnique).toHaveBeenCalledTimes(1);
  });

  it('reads the committed epoch again on the next request', async () => {
    const prisma = {
      inventoryCorrectionEpoch: {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce({ version: 1 })
          .mockResolvedValueOnce({ version: 2 }),
      },
    };
    expect(await inventoryCorrectionCacheSuffix(prisma as never)).toBe(
      ':correction:1',
    );
    expect(await inventoryCorrectionCacheSuffix(prisma as never)).toBe(
      ':correction:2',
    );
  });

  it('supports existing isolated unit doubles without epoch persistence', async () => {
    expect(await inventoryCorrectionCacheSuffix({} as never)).toBe('');
  });

  it('does not silently serve unversioned data if epoch persistence fails', async () => {
    const prisma = {
      inventoryCorrectionEpoch: {
        findUnique: jest
          .fn()
          .mockRejectedValue(new Error('database unavailable')),
      },
    };
    await expect(
      inventoryCorrectionCacheSuffix(prisma as never),
    ).rejects.toThrow('database unavailable');
  });
});
