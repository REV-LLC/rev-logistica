import { colombianHolidays } from './colombian-holidays';
import { inventoryBusinessDay } from '../inventory/business-date-ledger-order';
import { WorkSchedule } from '../settings/work-schedule';
export type PendingItem = {
  id: string;
  kind: string;
  severity: 'WARNING' | 'OVERDUE' | 'REVIEW';
  title: string;
  dueOn?: string;
  href: string;
  sourceId: string;
  details?: unknown;
};
export const day = inventoryBusinessDay;
/** Midnite UTC is the legacy storage sentinel for DATE-only task values. */
export function storedTaskDay(value: Date) {
  const iso = value.toISOString();
  return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : day(value);
}

export const shiftDay = (value: string, n: number) =>
  new Date(Date.parse(`${value}T12:00:00Z`) + n * 86400000)
    .toISOString()
    .slice(0, 10);
/** Only completed scheduled days; today's missing check-in is never two days late. */
export function completedWorkdays(
  now: Date,
  schedule: WorkSchedule,
  holidays: string[] = [],
) {
  const today = day(now),
    result: string[] = [];
  const national = new Map<number, ReadonlySet<string>>();
  for (let n = 1; n <= 21 && result.length < 2; n++) {
    const date = shiftDay(today, -n),
      dow = new Date(`${date}T12:00:00Z`).getUTCDay() || 7;
    const year = Number(date.slice(0, 4));
    if (!national.has(year)) national.set(year, colombianHolidays(year));
    if (
      !national.get(year)!.has(date) &&
      !holidays.includes(date) &&
      schedule.days.some((d) => d.dayOfWeek === dow && d.periods.length)
    )
      result.push(date);
  }
  return result;
}
export function duePending(
  id: string,
  kind: string,
  title: string,
  due: Date | string,
  href: string,
  today: string,
): PendingItem | null {
  const date = typeof due === 'string' ? due : day(due);
  if (date > shiftDay(today, 15)) return null;
  return {
    id: `${kind}:${id}`,
    kind,
    title,
    dueOn: date,
    severity: date < today ? 'OVERDUE' : 'WARNING',
    href,
    sourceId: id,
  };
}
