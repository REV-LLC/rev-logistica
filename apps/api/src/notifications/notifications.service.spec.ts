import { NotificationChannel } from '@prisma/client';
import {
  NOTIFICATION_ENTITY,
  NOTIFICATION_EVENT,
} from './notification.constants';
import { NotificationsService } from './notifications.service';

describe('NotificationsService', () => {
  const settings = {
    get: jest.fn((key: string) =>
      Promise.resolve(
        {
          'tasks.due_warning_hours': 24,
          'tasks.overdue_repeat_enabled': true,
          'tasks.overdue_repeat_interval_hours': 24,
        }[key],
      ),
    ),
  };

  it('combines document email and WhatsApp deliveries with their references', async () => {
    const document = {
      id: 'document-1',
      type: 'REMISSION',
      consecutive: 'RM000001',
      customerWorksite: {
        customer: { name: 'Cliente prueba' },
        worksite: { name: 'Obra norte' },
      },
    };
    const prisma = {
      documentEmailDelivery: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'email-1',
            kind: 'FINAL',
            email: 'documentos@cliente.test',
            subject: 'Remisión RM000001 aprobada',
            attachmentNames: ['remision-RM000001.pdf', 'firma.png'],
            status: 'SENT',
            sentAt: new Date('2026-08-04T14:00:00.000Z'),
            createdAt: new Date('2026-08-04T13:59:00.000Z'),
            error: null,
            document,
          },
        ]),
      },
      documentMessageDelivery: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'whatsapp-1',
            kind: 'DRAFT',
            phone: '+573001234567',
            status: 'FAILED',
            sentAt: null,
            createdAt: new Date('2026-08-04T13:00:00.000Z'),
            error: 'provider-error',
            document,
          },
        ]),
      },
      document: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new NotificationsService(
      prisma as any,
      {} as any,
      settings as any,
    );

    await expect(service.listCommunicationDeliveries()).resolves.toEqual([
      expect.objectContaining({
        channel: 'EMAIL',
        recipient: 'documentos@cliente.test',
        attachments: ['remision-RM000001.pdf', 'firma.png'],
        reference: expect.objectContaining({
          label: 'Remisión RM000001',
          customer: 'Cliente prueba',
        }),
      }),
      expect.objectContaining({
        channel: 'WHATSAPP',
        recipient: '+573001234567',
        status: 'FAILED',
        attachments: ['remision-RM000001.pdf'],
      }),
    ]);
  });
  it('automatically creates the mandatory SOAT and technical inspection topics', async () => {
    const upsert = jest
      .fn()
      .mockResolvedValueOnce({ id: 'soat-topic' })
      .mockResolvedValueOnce({ id: 'tech-topic' });
    const prisma = { notificationTopic: { upsert } };
    const service = new NotificationsService(
      prisma as any,
      {} as any,
      settings as any,
    );

    const topics = await service.ensureVehicleTopics('vehicle-1');

    expect(topics).toHaveLength(2);
    expect(upsert).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: {
          entityType_entityId_eventType: {
            entityType: NOTIFICATION_ENTITY.VEHICLE,
            entityId: 'vehicle-1',
            eventType: NOTIFICATION_EVENT.SOAT_EXPIRY,
          },
        },
      }),
    );
    expect(upsert).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: {
          entityType_entityId_eventType: expect.objectContaining({
            eventType: NOTIFICATION_EVENT.TECH_INSPECTION_EXPIRY,
          }),
        },
      }),
    );
  });

  it('returns only the authenticated user topics and calculates an overdue vehicle document', async () => {
    const yesterday = new Date();
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    const topic = {
      id: 'topic-1',
      entityType: 'VEHICLE',
      entityId: 'vehicle-1',
      eventType: 'SOAT_EXPIRY',
      recipients: [
        {
          userId: 'user-1',
          emailEnabled: true,
          smsEnabled: false,
          user: {
            email: 'ana@example.com',
            employee: { name: 'Ana', lastName: 'Ruiz', phone: null },
          },
        },
      ],
    };
    const topicFindMany = jest.fn().mockResolvedValue([topic]);
    const prisma = {
      notificationTopic: { findMany: topicFindMany },
      vehicle: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'vehicle-1',
            plate: 'ABC123',
            active: true,
            soatVigencia: yesterday,
          },
        ]),
      },
      maintenanceItem: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new NotificationsService(
      prisma as any,
      {} as any,
      settings as any,
    );

    const reminders = await service.listReminders('user-1');

    expect(topicFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          recipients: { some: { userId: 'user-1', user: { active: true } } },
        }),
      }),
    );
    expect(reminders[0]).toMatchObject({
      topicId: 'topic-1',
      title: 'SOAT de ABC123',
      status: 'OVERDUE',
      unit: 'DAYS',
      entity: { id: 'vehicle-1', type: 'VEHICLE', label: 'ABC123' },
    });
  });

  it('returns unassigned topics in the global inbox', async () => {
    const tomorrow = new Date();
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    const topicFindMany = jest.fn().mockResolvedValue([
      {
        id: 'topic-global',
        entityType: 'VEHICLE',
        entityId: 'vehicle-global',
        eventType: 'SOAT_EXPIRY',
        recipients: [],
      },
    ]);
    const prisma = {
      notificationTopic: { findMany: topicFindMany },
      vehicle: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'vehicle-global',
            plate: 'GLOBAL1',
            active: true,
            soatVigencia: tomorrow,
          },
        ]),
      },
      maintenanceItem: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new NotificationsService(
      prisma as any,
      {} as any,
      settings as any,
    );

    const reminders = await service.listReminders();

    expect(topicFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { active: true },
      }),
    );
    expect(reminders[0]).toMatchObject({
      topicId: 'topic-global',
      unit: 'DAYS',
      entity: { id: 'vehicle-global', type: 'VEHICLE', label: 'GLOBAL1' },
      recipients: [],
    });
  });

  it('uses the same personal inbox for vehicle maintenance by hours', async () => {
    const topic = {
      id: 'topic-maintenance',
      entityType: 'MAINTENANCE_ITEM',
      entityId: 'item-1',
      eventType: 'MAINTENANCE_DUE',
      recipients: [
        {
          userId: 'user-1',
          emailEnabled: true,
          smsEnabled: true,
          user: {
            email: 'ana@example.com',
            employee: { name: 'Ana', lastName: 'Ruiz', phone: '+573001234567' },
          },
        },
      ],
    };
    const item = {
      id: 'item-1',
      planId: 'plan-1',
      name: 'CAMBIO DE ACEITE',
      instructions: 'CAMBIAR FILTRO',
      intervalHours: 100,
      warningHours: 10,
      baselineHours: 0,
      completions: [{ completedAtHours: 150 }],
      plan: {
        name: 'MOTOR',
        asset: null,
        vehicle: {
          id: 'vehicle-1',
          plate: 'ABC123',
          hourReadings: [{ hours: 255 }],
        },
      },
    };
    const prisma = {
      notificationTopic: { findMany: jest.fn().mockResolvedValue([topic]) },
      vehicle: { findMany: jest.fn().mockResolvedValue([]) },
      maintenanceItem: { findMany: jest.fn().mockResolvedValue([item]) },
    };
    const service = new NotificationsService(
      prisma as any,
      {} as any,
      settings as any,
    );

    const reminders = await service.listReminders('user-1');

    expect(reminders[0]).toMatchObject({
      topicId: 'topic-maintenance',
      status: 'OVERDUE',
      unit: 'HOURS',
      currentHours: 255,
      dueHours: 250,
      remainingHours: -5,
      entity: { id: 'vehicle-1', type: 'VEHICLE', label: 'ABC123' },
    });
  });

  it.each(['DAY', 'HOUR'])(
    'sends %s equipment maintenance using the readable name rather than the internal code',
    async (chargeType) => {
      const topic = {
        id: 'topic-readable',
        entityType: 'MAINTENANCE_ITEM',
        entityId: 'item-readable',
        eventType: 'MAINTENANCE_DUE',
        recipients: [
          {
            userId: 'user-1',
            whatsappEnabled: true,
            user: {
              email: 'qa@example.test',
              employee: {
                name: 'QA',
                lastName: 'Office',
                phone: '+573001234567',
              },
            },
          },
        ],
      };
      const asset = {
        id: 'asset-readable',
        publicCode:
          'CUT-20260729-BODEGA_PRINCIPAL_D-CORTADORA_DE_CONCR-001-58145BC8',
        description: null,
        internalNumber: 3,
        hourMeter: 250,
        sku: { name: 'MINICARGADOR', chargeType },
        warehouseOwner: { name: 'Motavita' },
      };
      const item = {
        id: 'item-readable',
        planId: 'plan-readable',
        name: 'Cambio de aceite',
        instructions: null,
        intervalHours: 250,
        warningHours: 10,
        baselineHours: 0,
        intervalDays: 30,
        warningDays: 7,
        baselineDate: new Date(Date.now() - 31 * 86400000),
        createdAt: new Date(Date.now() - 31 * 86400000),
        completions: [],
        plan: { name: 'MOTOR', asset, vehicle: null },
      };
      const prisma = {
        notificationTopic: { findMany: jest.fn().mockResolvedValue([topic]) },
        vehicle: { findMany: jest.fn().mockResolvedValue([]) },
        maintenanceItem: { findMany: jest.fn().mockResolvedValue([item]) },
        notificationDelivery: {
          findUnique: jest.fn().mockResolvedValue(null),
          upsert: jest.fn().mockResolvedValue({ id: 'delivery-readable' }),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          update: jest.fn().mockResolvedValue({}),
        },
      };
      const transport = {
        sendWhatsapp: jest
          .fn()
          .mockResolvedValue({ sent: true, providerMessageId: 'wamid.qa' }),
      };
      const service = new NotificationsService(
        prisma as any,
        transport as any,
        settings as any,
      );
      await expect(service.dispatchNotifications()).resolves.toMatchObject({
        sent: 1,
        failed: 0,
      });
      const message = transport.sendWhatsapp.mock.calls[0][1];
      expect(message.title).toBe('Mantenimiento de MINICARGADOR #3 · Motavita');
      expect(message.body).toContain('Cambio de aceite');
      expect(JSON.stringify(message)).not.toContain(asset.publicCode);
      expect(
        prisma.maintenanceItem.findMany.mock.calls[0][0].include.plan.include
          .asset.include,
      ).toMatchObject({
        sku: { select: { name: true, chargeType: true } },
        warehouseOwner: { select: { name: true } },
      });
      expect(
        prisma.notificationDelivery.upsert.mock.calls[0][0].create,
      ).toMatchObject({ topicId: topic.id, userId: 'user-1' });
    },
  );

  it('dispatches alerts only through WhatsApp', async () => {
    const service = new NotificationsService(
      {} as any,
      {} as any,
      settings as any,
    );
    jest.spyOn(service, 'listReminders').mockResolvedValue([
      {
        topicId: 'topic-1',
        status: 'DUE',
        recipients: [
          {
            userId: 'user-1',
            email: 'ana@example.com',
            phone: '+573001234567',
            emailEnabled: true,
            smsEnabled: true,
            whatsappEnabled: true,
          },
        ],
      },
    ] as any);
    const dispatchOne = jest
      .spyOn(service as any, 'dispatchOne')
      .mockResolvedValue('sent');

    await expect(service.dispatchNotifications()).resolves.toEqual({
      reminders: 1,
      sent: 1,
      skipped: 0,
      failed: 0,
    });
    expect(dispatchOne).toHaveBeenCalledTimes(1);
    expect(dispatchOne).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      expect.anything(),
      NotificationChannel.WHATSAPP,
    );
    expect(dispatchOne).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      NotificationChannel.EMAIL,
    );
    expect(dispatchOne).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      NotificationChannel.SMS,
    );
  });

  it('marks an assigned task due using the warning hours stored in settings', async () => {
    const dueDate = new Date(Date.now() + 12 * 60 * 60 * 1000);
    const topic = {
      id: 'topic-task',
      entityType: 'TASK',
      entityId: 'task-1',
      eventType: 'TASK_DUE',
      recipients: [
        {
          userId: 'user-1',
          emailEnabled: false,
          smsEnabled: false,
          whatsappEnabled: true,
          user: {
            email: 'hector@example.com',
            employee: {
              name: 'Héctor',
              lastName: 'Ruiz',
              phone: '+573001234567',
            },
          },
        },
      ],
    };
    const prisma = {
      notificationTopic: { findMany: jest.fn().mockResolvedValue([topic]) },
      vehicle: { findMany: jest.fn().mockResolvedValue([]) },
      maintenanceItem: { findMany: jest.fn().mockResolvedValue([]) },
      task: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { id: 'task-1', title: 'Revisar equipo', dueDate, status: 'OPEN' },
          ]),
      },
    };
    const service = new NotificationsService(
      prisma as any,
      {} as any,
      settings as any,
    );

    await expect(service.listReminders('user-1')).resolves.toEqual([
      expect.objectContaining({
        topicId: 'topic-task',
        status: 'DUE',
        unit: 'HOURS',
        entity: { id: 'task-1', type: 'TASK', label: 'Revisar equipo' },
      }),
    ]);
  });

  it('builds a new WhatsApp occurrence for every configured task interval', async () => {
    const createdAt = new Date(Date.now() - 130 * 60 * 1000);
    const topic = {
      id: 'topic-recurring-task',
      entityType: 'TASK',
      entityId: 'task-recurring',
      eventType: 'TASK_DUE',
      recipients: [],
    };
    const prisma = {
      notificationTopic: { findMany: jest.fn().mockResolvedValue([topic]) },
      vehicle: { findMany: jest.fn().mockResolvedValue([]) },
      maintenanceItem: { findMany: jest.fn().mockResolvedValue([]) },
      task: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'task-recurring',
            title: 'Llamar al proveedor',
            dueDate: null,
            status: 'OPEN',
            createdAt,
            reminderIntervalValue: 1,
            reminderIntervalUnit: 'HOURS',
          },
        ]),
      },
    };
    const service = new NotificationsService(
      prisma as any,
      {} as any,
      settings as any,
    );

    await expect(service.listReminders()).resolves.toEqual([
      expect.objectContaining({
        topicId: 'topic-recurring-task',
        status: 'DUE',
        occurrenceKey: `repeat:${createdAt.toISOString()}:2`,
        message: expect.stringContaining('cada 1 hora'),
      }),
    ]);
  });

  it('calculates daily asset maintenance from calendar dates', async () => {
    const baselineDate = new Date();
    baselineDate.setUTCHours(0, 0, 0, 0);
    baselineDate.setUTCDate(baselineDate.getUTCDate() - 25);
    const topic = {
      id: 'topic-calendar',
      entityType: 'MAINTENANCE_ITEM',
      entityId: 'item-day',
      eventType: 'MAINTENANCE_DUE',
      recipients: [
        {
          userId: 'user-1',
          emailEnabled: true,
          smsEnabled: false,
          user: {
            email: 'ana@example.com',
            employee: { name: 'Ana', lastName: 'Ruiz', phone: null },
          },
        },
      ],
    };
    const item = {
      id: 'item-day',
      planId: 'plan-day',
      name: 'INSPECCIÓN GENERAL',
      instructions: null,
      intervalHours: null,
      warningHours: null,
      baselineHours: null,
      intervalDays: 30,
      warningDays: 7,
      baselineDate,
      createdAt: baselineDate,
      completions: [],
      plan: {
        name: 'CALENDARIO',
        vehicle: null,
        asset: {
          id: 'asset-1',
          publicCode: 'EQ-001',
          hourMeter: 0,
          serialOrEngine: 'SERIE-1',
          description: 'Equipo diario',
          sku: { chargeType: 'DAY' },
        },
      },
    };
    const prisma = {
      notificationTopic: { findMany: jest.fn().mockResolvedValue([topic]) },
      vehicle: { findMany: jest.fn().mockResolvedValue([]) },
      maintenanceItem: { findMany: jest.fn().mockResolvedValue([item]) },
    };
    const service = new NotificationsService(
      prisma as any,
      {} as any,
      settings as any,
    );

    const reminders = await service.listReminders('user-1');

    expect(reminders[0]).toMatchObject({
      topicId: 'topic-calendar',
      status: 'DUE',
      unit: 'DAYS',
      intervalDays: 30,
      remainingDays: 5,
      entity: { id: 'asset-1', type: 'ASSET', label: 'Equipo diario' },
    });
  });

  it('dispatches alerts only through WhatsApp', async () => {
    const service = new NotificationsService({} as any, {} as any);
    jest.spyOn(service, 'listReminders').mockResolvedValue([{
      topicId: 'topic-1',
      status: 'DUE',
      recipients: [{
        userId: 'user-1',
        email: 'ana@example.com',
        phone: '+573001234567',
        emailEnabled: true,
        smsEnabled: true,
        whatsappEnabled: true,
      }],
    }] as any);
    const dispatchOne = jest.spyOn(service as any, 'dispatchOne').mockResolvedValue('sent');

    await expect(service.dispatchNotifications()).resolves.toEqual({
      reminders: 1,
      sent: 1,
      skipped: 0,
      failed: 0,
    });
    expect(dispatchOne).toHaveBeenCalledTimes(1);
    expect(dispatchOne).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      expect.anything(),
      NotificationChannel.WHATSAPP,
    );
    expect(dispatchOne).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      NotificationChannel.EMAIL,
    );
    expect(dispatchOne).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      NotificationChannel.SMS,
    );
  });
});
