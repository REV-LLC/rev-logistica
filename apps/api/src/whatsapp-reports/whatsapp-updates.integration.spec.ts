import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { WhatsappCustomerService } from './whatsapp-customer.service';
import { emptyCustomerDraft } from './whatsapp-customer-ai.service';
const url = process.env.WHATSAPP_TEST_DATABASE_URL;
if (url) {
  const u = new URL(url);
  if (
    !['localhost', '127.0.0.1'].includes(u.hostname) ||
    !/^\/whatsapp_qa_[a-z0-9_]+$/.test(u.pathname)
  )
    throw Error('Isolated local database required');
}
(url ? describe : describe.skip)(
  'New customer message notifications with PostgreSQL',
  () => {
    const prisma = new PrismaService({
        datasources: {
          db: {
            url: url ?? 'postgresql://unused@localhost:1/whatsapp_qa_unused',
          },
        },
      }),
      service = new WhatsappCustomerService(prisma, {} as any),
      original = { ...process.env };
    let phone: string, numberId: string;
    const add = (type = 'text', changes: object = {}) =>
      prisma.whatsappInboundMessage.create({
        data: {
          providerMessageId: randomUUID(),
          phone,
          phoneNumberId: numberId,
          type,
          text: 'Mensaje QA',
          sentAt: new Date(),
          status: 'QUEUED',
          ...changes,
        },
      });
    beforeAll(() => prisma.$connect());
    afterAll(async () => {
      process.env = original;
      await prisma.$disconnect();
    });
    beforeEach(async () => {
      numberId = 'qa-updates-' + randomUUID();
      phone = '573' + String(Math.floor(Math.random() * 1e9)).padStart(9, '0');
      process.env.WHATSAPP_REPORTS_ENABLED = 'true';
      process.env.WHATSAPP_CUSTOMERS_ENABLED = 'true';
      process.env.WHATSAPP_PHONE_NUMBER_ID = numberId;
      await prisma.whatsappCustomerChat.create({
        data: {
          phone,
          contactName: 'Cliente QA',
          draft: emptyCustomerDraft(),
          paused: true,
          leaseUntil: new Date(0),
        },
      });
    });
    it('seeds without historical popups and returns every new type, even for a paused chat', async () => {
      const first = await add();
      const seed = await service.updates();
      expect(seed.messages).toEqual([]);
      expect(seed.cursor).toBe(first.id);
      expect(seed.pendingChats).toBe(1);
      const ids = [];
      for (const type of ['text', 'image', 'audio', 'document'])
        ids.push((await add(type)).id);
      const update = await service.updates(seed.cursor);
      expect(update.messages.map((m) => m.type).sort()).toEqual([
        'audio',
        'document',
        'image',
        'text',
      ]);
      expect(update.messages.every((m) => m.contactName === 'Cliente QA')).toBe(
        true,
      );
      expect(update.pendingChats).toBe(1);
      expect((await service.updates(update.cursor)).messages).toHaveLength(0);
      await prisma.whatsappInboundMessage.updateMany({
        where: { id: { in: ids } },
        data: { replySentAt: new Date(), replyText: 'Respuesta del bot' },
      });
      expect((await service.updates(update.cursor)).messages).toHaveLength(0);
      await prisma.whatsappCustomerChat.update({
        where: { phone },
        data: { reviewedThrough: new Date(Date.now() + 1000) },
      });
      expect((await service.updates(update.cursor)).pendingChats).toBe(0);
    });
    it('notifies the first message after an initially empty inbox and excludes employee numbers and other channels', async () => {
      expect((await service.updates()).cursor).toBe('empty');
      const real = await add('document');
      const employeePhone =
        '573' + String(Math.floor(Math.random() * 1e9)).padStart(9, '0');
      await prisma.employee.create({
        data: {
          name: 'Operario QA',
          role: 'HEAVY_MACHINERY_OPERATOR',
          phone: '+' + employeePhone,
        },
      });
      await add('text', { phone: employeePhone });
      await add('text', { phoneNumberId: 'another-channel' });
      const feed = await service.updates('empty');
      expect(feed.messages.map((m) => m.id)).toEqual([real.id]);
      expect(feed.pendingChats).toBe(1);
      expect(feed.messages[0]).not.toHaveProperty('text');
    });
    it('paginates same-time messages without skipping or repeating them', async () => {
      const createdAt = new Date();
      await prisma.whatsappInboundMessage.createMany({
        data: Array.from({ length: 55 }, () => ({
          providerMessageId: randomUUID(),
          id: randomUUID(),
          phone,
          phoneNumberId: numberId,
          type: 'text',
          text: 'QA',
          status: 'QUEUED',
          sentAt: createdAt,
          createdAt,
        })),
      });
      const first = await service.updates('empty');
      expect(first.messages).toHaveLength(50);
      expect(first.hasMore).toBe(true);
      const next = await service.updates(first.cursor);
      expect(next.messages).toHaveLength(5);
      expect(next.hasMore).toBe(false);
      expect(
        new Set([...first.messages, ...next.messages].map((m) => m.id)).size,
      ).toBe(55);
    });
    it('rejects invalid cursors and returns no updates for a disabled channel', async () => {
      await expect(service.updates('invalid')).rejects.toThrow('inválido');
      await expect(service.updates(randomUUID())).rejects.toThrow(
        'punto de lectura',
      );
      process.env.WHATSAPP_CUSTOMERS_ENABLED = 'false';
      expect((await service.updates()).enabled).toBe(false);
    });
  },
);
