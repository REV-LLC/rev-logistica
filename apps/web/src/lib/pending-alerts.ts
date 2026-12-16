export type PendingSeverity = 'WARNING' | 'OVERDUE' | 'REVIEW';
export type PendingAlert = {
  id: string;
  kind: string;
  severity: PendingSeverity;
  title: string;
  dueOn?: string;
  href: string;
  sourceId: string;
  details?: unknown;
};
export type PendingOverview = { asOf: string; timeZone: string; warningDays: number; items: PendingAlert[]; sources: string[] };

const expiryKinds = new Set(['FILE_EXPIRY', 'MOBILITY_GUIDE', 'PROVIDER_GUIDE', 'SOAT', 'TECH_INSPECTION', 'NOTIFICATION']);
export const isPendingExpiry = (item: PendingAlert) => expiryKinds.has(item.kind);

export const pendingSeverity = {
  WARNING: { label: 'Por vencer', color: 'yellow' },
  OVERDUE: { label: 'Vencido', color: 'red' },
  REVIEW: { label: 'Por revisar', color: 'blue' },
} as const;

export function pendingDetails(item: PendingAlert) {
  if (!item.details || typeof item.details !== 'object') return undefined;
  const { message, dates, assets } = item.details as Record<string, unknown>;
  return [
    typeof message === 'string' ? message : null,
    Array.isArray(dates) ? dates.filter(value => typeof value === 'string').join(', ') : null,
    Array.isArray(assets) ? assets.filter(value => typeof value === 'string').join(', ') : null,
  ].filter(Boolean).join(' · ') || undefined;
}

export function pendingExpiryLabel(item: PendingAlert, asOf: string) {
  if (!item.dueOn) return pendingSeverity[item.severity].label;
  const day = (date: string) => Date.parse(`${date}T00:00:00Z`);
  const time = Date.parse(asOf);
  if (!Number.isFinite(time)) return pendingSeverity[item.severity].label;
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(time));
  const field = (type: string) => parts.find(part => part.type === type)?.value;
  const today = /^\d{4}-\d{2}-\d{2}$/.test(asOf) ? asOf : `${field('year')}-${field('month')}-${field('day')}`;
  const days = (day(item.dueOn) - day(today)) / 86400000;
  if (!Number.isInteger(days)) return pendingSeverity[item.severity].label;
  if (days === 0) return 'Hoy';
  if (days === 1) return 'Mañana';
  if (days < 0) return `Vencido hace ${-days} ${days === -1 ? 'día' : 'días'}`;
  return `En ${days} días`;
}
