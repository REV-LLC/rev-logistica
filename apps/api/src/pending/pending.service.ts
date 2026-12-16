import { Injectable } from '@nestjs/common';
import { NotificationChannel } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationTransportService } from '../notifications/notification-transport.service';
import {
  DEFAULT_WORK_SCHEDULE,
  WORK_SCHEDULE_KEY,
  validateWorkSchedule,
} from '../settings/work-schedule';
import { normalizeStoredColombianPhone } from '../messaging/colombian-phone';
import { GUIDE_MOVEMENT_EVENT, HECTOR_SETTING } from './guide-movement-outbox';
import {
  completedWorkdays,
  day,
  duePending,
  shiftDay,
  storedTaskDay,
  PendingItem,
} from './pending-policy';
export const HOLIDAYS_SETTING = 'pending.holiday_calendar';
@Injectable()
export class PendingService {
  constructor(
    private readonly db: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly transport: NotificationTransportService,
  ) {}
  async list(now = new Date()) {
    const today = day(now),
      items: PendingItem[] = [];
    const through = new Date(`${shiftDay(today, 16)}T05:00:00Z`);
    const [
      files,
      assets,
      providerGuides,
      vehicles,
      requests,
      tasks,
      reminders,
      settings,
    ] = await Promise.all([
      this.db.fileObject.findMany({
        where: {
          expiresAt: { lt: through },
          mobilityGuide: null,
          providerMobilityGuide: null,
        },
        select: {
          id: true,
          displayName: true,
          fileType: true,
          expiresAt: true,
          entityType: true,
          entityId: true,
        },
      }),
      this.db.asset.findMany({
        where: {
          active: true,
          deletedAt: null,
          registrationNumber: { not: null },
        },
        include: {
          sku: true,
          mobilityGuides: {
            orderBy: [
              { issuedAt: 'desc' },
              { createdAt: 'desc' },
              { id: 'asc' },
            ],
            take: 1,
          },
        },
      }),
      this.db.providerMobilityGuide.findMany({
        orderBy: [{ issuedAt: 'desc' }, { createdAt: 'desc' }],
        distinct: ['providerId', 'machineReference'],
        select: { id: true, name: true, expiresAt: true },
      }),
      this.db.vehicle.findMany({ where: { active: true } }),
      this.db.document.findMany({
        where: { status: 'DRAFT' },
        select: { id: true, consecutive: true, type: true, docDate: true },
      }),
      this.db.task.findMany({
        where: { status: { notIn: ['DONE', 'DELETED'] } },
        select: { id: true, title: true, dueDate: true },
      }),
      this.notifications.listReminders(),
      this.db.appSetting.findMany({
        where: {
          key: { in: [WORK_SCHEDULE_KEY, HOLIDAYS_SETTING, HECTOR_SETTING] },
        },
      }),
    ]);
    const add = (item: PendingItem | null) => {
      if (item) items.push(item);
    };
    for (const f of files)
      if (f.expiresAt)
        add(
          duePending(
            f.id,
            'FILE_EXPIRY',
            f.displayName ?? f.fileType,
            f.expiresAt,
            f.entityId && f.entityType === 'DOCUMENT'
              ? `/inventory/ledger/document/${f.entityId}`
              : f.entityId && f.entityType === 'EMPLOYEE'
                ? `/employees/${f.entityId}`
                : f.entityId && f.entityType === 'ASSET'
                  ? `/inventory/serialized-assets/${f.entityId}`
                  : f.entityType === 'VEHICLE'
                    ? '/transport/vehicles'
                    : '/inventory/ledger',
            today,
          ),
        );
    for (const a of assets) {
      const guide = a.mobilityGuides[0];
      if (guide)
        add(
          duePending(
            guide.id,
            'MOBILITY_GUIDE',
            `${a.sku.name} ${a.publicCode}: guía de movilidad`,
            guide.expiresAt,
            '/mobility-guides',
            today,
          ),
        );
      else
        items.push({
          id: `MISSING_GUIDE:${a.id}`,
          kind: 'MISSING_GUIDE',
          severity: 'REVIEW',
          sourceId: a.id,
          title: `${a.sku.name} ${a.publicCode}: matrícula sin guía registrada`,
          href: '/mobility-guides',
        });
    }
    for (const g of providerGuides)
      add(
        duePending(
          g.id,
          'PROVIDER_GUIDE',
          g.name,
          g.expiresAt,
          '/mobility-guides',
          today,
        ),
      );
    for (const v of vehicles)
      for (const [kind, date] of [
        ['SOAT', v.soatVigencia],
        ['TECH_INSPECTION', v.tecnomecanicaVigencia],
      ] as const)
        if (date)
          add(
            duePending(
              v.id,
              kind,
              `${v.plate}: ${kind === 'SOAT' ? 'SOAT' : 'Tecnomecánica'}`,
              date.toISOString().slice(0, 10),
              '/transport/vehicles',
              today,
            ),
          );
    for (const r of requests)
      items.push({
        id: `REQUEST:${r.id}`,
        kind: 'REQUEST',
        severity: 'REVIEW',
        sourceId: r.id,
        title: `Solicitud ${r.consecutive ?? r.id}`,
        href: `/inventory/ledger/document/${r.id}`,
      });
    for (const t of tasks)
      items.push({
        id: `TASK:${t.id}`,
        kind: 'TASK',
        severity:
          t.dueDate && storedTaskDay(t.dueDate) < today ? 'OVERDUE' : 'WARNING',
        sourceId: t.id,
        title: t.title,
        href: '/tasks',
        ...(t.dueDate ? { dueOn: storedTaskDay(t.dueDate) } : {}),
      });
    for (const r of reminders as Array<{
      topicId: string;
      entityType: string;
      status: 'UPCOMING' | 'DUE' | 'OVERDUE';
      title: string;
      message: string;
      dueAt?: Date | string | null;
      unit?: 'DAYS' | 'HOURS';
      link?: string;
    }>) {
      // A vehicle maintenance plan is not a vehicle document reminder.
      if (['TASK', 'VEHICLE'].includes(r.entityType)) continue;
      const dueOn = r.dueAt
        ? r.unit === 'DAYS' ? new Date(r.dueAt).toISOString().slice(0, 10) : day(new Date(r.dueAt))
        : undefined;
      if (dueOn ? dueOn > shiftDay(today, 15) : r.status === 'UPCOMING') continue;
      items.push({
        id: `REMINDER:${r.topicId}`,
        kind: 'NOTIFICATION',
        severity: (dueOn ? dueOn < today : r.status === 'OVERDUE') ? 'OVERDUE' : 'WARNING',
        sourceId: r.topicId,
        title: r.title,
        href: r.entityType === 'MAINTENANCE_ITEM' ? '/inventory/maintenance' : r.link ?? '/settings/task-notifications',
        details: { message: r.message },
        ...(dueOn ? { dueOn } : {}),
      });
    }
    const values = new Map(settings.map((s) => [s.key, s.value]));
    let schedule = values.get(WORK_SCHEDULE_KEY) ?? DEFAULT_WORK_SCHEDULE;
    validateWorkSchedule(schedule);
    const calendar = values.get(HOLIDAYS_SETTING);
    const extras =
      calendar &&
      typeof calendar === 'object' &&
      !Array.isArray(calendar) &&
      Array.isArray(calendar.dates)
        ? calendar.dates.filter((v): v is string => typeof v === 'string')
        : [];
    await this.collectMissing(items, now, schedule, extras);
    const hector = values.get(HECTOR_SETTING);
    if (
      typeof hector !== 'string' ||
      !hector ||
      !(await this.db.user.findFirst({
        where: {
          id: hector,
          active: true,
          employee: { is: { active: true, phone: { not: null } } },
        },
        select: { id: true },
      }))
    )
      items.push({
        id: 'CONFIG:HECTOR',
        kind: 'CONFIGURATION',
        severity: 'REVIEW',
        sourceId: HECTOR_SETTING,
        title: 'Configura el usuario de Héctor para las alertas de guías',
        href: '/settings/task-notifications',
      });
    const deliveries = await this.db.notificationDelivery.findMany({
      where: {
        topic: { eventType: GUIDE_MOVEMENT_EVENT },
        status: { in: ['FAILED', 'SENDING'] },
      },
      select: { id: true, error: true, status: true },
    });
    for (const delivery of deliveries)
      items.push({
        id: `DELIVERY:${delivery.id}`,
        kind: 'NOTIFICATION_DELIVERY',
        severity: 'REVIEW',
        sourceId: delivery.id,
        title:
          delivery.error ??
          'Aviso de guía pendiente de confirmación de entrega',
        href: '/settings/task-notifications',
      });
    return {
      asOf: now.toISOString(),
      timeZone: 'America/Bogota',
      warningDays: 15,
      items: items.sort(
        (a, b) =>
          (a.dueOn ?? '9999').localeCompare(b.dueOn ?? '9999') ||
          a.id.localeCompare(b.id),
      ),
      sources: [
        'DOCUMENTS',
        'TASKS',
        'NOTIFICATIONS',
        'FILES',
        'VEHICLES',
        'MOBILITY_GUIDES',
        'ATTENDANCE',
        'HOUR_METERS',
      ],
    };
  }
  private async collectMissing(
    items: PendingItem[],
    now: Date,
    schedule: any,
    holidays: string[],
  ) {
    const days = completedWorkdays(now, schedule, holidays);
    if (days.length < 2) return;
    const from = new Date(`${days[1]}T05:00:00Z`),
      civilFrom = new Date(days[1]),
      to = new Date(`${shiftDay(days[0], 1)}T05:00:00Z`);
    const [employees, attendance, notes, reports, readings, leaves] =
      await Promise.all([
        this.db.employee.findMany({
          where: { active: true },
          select: {
            id: true,
            name: true,
            lastName: true,
            createdAt: true,
            userId: true,
            role: true,
          },
        }),
        this.db.worksiteAttendance.findMany({
          where: { enteredAt: { gte: from, lt: to } },
          select: { employeeId: true, enteredAt: true },
        }),
        this.db.employeeActivityNote.findMany({
          where: {
            date: { lte: to },
            OR: [
              { endDate: { gte: civilFrom } },
              { endDate: null, date: { gte: civilFrom } },
            ],
          },
          select: {
            employeeId: true,
            date: true,
            endDate: true,
            type: true,
            assetId: true,
            sourceInvalidatedAt: true,
          },
        }),
        this.db.whatsappReport.findMany({
          where: {
            kind: 'HOUR_METER',
            deletedAt: null,
            occurredAt: { gte: from, lt: to },
          },
          select: { employeeId: true, assetId: true, occurredAt: true },
        }),
        this.db.assetHourReading.findMany({
          where: { recordedAt: { gte: from, lt: to } },
          select: { recordedByUserId: true, assetId: true, recordedAt: true },
        }),
        this.db.miRevMedicalLeave.findMany({
          where: { day: { gte: new Date(days[1]), lte: new Date(days[0]) } },
          select: { day: true, employeeId: true },
        }),
      ]);
    for (const e of employees) {
      const expected = days.filter(
        (date) =>
          day(e.createdAt) < date &&
          !leaves.some(
            (l) =>
              l.employeeId === e.id &&
              l.day.toISOString().slice(0, 10) === date,
          ) &&
          !notes.some(
            (n) =>
              n.employeeId === e.id &&
              !n.sourceInvalidatedAt &&
              ['ABSENCE', 'MEDICAL_LEAVE', 'VACATION'].includes(n.type) &&
              n.date.toISOString().slice(0, 10) <= date &&
              (n.endDate ?? n.date).toISOString().slice(0, 10) >= date,
          ),
      );
      if (
        expected.length === 2 &&
        expected.every(
          (date) =>
            !attendance.some(
              (a) => a.employeeId === e.id && day(a.enteredAt) === date,
            ),
        )
      )
        items.push({
          id: `ATTENDANCE:${e.id}:${days[0]}`,
          kind: 'ATTENDANCE_MISSING_TWO_DAYS',
          severity: 'REVIEW',
          sourceId: e.id,
          title: `${e.name} ${e.lastName}: dos jornadas sin ingreso registrado`,
          href: `/employees/attendance/${e.id}`,
          details: { dates: days, requiresReview: true },
        });
      const assignments = expected.map((date) =>
        notes.filter(
          (n) =>
            n.employeeId === e.id &&
            n.type === 'WORKSITE' &&
            !n.sourceInvalidatedAt &&
            n.assetId &&
            n.date.toISOString().slice(0, 10) <= date &&
            (n.endDate ?? n.date).toISOString().slice(0, 10) >= date,
        ),
      );
      if (
        ['HEAVY_MACHINERY_OPERATOR', 'MACHINIST'].includes(e.role) &&
        expected.length === 2 &&
        assignments.every((a) => a.length === 1) &&
        expected.every(
          (date, i) =>
            !reports.some(
              (r) =>
                r.employeeId === e.id &&
                r.assetId === assignments[i][0].assetId &&
                day(r.occurredAt) === date,
            ) &&
            !readings.some(
              (r) =>
                r.recordedByUserId === e.userId &&
                r.assetId === assignments[i][0].assetId &&
                day(r.recordedAt) === date,
            ),
        )
      )
        items.push({
          id: `HOUR_METER:${e.id}:${days[0]}`,
          kind: 'HOUR_METER_MISSING_TWO_DAYS',
          severity: 'REVIEW',
          sourceId: e.id,
          title: `${e.name} ${e.lastName}: dos jornadas asignadas sin horómetro`,
          href: '/inventory/hour-meter',
          details: {
            dates: days,
            assets: assignments.map((a) => a[0].assetId),
          },
        });
    }
  }
  async dispatchGuideAlerts() {
    const topics = await this.db.notificationTopic.findMany({
      where: {
        active: true,
        entityType: 'PENDING_GUIDE_MOVEMENT',
        eventType: GUIDE_MOVEMENT_EVENT,
      },
      include: {
        recipients: {
          where: { whatsappEnabled: true, user: { active: true } },
          include: { user: { include: { employee: true } } },
        },
      },
      orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
      take: 100,
    });
    for (const topic of topics) {
      for (const { user } of topic.recipients) {
        const key = {
          topicId: topic.id,
          userId: user.id,
          occurrenceKey: 'confirmed-movement',
          channel: NotificationChannel.WHATSAPP,
        };
        const delivery = await this.db.notificationDelivery.upsert({
          where: { topicId_userId_occurrenceKey_channel: key },
          create: key,
          update: {},
        });
        const phone = normalizeStoredColombianPhone(user.employee?.phone);
        if (!phone) {
          await this.db.notificationDelivery.updateMany({
            where: { id: delivery.id, status: 'PENDING' },
            data: {
              status: 'FAILED',
              error:
                'Falta teléfono de empleado para el destinatario autorizado',
            },
          });
          continue;
        }
        if (
          delivery.status === 'SENDING' &&
          delivery.updatedAt < new Date(Date.now() - 600000)
        ) {
          await this.db.notificationDelivery.updateMany({
            where: {
              id: delivery.id,
              status: 'SENDING',
              updatedAt: delivery.updatedAt,
            },
            data: {
              status: 'FAILED',
              error:
                'UNCERTAIN: envío interrumpido; revisar proveedor antes de reintentar',
            },
          });
          continue;
        }
        if (delivery.error?.startsWith('UNCERTAIN:')) continue;
        const claim = await this.db.notificationDelivery.updateMany({
          where: {
            id: delivery.id,
            OR: [
              { status: 'PENDING' },
              {
                status: 'FAILED',
                updatedAt: { lt: new Date(Date.now() - 300000) },
              },
            ],
          },
          data: { status: 'SENDING', error: null },
        });
        if (!claim.count) continue;
        try {
          const result = await this.transport.sendWhatsapp(phone, {
            title: topic.titleTemplate ?? 'Guía vencida',
            body: (topic.messageTemplate ?? '').slice(0, 780),
            recipientName: user.employee?.name ?? user.email,
            link: new URL(
              `/inventory/ledger/document/${topic.entityId}`,
              process.env.PUBLIC_WEB_URL ?? 'https://app.revcontractorsllc.com',
            ).toString(),
          });
          await this.db.notificationDelivery.update({
            where: { id: delivery.id },
            data: result.sent
              ? {
                  status:
                    'providerMessageId' in result && result.providerMessageId
                      ? 'ACCEPTED'
                      : 'SENT',
                  providerMessageId:
                    'providerMessageId' in result
                      ? result.providerMessageId
                      : null,
                  sentAt: new Date(),
                }
              : { status: 'FAILED', error: result.reason },
          });
        } catch (error) {
          const knownRejection =
            error instanceof Error &&
            /^(?:Meta WhatsApp API|WHATSAPP provider) returned 4\d{2}$/.test(
              error.message,
            );
          await this.db.notificationDelivery.update({
            where: { id: delivery.id },
            data: {
              status: 'FAILED',
              error: knownRejection
                ? error.message
                : 'UNCERTAIN: proveedor no confirmó el resultado; revisar antes de reintentar',
            },
          });
        }
      }
      const remaining = await this.db.notificationDelivery.count({
        where: {
          topicId: topic.id,
          status: { notIn: ['ACCEPTED', 'SENT', 'DELIVERED', 'READ'] },
        },
      });
      await this.db.notificationTopic.update({
        where: { id: topic.id },
        data: {
          updatedAt: new Date(),
          ...(remaining === 0 ? { active: false } : {}),
        },
      });
    }
    return { topics: topics.length };
  }
}
