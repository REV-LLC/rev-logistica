import { randomUUID, createHmac } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { WhatsappPrivateOpeningService } from './whatsapp-private-opening.service';
import { WhatsappCustomerService } from './whatsapp-customer.service';
import { WhatsappInboxService } from './whatsapp-inbox.service';
import { WhatsappWebhookService } from '../notifications/whatsapp-webhook.service';
import { WhatsappWebhookController } from '../notifications/whatsapp-webhook.controller';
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
  'One-time private WhatsApp opening with PostgreSQL',
  () => {
    const prisma = new PrismaService({
        datasources: {
          db: {
            url: url ?? 'postgresql://unused@localhost:1/whatsapp_qa_unused',
          },
        },
      }),
      cloud = {
        privateTemplateStatus: jest.fn(),
        sendPrivateOpening: jest.fn(),
        sendOfficeText: jest.fn(),
        reply: jest.fn(),
      },
      ai = { extract: jest.fn() };
    const service = new WhatsappPrivateOpeningService(prisma, cloud as any),
      customers = new WhatsappCustomerService(prisma, ai as any, service),
      inbox = new WhatsappInboxService(
        prisma,
        cloud as any,
        {} as any,
        {} as any,
        {} as any,
        customers,
      ),
      webhook = new WhatsappWebhookController(
        new WhatsappWebhookService(prisma, inbox),
      );
    const original = { ...process.env };
    let actor: string, phone: string, flow: any;
    beforeAll(async () => {
      await prisma.$connect();
      actor = (
        await prisma.user.create({
          data: {
            email: `${randomUUID()}@example.invalid`,
            passwordHash: 'disabled-test',
            role: 'OFFICE',
          },
        })
      ).id;
    });
    afterAll(async () => {
      process.env = original;
      await prisma.$disconnect();
    });
    beforeEach(async () => {
      process.env.WHATSAPP_REPORTS_ENABLED = 'true';
      process.env.WHATSAPP_CUSTOMERS_ENABLED = 'true';
      process.env.WHATSAPP_PHONE_NUMBER_ID = 'qa-private';
      process.env.META_APP_SECRET = 'qa-private-secret';
      cloud.privateTemplateStatus.mockReset().mockResolvedValue('APPROVED');
      cloud.sendPrivateOpening
        .mockReset()
        .mockResolvedValue('wamid.opening.' + randomUUID());
      cloud.sendOfficeText
        .mockReset()
        .mockResolvedValue('wamid.reply.' + randomUUID());
      ai.extract.mockReset();
      phone = '573' + String(Math.floor(Math.random() * 1e9)).padStart(9, '0');
      await prisma.whatsappCustomerChat.create({
        data: {
          phone,
          draft: emptyCustomerDraft(),
          paused: true,
          leaseUntil: new Date(0),
        },
      });
      flow = await prisma.whatsappPrivateOpening.create({
        data: {
          phone,
          phoneNumberId: 'qa-private',
          templateName: 'qa_opening_' + randomUUID().replace(/-/g, ''),
          templateLanguage: 'es_CO',
          openingText: 'Mensaje de apertura QA',
          bodyText: 'Contenido privado QA',
          buttonToken: 'private_open:' + randomUUID(),
          createdByUserId: actor,
          authorName: 'Persona QA',
          consentConfirmedAt: new Date(),
          expiresAt: new Date(Date.now() + 7 * 86400000),
        },
      });
    });
    async function receive(
      options: {
        phone?: string;
        token?: string;
        context?: string;
        type?: string;
        id?: string;
        text?: string;
      } = {},
    ) {
      const id = options.id ?? randomUUID(),
        type = options.type ?? 'button',
        body = {
          object: 'whatsapp_business_account',
          entry: [
            {
              changes: [
                {
                  field: 'messages',
                  value: {
                    metadata: { phone_number_id: 'qa-private' },
                    messages: [
                      {
                        id,
                        from: options.phone ?? phone,
                        timestamp: String(Math.floor(Date.now() / 1000)),
                        type,
                        ...(type === 'button'
                          ? {
                              button: {
                                payload: options.token ?? flow.buttonToken,
                                text: 'Abrir mensaje',
                              },
                              context: {
                                id:
                                  options.context ??
                                  (
                                    await prisma.whatsappPrivateOpening.findUniqueOrThrow(
                                      { where: { id: flow.id } },
                                    )
                                  ).openingProviderMessageId,
                              },
                            }
                          : {
                              text: { body: options.text ?? 'Abrir mensaje' },
                            }),
                      },
                    ],
                  },
                },
              ],
            },
          ],
        };
      const rawBody = Buffer.from(JSON.stringify(body));
      await webhook.receive(
        { rawBody } as any,
        'sha256=' +
          createHmac('sha256', 'qa-private-secret')
            .update(rawBody)
            .digest('hex'),
        body,
      );
      const message = await prisma.whatsappInboundMessage.findUniqueOrThrow({
        where: { providerMessageId: id },
      });
      await customers.process(message);
      return prisma.whatsappInboundMessage.findUniqueOrThrow({
        where: { id: message.id },
      });
    }
    it('waits for approval, sends the opening once across replicas, and does not send the body on read receipts', async () => {
      cloud.privateTemplateStatus.mockResolvedValueOnce('PENDING');
      await service.tick();
      expect(cloud.sendPrivateOpening).not.toHaveBeenCalled();
      await prisma.whatsappPrivateOpening.update({
        where: { id: flow.id },
        data: { nextCheckAt: new Date(0) },
      });
      await Promise.all([
        service.tick(),
        new WhatsappPrivateOpeningService(prisma, cloud as any).tick(),
      ]);
      expect(cloud.sendPrivateOpening).toHaveBeenCalledTimes(1);
      const saved = await prisma.whatsappPrivateOpening.findUniqueOrThrow({
        where: { id: flow.id },
      });
      expect(saved.status).toBe('WAITING_CLICK');
      await prisma.whatsappOfficeMessage.update({
        where: { id: saved.openingMessageId! },
        data: { status: 'READ', readAt: new Date() },
      });
      await service.tick();
      expect(cloud.sendOfficeText).not.toHaveBeenCalled();
      expect(ai.extract).not.toHaveBeenCalled();
    });
    it('releases the exact body only after a signed button reply bound to the phone and opening context', async () => {
      await service.tick();
      await receive({ context: 'wamid.wrong' });
      await receive({ phone: '573009876543' });
      await receive({ token: 'private_open:' + randomUUID() });
      await receive({ type: 'text', text: 'Abrir mensaje' });
      expect(cloud.sendOfficeText).not.toHaveBeenCalled();
      const click = await receive();
      expect(click.selectionId).toBe(flow.buttonToken);
      expect(click.contextMessageId).toBeTruthy();
      expect(cloud.sendOfficeText).toHaveBeenCalledWith(
        phone,
        'Contenido privado QA',
      );
      expect(cloud.sendOfficeText).toHaveBeenCalledTimes(1);
      expect(ai.extract).not.toHaveBeenCalled();
      const saved = await prisma.whatsappPrivateOpening.findUniqueOrThrow({
        where: { id: flow.id },
      });
      expect(saved.status).toBe('SENT');
      expect(saved.openedAt).toBeInstanceOf(Date);
      expect(saved.triggerMessageId).toBe(click.id);
      await receive();
      await receive({ id: click.providerMessageId });
      expect(cloud.sendOfficeText).toHaveBeenCalledTimes(1);
      expect(
        (
          await prisma.whatsappCustomerChat.findUniqueOrThrow({
            where: { phone },
          })
        ).paused,
      ).toBe(true);
    });
    it('does not retry an uncertain first send or second send', async () => {
      cloud.sendPrivateOpening.mockRejectedValueOnce(
        new Error('connection lost'),
      );
      await service.tick();
      await service.tick();
      expect(cloud.sendPrivateOpening).toHaveBeenCalledTimes(1);
      expect(
        (
          await prisma.whatsappPrivateOpening.findUniqueOrThrow({
            where: { id: flow.id },
          })
        ).status,
      ).toBe('UNCERTAIN');
      // A separate authorized opening exercises an uncertain second send.
      await prisma.whatsappPrivateOpening.update({
        where: { id: flow.id },
        data: { status: 'WAITING_APPROVAL', nextCheckAt: new Date(0) },
      });
      await service.tick();
      cloud.sendOfficeText.mockRejectedValueOnce(new Error('connection lost'));
      await receive();
      await receive();
      expect(cloud.sendOfficeText).toHaveBeenCalledTimes(1);
      expect(
        (
          await prisma.whatsappPrivateOpening.findUniqueOrThrow({
            where: { id: flow.id },
          })
        ).status,
      ).toBe('UNCERTAIN');
    });
    it('does not send rejected, expired or opted-out openings', async () => {
      cloud.privateTemplateStatus.mockResolvedValueOnce('REJECTED');
      await service.tick();
      expect(cloud.sendPrivateOpening).not.toHaveBeenCalled();
      expect(
        (
          await prisma.whatsappPrivateOpening.findUniqueOrThrow({
            where: { id: flow.id },
          })
        ).status,
      ).toBe('REJECTED');
      await prisma.whatsappPrivateOpening.update({
        where: { id: flow.id },
        data: { status: 'WAITING_APPROVAL', nextCheckAt: new Date(0) },
      });
      await receive({ type: 'text', text: 'STOP' });
      await service.tick();
      expect(cloud.sendPrivateOpening).not.toHaveBeenCalled();
      expect(
        (
          await prisma.whatsappPrivateOpening.findUniqueOrThrow({
            where: { id: flow.id },
          })
        ).status,
      ).toBe('CANCELLED');
      await prisma.whatsappPrivateOpening.update({
        where: { id: flow.id },
        data: {
          status: 'WAITING_APPROVAL',
          createdAt: new Date(Date.now() - 3 * 86400000),
          expiresAt: new Date(Date.now() - 86400000),
        },
      });
      await service.tick();
      expect(
        (
          await prisma.whatsappPrivateOpening.findUniqueOrThrow({
            where: { id: flow.id },
          })
        ).status,
      ).toBe('EXPIRED');
      expect(cloud.sendPrivateOpening).not.toHaveBeenCalled();
    });
    it('defers an early button until the opening acknowledgement is persisted', async () => {
      await prisma.whatsappPrivateOpening.update({
        where: { id: flow.id },
        data: { status: 'OPENING_SENDING' },
      });
      const click = await receive({ context: 'wamid.early' });
      expect(click.status).toBe('QUEUED');
      expect(cloud.sendOfficeText).not.toHaveBeenCalled();
      await prisma.whatsappPrivateOpening.update({
        where: { id: flow.id },
        data: {
          status: 'WAITING_CLICK',
          openingProviderMessageId: 'wamid.early',
        },
      });
      await customers.process(click);
      expect(cloud.sendOfficeText).toHaveBeenCalledTimes(1);
    });
  },
);
