import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { WhatsappInboundMessage } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { WhatsappCloudService } from './whatsapp-cloud.service';
import { emptyCustomerDraft } from './whatsapp-customer-ai.service';
import { normalizePhone, normalized } from './whatsapp-report.types';
const enabled = () =>
  process.env.WHATSAPP_REPORTS_ENABLED === 'true' &&
  process.env.WHATSAPP_CUSTOMERS_ENABLED === 'true';
const stops = new Set([
  'stop',
  'baja',
  'cancelar',
  'no gracias',
  'no me escribas',
  'no me escriban',
  'no quiero mensajes',
]);
@Injectable()
export class WhatsappPrivateOpeningService
  implements OnModuleInit, OnModuleDestroy
{
  private timer?: NodeJS.Timeout;
  private running = false;
  private readonly logger = new Logger(WhatsappPrivateOpeningService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly cloud: WhatsappCloudService,
  ) {}
  onModuleInit() {
    this.timer = setInterval(
      () =>
        void this.tick().catch(() =>
          this.logger.warn(
            'Private opening check failed; no automatic send retry',
          ),
        ),
      30000,
    );
    this.timer.unref();
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
  private async employeePhone(phone: string) {
    return (
      await this.prisma.employee.findMany({ select: { phone: true } })
    ).some((e) => normalizePhone(e.phone) === phone);
  }
  async tick() {
    if (!enabled() || this.running) return;
    this.running = true;
    try {
      const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
      if (!phoneNumberId) return;
      const active = await this.prisma.whatsappPrivateOpening.findFirst({
        where: {
          phoneNumberId,
          status: {
            in: [
              'WAITING_APPROVAL',
              'OPENING_SENDING',
              'WAITING_CLICK',
              'REPLY_SENDING',
            ],
          },
        },
        select: { id: true },
      });
      if (!active) return;
      await this.prisma.whatsappPrivateOpening.updateMany({
        where: {
          phoneNumberId,
          status: { in: ['WAITING_APPROVAL', 'WAITING_CLICK'] },
          expiresAt: { lte: new Date() },
        },
        data: { status: 'EXPIRED' },
      });
      const stale = await this.prisma.whatsappPrivateOpening.findMany({
        where: {
          phoneNumberId,
          status: { in: ['OPENING_SENDING', 'REPLY_SENDING'] },
          updatedAt: { lt: new Date(Date.now() - 180000) },
        },
        take: 5,
      });
      for (const flow of stale)
        await this.prisma.$transaction(async (tx) => {
          const claim = await tx.whatsappPrivateOpening.updateMany({
            where: {
              id: flow.id,
              status: flow.status,
              updatedAt: flow.updatedAt,
            },
            data: { status: 'UNCERTAIN', error: 'SEND_UNCONFIRMED' },
          });
          const id =
            flow.status === 'OPENING_SENDING'
              ? flow.openingMessageId
              : flow.replyMessageId;
          if (claim.count && id)
            await tx.whatsappOfficeMessage.updateMany({
              where: { id, status: 'SENDING' },
              data: { status: 'UNCERTAIN', error: 'SEND_UNCONFIRMED' },
            });
        });
      const flow = await this.prisma.whatsappPrivateOpening.findFirst({
        where: {
          phoneNumberId,
          status: 'WAITING_APPROVAL',
          nextCheckAt: { lte: new Date() },
          expiresAt: { gt: new Date() },
        },
        orderBy: { createdAt: 'asc' },
      });
      if (!flow) return;
      const checked = await this.prisma.whatsappPrivateOpening.updateMany({
        where: {
          id: flow.id,
          status: 'WAITING_APPROVAL',
          nextCheckAt: { lte: new Date() },
        },
        data: { nextCheckAt: new Date(Date.now() + 120000) },
      });
      if (!checked.count) return;
      let status: string;
      try {
        status = await this.cloud.privateTemplateStatus(
          flow.templateName,
          flow.templateLanguage,
          flow.openingText,
        );
      } catch {
        await this.prisma.whatsappPrivateOpening.updateMany({
          where: { id: flow.id, status: 'WAITING_APPROVAL' },
          data: { error: 'TEMPLATE_STATUS_UNAVAILABLE' },
        });
        return;
      }
      if (
        ['REJECTED', 'DISABLED', 'PAUSED', 'CONTENT_MISMATCH'].includes(status)
      ) {
        await this.prisma.whatsappPrivateOpening.updateMany({
          where: { id: flow.id, status: 'WAITING_APPROVAL' },
          data: {
            status: status === 'REJECTED' ? 'REJECTED' : 'FAILED',
            error: status,
          },
        });
        return;
      }
      if (status !== 'APPROVED') return;
      const actor = await this.prisma.user.findFirst({
        where: {
          id: flow.createdByUserId,
          active: true,
          role: { in: ['ADMIN', 'OFFICE'] },
        },
        select: { id: true },
      });
      if (
        !actor ||
        (await this.employeePhone(flow.phone)) ||
        normalizePhone(flow.phone) !== flow.phone
      ) {
        await this.prisma.whatsappPrivateOpening.updateMany({
          where: { id: flow.id, status: 'WAITING_APPROVAL' },
          data: { status: 'FAILED', error: 'ACTOR_OR_RECIPIENT_UNAVAILABLE' },
        });
        return;
      }
      const openingId = randomUUID(),
        lease = randomUUID();
      const prepared = await this.prisma.$transaction(async (tx) => {
        await tx.whatsappCustomerChat.upsert({
          where: { phone: flow.phone },
          create: {
            phone: flow.phone,
            draft: emptyCustomerDraft(),
            paused: true,
            leaseUntil: new Date(0),
          },
          update: {},
        });
        const locked = await tx.whatsappCustomerChat.updateMany({
          where: { phone: flow.phone, leaseUntil: { lte: new Date() } },
          data: {
            paused: true,
            awaitingConfirmation: false,
            confirmationMessageId: null,
            leaseToken: lease,
            leaseUntil: new Date(Date.now() + 60000),
          },
        });
        if (!locked.count) return false;
        const claimed = await tx.whatsappPrivateOpening.updateMany({
          where: {
            id: flow.id,
            status: 'WAITING_APPROVAL',
            expiresAt: { gt: new Date() },
          },
          data: {
            status: 'OPENING_SENDING',
            openingMessageId: openingId,
            error: null,
          },
        });
        if (!claimed.count) {
          await tx.whatsappCustomerChat.updateMany({
            where: { phone: flow.phone, leaseToken: lease },
            data: { leaseToken: null, leaseUntil: new Date(0) },
          });
          return false;
        }
        await tx.whatsappInboundMessage.updateMany({
          where: {
            phone: flow.phone,
            phoneNumberId,
            replySentAt: null,
            replyKind: { in: ['CUSTOMER_TEXT', 'CUSTOMER_HANDOFF'] },
          },
          data: { replyText: null },
        });
        await tx.whatsappOfficeMessage.create({
          data: {
            id: openingId,
            phone: flow.phone,
            phoneNumberId,
            actorUserId: actor.id,
            actorName: flow.authorName,
            text: flow.openingText,
            status: 'SENDING',
          },
        });
        return true;
      });
      if (!prepared) return;
      try {
        let provider: string;
        try {
          provider = await this.cloud.sendPrivateOpening(
            flow.phone,
            flow.templateName,
            flow.templateLanguage,
            flow.buttonToken,
          );
        } catch (error) {
          await this.failed(flow.id, openingId, error);
          return;
        }
        await this.prisma.$transaction([
          this.prisma.whatsappOfficeMessage.update({
            where: { id: openingId },
            data: {
              status: 'SENT',
              providerMessageId: provider,
              sentAt: new Date(),
            },
          }),
          this.prisma.whatsappPrivateOpening.update({
            where: { id: flow.id },
            data: {
              status: 'WAITING_CLICK',
              openingProviderMessageId: provider,
              error: null,
            },
          }),
        ]);
      } finally {
        await this.release(flow.phone, lease);
      }
    } finally {
      this.running = false;
    }
  }
  private async release(phone: string, token: string) {
    await this.prisma.whatsappCustomerChat.updateMany({
      where: { phone, leaseToken: token },
      data: { leaseToken: null, leaseUntil: new Date(0) },
    });
  }
  private async failed(flowId: string, messageId: string, error: unknown) {
    const rejected = !!(
      error &&
      typeof error === 'object' &&
      'rejected' in error &&
      error.rejected === true
    );
    await this.prisma.$transaction([
      this.prisma.whatsappOfficeMessage.update({
        where: { id: messageId },
        data: {
          status: rejected ? 'FAILED' : 'UNCERTAIN',
          error: rejected ? 'META_REJECTED' : 'SEND_UNCONFIRMED',
        },
      }),
      this.prisma.whatsappPrivateOpening.update({
        where: { id: flowId },
        data: {
          status: rejected ? 'FAILED' : 'UNCERTAIN',
          error: rejected ? 'META_REJECTED' : 'SEND_UNCONFIRMED',
        },
      }),
    ]);
  }
  async process(message: WhatsappInboundMessage) {
    if (!enabled()) return false;
    const privateButton =
      ['button', 'interactive'].includes(message.type) &&
      message.selectionId?.startsWith('private_open:');
    const stop = message.type === 'text' && stops.has(normalized(message.text));
    if (!privateButton && !stop) return false;
    const flow = await this.prisma.whatsappPrivateOpening.findFirst({
      where: {
        phone: message.phone,
        phoneNumberId: message.phoneNumberId,
        ...(privateButton
          ? { buttonToken: message.selectionId! }
          : { status: { in: ['WAITING_APPROVAL', 'WAITING_CLICK'] } }),
      },
    });
    if (!flow) {
      if (!privateButton) return false;
      await this.prisma.whatsappInboundMessage.updateMany({
        where: { id: message.id, status: 'QUEUED' },
        data: {
          status: 'CUSTOMER_PROCESSED',
          error: 'PRIVATE_OPEN_INVALID',
          replyText: null,
        },
      });
      return true;
    }
    if (stop) {
      await this.prisma.$transaction([
        this.prisma.whatsappPrivateOpening.updateMany({
          where: {
            id: flow.id,
            status: { in: ['WAITING_APPROVAL', 'WAITING_CLICK'] },
          },
          data: { status: 'CANCELLED', error: null },
        }),
        this.prisma.whatsappInboundMessage.updateMany({
          where: { id: message.id, status: 'QUEUED' },
          data: { status: 'CUSTOMER_PROCESSED', replyText: null, error: null },
        }),
      ]);
      return true;
    }
    if (flow.status === 'OPENING_SENDING') return true;
    if (
      flow.status !== 'WAITING_CLICK' ||
      flow.expiresAt <= new Date() ||
      !flow.openingProviderMessageId ||
      message.contextMessageId !== flow.openingProviderMessageId ||
      Date.now() - message.sentAt.getTime() >= 24 * 3600000
    ) {
      await this.prisma.whatsappInboundMessage.updateMany({
        where: { id: message.id, status: 'QUEUED' },
        data: { status: 'CUSTOMER_PROCESSED', error: null, replyText: null },
      });
      return true;
    }
    const actor = await this.prisma.user.findFirst({
      where: {
        id: flow.createdByUserId,
        active: true,
        role: { in: ['ADMIN', 'OFFICE'] },
      },
      select: { id: true },
    });
    if (!actor || (await this.employeePhone(message.phone))) {
      await this.prisma.whatsappInboundMessage.updateMany({
        where: { id: message.id, status: 'QUEUED' },
        data: {
          status: 'CUSTOMER_PROCESSED',
          error: 'PRIVATE_OPEN_UNAVAILABLE',
          replyText: null,
        },
      });
      return true;
    }
    const replyId = randomUUID(),
      lease = randomUUID();
    const prepared = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.whatsappCustomerChat.updateMany({
        where: { phone: message.phone, leaseUntil: { lte: new Date() } },
        data: {
          paused: true,
          leaseToken: lease,
          leaseUntil: new Date(Date.now() + 60000),
        },
      });
      if (!locked.count) return false;
      const claim = await tx.whatsappPrivateOpening.updateMany({
        where: {
          id: flow.id,
          status: 'WAITING_CLICK',
          expiresAt: { gt: new Date() },
        },
        data: {
          status: 'REPLY_SENDING',
          replyMessageId: replyId,
          triggerMessageId: message.id,
          openedAt: message.sentAt,
          error: null,
        },
      });
      if (!claim.count) {
        await tx.whatsappInboundMessage.updateMany({
          where: { id: message.id, status: 'QUEUED' },
          data: { status: 'CUSTOMER_PROCESSED', replyText: null },
        });
        await tx.whatsappCustomerChat.updateMany({
          where: { phone: message.phone, leaseToken: lease },
          data: { leaseToken: null, leaseUntil: new Date(0) },
        });
        return false;
      }
      const inbound = await tx.whatsappInboundMessage.updateMany({
        where: { id: message.id, status: 'QUEUED' },
        data: { status: 'CUSTOMER_PROCESSED', replyText: null, error: null },
      });
      if (!inbound.count)
        throw new Error('Private opening inbound already claimed');
      await tx.whatsappOfficeMessage.create({
        data: {
          id: replyId,
          phone: message.phone,
          phoneNumberId: message.phoneNumberId,
          actorUserId: actor.id,
          actorName: flow.authorName,
          text: flow.bodyText,
          status: 'SENDING',
        },
      });
      return true;
    });
    if (!prepared) return true;
    try {
      let provider: string;
      try {
        provider = await this.cloud.sendOfficeText(
          message.phone,
          flow.bodyText,
        );
      } catch (error) {
        await this.failed(flow.id, replyId, error);
        return true;
      }
      await this.prisma.$transaction([
        this.prisma.whatsappOfficeMessage.update({
          where: { id: replyId },
          data: {
            status: 'SENT',
            providerMessageId: provider,
            sentAt: new Date(),
          },
        }),
        this.prisma.whatsappPrivateOpening.update({
          where: { id: flow.id },
          data: { status: 'SENT', error: null },
        }),
      ]);
      return true;
    } finally {
      await this.release(message.phone, lease);
    }
  }
}
