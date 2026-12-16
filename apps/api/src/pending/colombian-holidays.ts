/** Gregorian Easter and the national calendar set out by Law 51 of 1983, art. 1. */
export function colombianHolidays(year: number): ReadonlySet<string> {
  const a = year % 19,
    b = Math.floor(year / 100),
    c = year % 100,
    d = Math.floor(b / 4),
    e = b % 4,
    f = Math.floor((b + 8) / 25),
    g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30,
    i = Math.floor(c / 4),
    k = c % 4,
    l = (32 + 2 * e + 2 * i - h - k) % 7,
    m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  const easter = new Date(
    Date.UTC(year, Math.floor(n / 31) - 1, (n % 31) + 1, 12),
  );
  const iso = (date: Date) => date.toISOString().slice(0, 10);
  const plus = (date: Date, n: number) =>
    new Date(date.getTime() + n * 86400000);
  const monday = (date: Date) => iso(plus(date, (8 - date.getUTCDay()) % 7));
  const date = (value: string) => new Date(`${year}-${value}T12:00:00Z`);
  return new Set([
    ...['01-01', '05-01', '07-20', '08-07', '12-08', '12-25'].map((value) =>
      iso(date(value)),
    ),
    ...['01-06', '03-19', '06-29', '08-15', '10-12', '11-01', '11-11'].map(
      (value) => monday(date(value)),
    ),
    iso(plus(easter, -3)),
    iso(plus(easter, -2)),
    ...[39, 60, 68].map((n) => monday(plus(easter, n))),
  ]);
}
