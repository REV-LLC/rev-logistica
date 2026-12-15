import type { AnnexInput } from './annex-input';
import type { calculateAnnex } from './annex-engine';

export type AnnexCorrectionScope = {
  documentId: string;
  ledgerIds: string[];
  documentItemIds?: string[];
  wholeDocument?: boolean;
  preserveCommercialHistory?: boolean;
};
export type AnnexCorrectionSourceContext = AnnexCorrectionScope & {
  correctionId: string;
};

export const correctionRevisionMarker = (id: string) => `[CORRECTION:${id}]`;

export function isCorrectionReference(
  value: string | undefined,
  scope: AnnexCorrectionScope,
) {
  if (!value) return false;
  const ids = [...scope.ledgerIds, ...(scope.documentItemIds ?? [])];
  return (
    ((scope.wholeDocument || !ids.length) && value === scope.documentId) ||
    ids.some(
      (id) =>
        value === id ||
        value.startsWith(`${id}:`) ||
        value.startsWith(`${id}@`),
    )
  );
}

export function isCorrectionRental(
  rental: AnnexInput['rentals'][number],
  scope: AnnexCorrectionScope,
) {
  const wholeDocument =
    scope.wholeDocument ||
    (!scope.ledgerIds.length && !scope.documentItemIds?.length);
  return (
    (wholeDocument && rental.source.documentId === scope.documentId) ||
    isCorrectionReference(rental.source.reference, scope) ||
    isCorrectionReference(rental.id, scope) ||
    isCorrectionReference(rental.commercialInterval?.rentalId, scope)
  );
}

export function sameAnnexRentalIdentity(
  left: { skuId?: string; assetId?: string; accessoryId?: string },
  right: { skuId?: string; assetId?: string; accessoryId?: string },
) {
  return (
    left.skuId === right.skuId &&
    (left.assetId ?? null) === (right.assetId ?? null) &&
    (left.accessoryId ?? null) === (right.accessoryId ?? null)
  );
}

export function correctionLine(key: string, rentalIds: readonly string[]) {
  return rentalIds.some((id) => key === id || key.startsWith(`${id}:`));
}

/** Prior snapshots of the erroneous delivery cannot supply its old mode or paid-day credits. */
export function omitCorrectedHistory(
  input: AnnexInput,
  result: ReturnType<typeof calculateAnnex>,
  scope: AnnexCorrectionScope,
) {
  const affected = input.rentals.filter((rental) =>
    isCorrectionRental(rental, scope),
  );
  const affectedIds = [
    ...affected.map((rental) => rental.id),
    ...scope.ledgerIds,
    ...(scope.documentItemIds ?? []),
  ];
  const policy = structuredClone(input.policy);
  for (const id of affectedIds)
    if (policy.minimumDaysByRental) delete policy.minimumDaysByRental[id];
  return {
    input: {
      ...structuredClone(input),
      policy,
      rentals: input.rentals
        .filter((rental) => !isCorrectionRental(rental, scope))
        .map((rental) => structuredClone(rental)),
      machineDays: input.machineDays
        .filter(
          (day) =>
            !isCorrectionReference(day.rentalId, scope) &&
            !(
              day.rentalContext && isCorrectionRental(day.rentalContext, scope)
            ),
        )
        .map((day) => structuredClone(day)),
    },
    result: {
      ...structuredClone(result),
      lines: result.lines.filter(
        (line) => !correctionLine(line.key, affectedIds),
      ),
    },
  };
}
