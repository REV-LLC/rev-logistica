import { colombianHolidays } from './colombian-holidays';
import { completedWorkdays, duePending, storedTaskDay } from './pending-policy';
import { DEFAULT_WORK_SCHEDULE } from '../settings/work-schedule';
import { queueExpiredGuideMovement } from './guide-movement-outbox';
import { PendingService } from './pending.service';
const d = (day: string) => new Date(`${day}T12:00:00Z`);
it('uses completed scheduled days in Bogotá, skipping holidays and weekly rest', () => {
  expect(
    completedWorkdays(new Date('2026-12-08T04:59:59Z'), DEFAULT_WORK_SCHEDULE),
  ).toEqual(['2026-12-05', '2026-12-04']);
  expect(
    completedWorkdays(d('2026-12-08'), DEFAULT_WORK_SCHEDULE, ['2026-12-07']),
  ).toEqual(['2026-12-05', '2026-12-04']);
});
it('includes expiry on the fifteenth civil day and treats expiry today as current', () => {
  expect(
    duePending('a', 'GUIDE', 'guía', d('2026-12-31'), '/', '2026-12-16')
      ?.severity,
  ).toBe('WARNING');
  expect(
    duePending('a', 'GUIDE', 'guía', d('2027-01-01'), '/', '2026-12-16'),
  ).toBeNull();
  expect(
    duePending('a', 'GUIDE', 'guía', d('2026-12-16'), '/', '2026-12-16')
      ?.severity,
  ).toBe('WARNING');
  expect(
    duePending('a', 'GUIDE', 'guía', d('2026-12-15'), '/', '2026-12-16')
      ?.severity,
  ).toBe('OVERDUE');
});
function eventDb(
  status = 'CONFIRMED',
  type = 'RETURN',
  expiresAt = d('2026-12-15'),
) {
  return {
    document: {
      findUnique: jest.fn().mockResolvedValue({
        status,
        type,
        id: 'doc',
        consecutive: 'DV-QA',
        docDate: d('2026-12-16'),
        items: [],
      }),
    },
    stockLedger: {
      findMany: jest.fn().mockResolvedValue([{ assetId: 'asset' }]),
    },
    asset: {
      findMany: jest.fn().mockResolvedValue([
        {
          registrationNumber: 'QA',
          sku: { name: 'PANEL QA' },
          publicCode: 'ASSET',
          mobilityGuides: [{ expiresAt }],
        },
      ]),
    },
    appSetting: {
      findUnique: jest.fn().mockResolvedValue({ value: 'hector' }),
    },
    user: {
      findUnique: jest
        .fn()
        .mockResolvedValue({
          email: 'autor@qa.invalid',
          employee: { name: 'Autor', lastName: 'QA' },
        }),
      findMany: jest.fn().mockResolvedValue([
        { id: 'office', employee: { phone: '3001111111' } },
        { id: 'admin', employee: { phone: '+573001111111' } },
        { id: 'hector', employee: { phone: '3002222222' } },
      ]),
    },
    notificationTopic: { upsert: jest.fn() },
  };
}
it.each(['RETURN', 'REMISSION'])(
  'queues one persisted %s event with one recipient per WhatsApp number and an authenticated actor',
  async (type) => {
    const tx = eventDb('CONFIRMED', type);
    await queueExpiredGuideMovement(tx as never, 'doc', 'actor');
    const payload = tx.notificationTopic.upsert.mock.calls[0][0];
    expect(payload.update).toEqual({});
    expect(payload.create.messageTemplate).toContain('Autor QA');
    expect(payload.create.recipients.create).toEqual([
      { userId: 'office' },
      { userId: 'hector' },
    ]);
  },
);
it('does not queue drafts nor a guide that is still valid on the movement day', async () => {
  for (const tx of [
    eventDb('DRAFT'),
    eventDb('CONFIRMED', 'RETURN', d('2026-12-16')),
  ]) {
    await queueExpiredGuideMovement(tx as never, 'doc', 'actor');
    expect(tx.notificationTopic.upsert).not.toHaveBeenCalled();
  }
});
function dispatchFixture(
  initial = 'PENDING',
  initialError: string | null = null,
) {
  const delivery = {
    id: 'd',
    status: initial,
    error: initialError,
    updatedAt: new Date(Date.now() - 3600000),
  };
  const db = {
    notificationTopic: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 't',
          entityId: 'doc',
          recipients: [
            {
              user: {
                id: 'office',
                employee: { phone: '3001111111', name: 'QA' },
              },
            },
          ],
        },
      ]),
      update: jest.fn(),
    },
    notificationDelivery: {
      upsert: jest.fn(async () => ({ ...delivery })),
      updateMany: jest.fn(async ({ where, data }) => {
        const allowed = where.status ? [where.status] : ['PENDING', 'FAILED'];
        if (!allowed.includes(delivery.status)) return { count: 0 };
        Object.assign(delivery, data);
        return { count: 1 };
      }),
      update: jest.fn(async ({ data }) => Object.assign(delivery, data)),
      count: jest.fn().mockResolvedValue(0),
    },
  };
  const transport = {
    sendWhatsapp: jest
      .fn()
      .mockResolvedValue({ sent: true, providerMessageId: 'wamid-qa' }),
  };
  return {
    service: new PendingService(db as never, {} as never, transport as never),
    db,
    transport,
    delivery,
  };
}
it('claims one delivery across concurrent workers and does not resend an accepted message', async () => {
  const f = dispatchFixture();
  await Promise.all([
    f.service.dispatchGuideAlerts(),
    f.service.dispatchGuideAlerts(),
  ]);
  await f.service.dispatchGuideAlerts();
  expect(f.transport.sendWhatsapp).toHaveBeenCalledTimes(1);
  expect(f.delivery.status).toBe('ACCEPTED');
});
it('retries a known failure but leaves an interrupted/uncertain send for review', async () => {
  const retry = dispatchFixture('FAILED', 'missing-config');
  await retry.service.dispatchGuideAlerts();
  expect(retry.delivery.status).toBe('ACCEPTED');
  const uncertain = dispatchFixture('SENDING');
  await uncertain.service.dispatchGuideAlerts();
  await uncertain.service.dispatchGuideAlerts();
  expect(uncertain.delivery.error).toMatch(/^UNCERTAIN:/);
  expect(uncertain.transport.sendWhatsapp).not.toHaveBeenCalled();
});

