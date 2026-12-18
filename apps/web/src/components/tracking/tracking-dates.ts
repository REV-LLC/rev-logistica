const DAY_MS = 24 * 60 * 60 * 1000;
const COLOMBIA_OFFSET_MS = 5 * 60 * 60 * 1000;
const dateLabel = new Intl.DateTimeFormat('es-CO', {
  timeZone: 'America/Bogota', day: '2-digit', month: 'long', year: 'numeric',
});

export function colombiaDate(timestamp: number): string {
  return new Date(timestamp - COLOMBIA_OFFSET_MS).toISOString().slice(0, 10);
}

export function historyDateOptions(today: string) {
  const start = Date.parse(`${today}T00:00:00-05:00`);
  return Array.from({ length: 31 }, (_, offset) => {
    const time = start - offset * DAY_MS;
    return { value: colombiaDate(time), label: offset === 0 ? 'Hoy' : dateLabel.format(time) };
  });
}

export function historyDateBounds(date: string, now: number) {
  const start = Date.parse(`${date}T00:00:00-05:00`);
  return { start, end: Math.min(start + DAY_MS - 1, now) };
}
