import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from './notifications.service';
import { WhatsappWebhookService } from './whatsapp-webhook.service';
import { maintenanceGroupMessage } from './maintenance-notification-group';

const url = process.env.WHATSAPP_TEST_DATABASE_URL;
if (url) {
  const u = new URL(url);
  if (
    !['localhost', '127.0.0.1'].includes(u.hostname) ||
    !/^\/whatsapp_qa_[a-z0-9_]+$/.test(u.pathname)
  )
    throw Error('Isolated local test database required');
}
(url ? describe : describe.skip)(
  'Grouped maintenance delivery with PostgreSQL',
  () => {
    const prisma = new PrismaService({
      datasources: {
        db: {
          url: url ?? 'postgresql://unused@localhost:1/whatsapp_qa_unused',
        },
      },
    });
    let userId: string;
    const transport = { sendWhatsapp: jest.fn() };
    let service: NotificationsService;
    beforeAll(() => prisma.$connect());
    afterAll(() => prisma.$disconnect());
    beforeEach(async () => {
      userId = (
        await prisma.user.create({
          data: {
            email: randomUUID() + '@qa.invalid',
            passwordHash: 'unused-test-hash',
            role: 'OFFICE',
          },
        })
      ).id;
      transport.sendWhatsapp.mockReset().mockImplementation(async () => ({
        sent: true,
        providerMessageId: 'wamid.qa.' + randomUUID(),
      }));
      service = new NotificationsService(prisma, transport as any, {} as any);
    });
    async function reminders(
      count = 4,
      assetId = randomUUID(),
      recipientId = userId,
    ) {
      const rows: any[] = [];
      for (let i = 0; i < count; i++) {
        const topic = await prisma.notificationTopic.create({
          data: {
            entityType: 'MAINTENANCE_ITEM',
            entityId: randomUUID(),
            eventType: 'MAINTENANCE_DUE',
          },
        });
        rows.push({
          topicId: topic.id,
          entityType: 'MAINTENANCE_ITEM',
          entityId: topic.entityId,
          occurrenceKey: '250.00',
          title: 'Mantenimiento de Minicargador #2',
          message: `Cambio ${i + 1}: vence a las 250 h; horómetro actual 255 h.`,
          name: `Cambio ${i + 1}`,
          status: 'OVERDUE',
          unit: 'HOURS',
          dueHours: 250,
          currentHours: 255,
          entity: { id: assetId, type: 'ASSET', label: 'Minicargador #2' },
          recipients: [
            {
              userId: recipientId,
              name: 'Office QA',
              phone: '+573000000001',
              whatsappEnabled: true,
            },
          ],
        });
      }
      return rows;
    }
    function use(rows: any[]) {
      jest.spyOn(service, 'listReminders').mockResolvedValue(rows);
    }
    it('sends four tasks in one message, persists four item identities and applies delivery receipts to every item', async () => {
      const rows = await reminders();
      use(rows);
      expect(await service.dispatchNotifications()).toMatchObject({
        reminders: 4,
        sent: 1,
        failed: 0,
      });
      expect(transport.sendWhatsapp).toHaveBeenCalledTimes(1);
      const message = transport.sendWhatsapp.mock.calls[0][1];
      for (let i = 1; i <= 4; i++)
        expect(message.body).toContain('Cambio ' + i);
      const deliveries = await prisma.notificationDelivery.findMany({
        where: { userId },
      });
      expect(deliveries).toHaveLength(4);
      expect(new Set(deliveries.map((d) => d.providerMessageId)).size).toBe(1);
      expect(deliveries.every((d) => d.status === 'ACCEPTED')).toBe(true);
      const webhook = new WhatsappWebhookService(prisma);
      for (const status of ['delivered', 'read'])
        await webhook.process({
          object: 'whatsapp_business_account',
          entry: [
            {
              changes: [
                {
                  field: 'messages',
                  value: {
                    statuses: [
                      {
                        id: deliveries[0].providerMessageId!,
                        status,
                        timestamp: String(Math.floor(Date.now() / 1000)),
                      },
                    ],
                  },
                },
              ],
            },
          ],
        });
      expect(
        await prisma.notificationDelivery.count({
          where: { userId, status: 'READ' },
        }),
      ).toBe(4);
      await webhook.process({
        object: 'whatsapp_business_account',
        entry: [
          {
            changes: [
              {
                field: 'messages',
                value: {
                  statuses: [
                    { id: deliveries[0].providerMessageId!, status: 'failed' },
                  ],
                },
              },
            ],
          },
        ],
      });
      expect(
        await prisma.notificationDelivery.count({
          where: { userId, status: 'READ' },
        }),
      ).toBe(4);
      expect(await service.dispatchNotifications()).toMatchObject({ sent: 0 });
      expect(transport.sendWhatsapp).toHaveBeenCalledTimes(1);
    });
    it('claims a shared group once across simultaneous workers', async () => {
      const rows = await reminders();
      use(rows);
      const second = new NotificationsService(
        prisma,
        transport as any,
        {} as any,
      );
      jest.spyOn(second, 'listReminders').mockResolvedValue(rows);
      await Promise.all([
        service.dispatchNotifications(),
        second.dispatchNotifications(),
      ]);
      expect(transport.sendWhatsapp).toHaveBeenCalledTimes(1);
      expect(
        await prisma.notificationDelivery.count({
          where: { userId, status: 'ACCEPTED' },
        }),
      ).toBe(4);
    });
    it('keeps separate equipment and recipient task subscriptions isolated', async () => {
      const rows = await reminders();
      const another = await reminders(2);
      const secondUser = await prisma.user.create({
        data: {
          email: randomUUID() + '@qa.invalid',
          passwordHash: 'unused',
          role: 'OFFICE',
        },
      });
      rows[0].recipients.push({
        ...rows[0].recipients[0],
        userId: secondUser.id,
        phone: '+573000000002',
      });
      use([...rows, ...another]);
      await service.dispatchNotifications();
      expect(transport.sendWhatsapp).toHaveBeenCalledTimes(3);
      const privateMessage = transport.sendWhatsapp.mock.calls.find(
        (c) => c[0] === '+573000000002',
      )?.[1];
      expect(privateMessage.body).toContain('Cambio 1');
      expect(privateMessage.body).not.toContain('Cambio 2');
    });
    it('does not resend items already accepted, delivered or read when another item becomes due', async () => {
      const rows = await reminders();
      use(rows);
      await service.dispatchNotifications();
      const next = await reminders(1, rows[0].entity.id);
      (service.listReminders as jest.Mock).mockResolvedValue([
        ...rows,
        ...next,
      ]);
      await service.dispatchNotifications();
      expect(transport.sendWhatsapp).toHaveBeenCalledTimes(2);
      expect(transport.sendWhatsapp.mock.calls[1][1].body).not.toContain(
        'Cambio 2',
      );
      expect(
        await prisma.notificationDelivery.count({ where: { userId } }),
      ).toBe(5);
    });
    it('retries confirmed HTTP failures once as a group while ambiguous sends require review, including a later single-item dispatch', async () => {
      const rows = await reminders();
      use(rows);
      transport.sendWhatsapp.mockRejectedValueOnce(
        new Error('Meta WhatsApp API returned 400'),
      );
      expect(await service.dispatchNotifications()).toMatchObject({
        failed: 1,
      });
      expect(await service.dispatchNotifications()).toMatchObject({ sent: 1 });
      expect(transport.sendWhatsapp).toHaveBeenCalledTimes(2);
      const more = await reminders(2, rows[0].entity.id);
      (service.listReminders as jest.Mock).mockResolvedValue(more);
      transport.sendWhatsapp.mockRejectedValueOnce(
        new Error('socket closed after request'),
      );
      await service.dispatchNotifications();
      await service.dispatchNotifications();
      (service.listReminders as jest.Mock).mockResolvedValue([more[0]]);
      await service.dispatchNotifications();
      expect(transport.sendWhatsapp).toHaveBeenCalledTimes(3);
      expect(
        await prisma.notificationDelivery.count({
          where: { userId, error: { startsWith: 'GROUP_UNCERTAIN:' } },
        }),
      ).toBe(2);
    });
    it('does not resend a stale claimed group after a worker stops before saving the provider acknowledgement', async () => {
      const rows = await reminders();
      use(rows);
      for (const row of rows)
        await prisma.notificationDelivery.create({
          data: {
            topicId: row.topicId,
            userId,
            channel: 'WHATSAPP',
            occurrenceKey: row.occurrenceKey,
            status: 'SENDING',
            error: 'GROUP_SENDING',
            updatedAt: new Date(Date.now() - 700000),
          },
        });
      await service.dispatchNotifications();
      await service.dispatchNotifications();
      expect(transport.sendWhatsapp).not.toHaveBeenCalled();
      expect(
        await prisma.notificationDelivery.count({
          where: { userId, error: { startsWith: 'GROUP_UNCERTAIN:' } },
        }),
      ).toBe(4);
    });
    it('summarizes unusually long plans in one bounded message with a link to all tasks', async () => {
      const rows = await reminders(30);
      for (const row of rows)
        row.message = 'Cambio de aceite ' + 'instrucciones '.repeat(100);
      const message = maintenanceGroupMessage(
        rows,
        'Office QA',
        'https://example.test/inventory/maintenance',
      );
      expect((message.title + '. ' + message.body).length).toBeLessThan(1024);
      expect(message.body).toContain('pendientes más');
      expect(message.link).toContain('/inventory/maintenance');
    });
  },
);
