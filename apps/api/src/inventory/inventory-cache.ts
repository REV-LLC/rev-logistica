import type { Cache } from 'cache-manager';
import type { PrismaService } from '../prisma/prisma.service';

type EpochReader = Pick<PrismaService, 'inventoryCorrectionEpoch'>;

/** Committed with historical ledger changes, so every API replica bypasses old stock. */
export async function inventoryCorrectionCacheSuffix(prisma: EpochReader) {
  const epoch = await prisma.inventoryCorrectionEpoch?.findUnique({
    where: { id: 'global' },
    select: { version: true },
  });
  return epoch?.version ? `:correction:${epoch.version}` : '';
}

/** Ordinary mutations must invalidate the current namespace as well as legacy keys. */
export async function deleteInventoryCacheKeys(
  prisma: EpochReader,
  cache: Pick<Cache, 'del'>,
  keys: readonly string[],
) {
  if (!keys.length) return;
  const suffix = await inventoryCorrectionCacheSuffix(prisma);
  const current = [
    ...new Set(
      keys.flatMap((key) => (suffix ? [key, `${key}${suffix}`] : [key])),
    ),
  ];
  await Promise.all(current.map((key) => cache.del(key)));
}