it('moves Emiliani holidays to Monday and includes the Easter holidays', () => {
  const holidays = colombianHolidays(2026);
  for (const date of [
    '2026-01-12',
    '2026-03-23',
    '2026-04-02',
    '2026-04-03',
    '2026-05-18',
    '2026-06-08',
    '2026-06-15',
  ])
    expect(holidays.has(date)).toBe(true);
  expect(holidays.has('2026-01-06')).toBe(false);
  expect(completedWorkdays(d('2027-01-03'), DEFAULT_WORK_SCHEDULE)).toEqual([
    '2027-01-02',
    '2026-12-31',
  ]);
});

it('uses both attendance channels and prior documented work, and skips unassigned operators and justified rest', async () => {
  const dates = [d('2026-12-14'), d('2026-12-15')];
  const rows = (value: unknown[]) => ({
    findMany: jest.fn().mockResolvedValue(value),
  });
  const person = (id: string) => ({
    id,
    name: id,
    lastName: 'QA',
    userId: id,
    role: 'HEAVY_MACHINERY_OPERATOR',
    createdAt: d('2026-01-01'),
  });
  const db = {
    fileObject: rows([]),
    asset: rows([]),
    providerMobilityGuide: rows([]),
    vehicle: rows([]),
    document: rows([]),
    task: rows([]),
    appSetting: rows([]),
    notificationDelivery: rows([]),
    employee: rows([
      person('assigned'),
      person('unassigned'),
      person('vacation'),
      person('absent'),
      person('reported'),
    ]),
    worksiteAttendance: rows(
      dates.flatMap((enteredAt) =>
        ['assigned', 'unassigned', 'reported'].map((employeeId) => ({
          employeeId,
          enteredAt,
        })),
      ),
    ),
    employeeActivityNote: rows([
      ...dates.flatMap((date) =>
        ['assigned', 'reported'].map((employeeId) => ({
          employeeId,
          date,
          type: 'WORKSITE',
          assetId: 'asset',
        })),
      ),
      {
        employeeId: 'vacation',
        date: dates[0],
        endDate: dates[1],
        type: 'VACATION',
      },
    ]),
    whatsappReport: rows([
      { employeeId: 'reported', assetId: 'asset', occurredAt: dates[0] },
    ]),
    assetHourReading: rows([]),
    miRevMedicalLeave: rows([]),
  };
  const result = await new PendingService(
    db as never,
    { listReminders: async () => [
      { topicId: 'vehicle-maintenance', entityType: 'MAINTENANCE_ITEM', entity: { type: 'VEHICLE' }, title: 'Mantenimiento camión QA', message: 'Faltan 5 h', status: 'DUE', unit: 'HOURS' },
      { topicId: 'vehicle-soat-notification', entityType: 'VEHICLE', entity: { type: 'VEHICLE' }, title: 'SOAT duplicado', message: 'Vence pronto', status: 'DUE', unit: 'DAYS', dueAt: d('2026-12-20') },
      { topicId: 'future-maintenance', entityType: 'MAINTENANCE_ITEM', title: 'Fuera de 15 días', message: 'Regla previa anticipaba más', status: 'DUE', unit: 'DAYS', dueAt: d('2027-01-02') },
    ] } as never,
    {} as never,
  ).list(d('2026-12-16'));
  expect(result.items.filter(item => item.kind === 'NOTIFICATION')).toEqual([
    expect.objectContaining({ sourceId: 'vehicle-maintenance', href: '/inventory/maintenance' }),
  ]);
  expect(
    result.items
      .filter((i) => i.kind === 'ATTENDANCE_MISSING_TWO_DAYS')
      .map((i) => i.sourceId),
  ).toEqual(['absent']);
  expect(
    result.items
      .filter((i) => i.kind === 'HOUR_METER_MISSING_TWO_DAYS')
      .map((i) => i.sourceId),
  ).toEqual(['assigned']);
});

it('preserves stored civil dates at UTC midnight for vehicles and date-only tasks', () => {
  const civil = new Date('2026-12-16T00:00:00Z');
  expect(storedTaskDay(civil)).toBe('2026-12-16');
  expect(
    duePending(
      'v',
      'SOAT',
      'SOAT',
      civil.toISOString().slice(0, 10),
      '/transport/vehicles',
      '2026-12-16',
    ),
  ).toMatchObject({ dueOn: '2026-12-16', severity: 'WARNING' });
  expect(storedTaskDay(new Date('2026-12-16T02:30:00Z'))).toBe('2026-12-15');
});
