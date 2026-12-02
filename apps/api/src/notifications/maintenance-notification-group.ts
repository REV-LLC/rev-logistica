import type { NotificationMessage } from './notification-transport.service';

// Keep a single message per equipment/recipient, even for long maintenance plans.
export function maintenanceGroupMessage(
  reminders: any[],
  recipientName: string,
  link: string,
): NotificationMessage {
  const title = reminders[0].title.slice(0, 240);
  const budget = 900 - title.length;
  const full = reminders.map((r) => `• ${r.message}`).join('\n');
  if (full.length <= budget) return { title, body: full, recipientName, link };
  const lines: string[] = [];
  for (const reminder of reminders) {
    const due =
      reminder.unit === 'HOURS'
        ? `${reminder.dueHours} h (actual ${reminder.currentHours} h)`
        : reminder.dueAt instanceof Date
          ? reminder.dueAt.toLocaleDateString('es-CO', {
              timeZone: 'America/Bogota',
            })
          : 'fecha por revisar';
    const line = `• ${String(reminder.name).slice(0, 64)}: ${due}`;
    if ([...lines, line].join('\n').length > budget - 100) break;
    lines.push(line);
  }
  const rest = reminders.length - lines.length;
  const footer =
    rest > 0
      ? `Y ${rest} cambios pendientes más. Consulta la lista completa en Ver detalles.`
      : 'Consulta las instrucciones completas en Ver detalles.';
  return { title, body: [...lines, footer].join('\n'), recipientName, link };
}
