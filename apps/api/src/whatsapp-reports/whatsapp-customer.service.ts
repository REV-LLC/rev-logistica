import { WhatsappPrivateOpeningService } from './whatsapp-private-opening.service';
import { isUUID } from 'class-validator';
import {
  officeMessageSelect,
  presentOfficeMessage,
} from './whatsapp-office-message';
import { contactGreeting, sameBusinessDay } from './whatsapp-greeting';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Optional,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, WhatsappInboundMessage } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { normalizePhone, normalized } from './whatsapp-report.types';
import {
  customerDraftSchema,
  customerTurnReply,
  CustomerHistoryEntry,
  customerQuestion,
  customerSummary,
  emptyCustomerDraft,
  WhatsappCustomerAiService,
} from './whatsapp-customer-ai.service';

export const customerChannelEnabled = () =>
  process.env.WHATSAPP_CUSTOMERS_ENABLED === 'true';
const eligible = Prisma.sql`m."employeeId" IS NULL AND (m."status" LIKE 'CUSTOMER_%' OR (m."status" = 'REJECTED' AND m."error" = 'UNKNOWN_OR_AMBIGUOUS_EMPLOYEE'))`;
const publicInbox = Prisma.sql`NOT EXISTS (SELECT 1 FROM "WhatsappPrivateOpening" p WHERE p."phone"=m."phone")`;
const pendingReply =
  'Gracias. Tu solicitud quedó recibida para revisión de oficina. Aún no es una reserva: oficina confirmará disponibilidad, precio y entrega.';
@Injectable()
export class WhatsappCustomerService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: WhatsappCustomerAiService,
    @Optional()
    private readonly privateOpenings?: WhatsappPrivateOpeningService,
  ) {}

  private async employeePhones() {
    const employees = await this.prisma.employee.findMany({
      select: { phone: true },
    });
    return [
      ...new Set(
        employees
          .map((e) => normalizePhone(e.phone))
          .filter((p): p is string => !!p),
      ),
    ];
  }
  async updates(after?: string) {
    if (
      !customerChannelEnabled() ||
      process.env.WHATSAPP_REPORTS_ENABLED !== 'true'
    )
      return {
        enabled: false,
        messages: [],
        cursor: after ?? 'empty',
        pendingChats: 0,
        hasMore: false,
      };
    if (after && after !== 'empty' && !isUUID(after))
      throw new BadRequestException('Cursor inválido');
    const phoneNumberId =
      process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() || 'not-configured';
    const [employees, privateChats] = await Promise.all([
      this.employeePhones(),
      this.prisma.whatsappPrivateOpening.findMany({
        select: { phone: true },
        distinct: ['phone'],
      }),
    ]);
    const hiddenPhones = [
      ...new Set([...employees, ...privateChats.map((chat) => chat.phone)]),
    ];
    const base = {
      phoneNumberId,
      employeeId: null,
      ...(hiddenPhones.length ? { phone: { notIn: hiddenPhones } } : {}),
    };
    const exclusion = employees.length
      ? Prisma.sql`AND m."phone" NOT IN (${Prisma.join(employees)})`
      : Prisma.empty;
    const pending = await this.prisma.$queryRaw<{ count: number }[]>(
      Prisma.sql`SELECT COUNT(DISTINCT m."phone")::int AS count FROM "WhatsappInboundMessage" m LEFT JOIN "WhatsappCustomerChat" c ON c."phone"=m."phone" WHERE m."phoneNumberId"=${phoneNumberId} AND m."employeeId" IS NULL ${exclusion} AND ${publicInbox} AND (c."reviewedThrough" IS NULL OR m."createdAt">c."reviewedThrough")`,
    );
    if (!after) {
      const latest = await this.prisma.whatsappInboundMessage.findFirst({
        where: base,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true },
      });
      return {
        enabled: true,
        messages: [],
        cursor: latest?.id ?? 'empty',
        pendingChats: pending[0]?.count ?? 0,
        hasMore: false,
      };
    }
    const cursor =
      after === 'empty'
        ? null
        : await this.prisma.whatsappInboundMessage.findFirst({
            where: { id: after, phoneNumberId },
            select: { id: true, createdAt: true },
          });
    if (after !== 'empty' && !cursor)
      throw new ConflictException(
        'El punto de lectura ya no está disponible. Actualiza los avisos.',
      );
    const rows = await this.prisma.whatsappInboundMessage.findMany({
      where: {
        ...base,
        ...(cursor
          ? {
              OR: [
                { createdAt: { gt: cursor.createdAt } },
                { createdAt: cursor.createdAt, id: { gt: cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 51,
      select: { id: true, phone: true, type: true, createdAt: true },
    });
    const visible = rows.slice(0, 50),
      phones = [...new Set(visible.map((m) => m.phone))];
    const chats = phones.length
      ? await this.prisma.whatsappCustomerChat.findMany({
          where: { phone: { in: phones } },
          select: { phone: true, contactName: true, draft: true },
        })
      : [];
    const names = new Map(
      chats.map((c) => [
        c.phone,
        c.contactName ||
          (c.draft as { contactName?: string | null })?.contactName ||
          null,
      ]),
    );
    return {
      enabled: true,
      messages: visible.map((m) => ({
        ...m,
        contactName: names.get(m.phone)?.slice(0, 80) ?? null,
      })),
      cursor: visible.at(-1)?.id ?? after,
      pendingChats: pending[0]?.count ?? 0,
      hasMore: rows.length > 50,
    };
  }
  async assertCustomerPhone(phone: string) {
    if (
      normalizePhone(phone) !== phone ||
      (await this.employeePhones()).includes(phone) ||
      (await this.prisma.whatsappPrivateOpening.findFirst({
        where: { phone },
        select: { id: true },
      }))
    )
      throw new NotFoundException('Conversación no encontrada');
  }

  async canReply(phone: string, handoff = false) {
    if (
      !customerChannelEnabled() ||
      (await this.employeePhones()).includes(phone)
    )
      return false;
    const chat = await this.prisma.whatsappCustomerChat.findUnique({
      where: { phone },
    });
    return !!chat && (!chat.paused || handoff);
  }

  // Shares the signed, idempotent inbound queue and durable reply outbox with employee reports.
  // A phone lease serializes AI drafts and confirmations across replicas.
  async process(message: WhatsappInboundMessage) {
    if (
      !customerChannelEnabled() ||
      (await this.employeePhones()).includes(message.phone)
    )
      return false;
    if (await this.privateOpenings?.process(message)) return true;
    await this.prisma.whatsappCustomerChat.upsert({
      where: { phone: message.phone },
      create: {
        phone: message.phone,
        draft: emptyCustomerDraft(),
        leaseUntil: new Date(0),
      },
      update: {},
    });
    const token = randomUUID();
    const claimed = await this.prisma.$transaction(async (tx) => {
      const lease = await tx.whatsappCustomerChat.updateMany({
        where: { phone: message.phone, leaseUntil: { lte: new Date() } },
        data: { leaseToken: token, leaseUntil: new Date(Date.now() + 180000) },
      });
      if (!lease.count) return false;
      const first = await tx.whatsappInboundMessage.findFirst({
        where: {
          phone: message.phone,
          status: { in: ['QUEUED', 'PROCESSING'] },
        },
        orderBy: [{ sentAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      });
      if (first?.id !== message.id) {
        await tx.whatsappCustomerChat.update({
          where: { phone: message.phone },
          data: { leaseToken: null, leaseUntil: new Date(0) },
        });
        return false;
      }
      const claim = await tx.whatsappInboundMessage.updateMany({
        where: { id: message.id, status: 'QUEUED' },
        data: { status: 'PROCESSING', attempts: { increment: 1 } },
      });
      if (!claim.count)
        await tx.whatsappCustomerChat.update({
          where: { phone: message.phone },
          data: { leaseToken: null, leaseUntil: new Date(0) },
        });
      return claim.count > 0;
    });
    if (!claimed) return true;
    try {
      const chat = await this.prisma.whatsappCustomerChat.findUniqueOrThrow({
        where: { phone: message.phone },
        include: {
          customer: { select: { id: true, name: true, active: true } },
        },
      });
      let draft = customerDraftSchema
        .catch(emptyCustomerDraft())
        .parse({ contactName: null, ...(chat.draft as object) });
      const stale =
        !chat.lastCustomerAt ||
        chat.lastCustomerAt.getTime() < message.sentAt.getTime() - 23 * 3600000;
      if (stale) draft = emptyCustomerDraft();
      if (!draft.items.length) {
        draft.contactName ??= chat.contactName;
        draft.customer ??= chat.customer?.active ? chat.customer.name : null;
      }
      let awaitingConfirmation =
        stale || ['audio', 'document'].includes(message.type)
          ? false
          : chat.awaitingConfirmation;
      let paused = chat.paused;
      let reply: string | null = null;
      let handoff = false;
      let submit = false;
      let preserveConfirmation = false;
      const command = ['audio', 'document'].includes(message.type)
        ? ''
        : normalized(message.text);
      const expired = message.sentAt.getTime() < Date.now() - 23 * 3600000;
      if (!paused && !expired) {
        if (
          ['asesor', 'oficina', 'humano', 'hablar con asesor'].includes(command)
        ) {
          paused = true;
          handoff = true;
          reply =
            'Dejé tu conversación para revisión de oficina. El asistente queda en pausa. Puedes escribir aquí los detalles de tu solicitud.';
        } else if (['cancelar', 'cancelar pedido'].includes(command)) {
          draft = emptyCustomerDraft();
          awaitingConfirmation = false;
          reply =
            'Descarté el borrador actual. Las solicitudes que ya enviaste siguen pendientes de revisión. ¿Qué equipo necesitas?';
        } else if (
          awaitingConfirmation &&
          [
            'si',
            'si confirmar',
            'confirmar',
            'si correcto',
            'correcto',
          ].includes(command)
        ) {
          const incomplete = customerQuestion(draft);
          if (incomplete) {
            awaitingConfirmation = false;
            reply = incomplete;
          } else {
            const summarySent = chat.confirmationMessageId
              ? await this.prisma.whatsappInboundMessage.findFirst({
                  where: {
                    id: chat.confirmationMessageId,
                    phone: message.phone,
                    replySentAt: { not: null },
                  },
                })
              : null;
            submit = !!summarySent;
            reply = submit ? pendingReply : customerSummary(draft);
          }
        } else if (['audio', 'document'].includes(message.type)) {
          awaitingConfirmation = false;
          reply =
            message.type === 'document'
              ? message.mediaId
                ? 'Recibí tu documento y quedó pendiente de revisión por oficina. Si quieres completar el pedido con el asistente, escribe los datos también por texto.'
                : 'El documento llegó sin un archivo disponible. Envíalo de nuevo para que oficina pueda revisarlo.'
              : message.mediaId
                ? 'Recibí tu audio y quedó pendiente de escuchar por oficina. Si quieres completar el pedido con el asistente, envía los datos también por escrito.'
                : 'El audio llegó sin un archivo disponible. Envíalo de nuevo o escribe los datos del pedido para que oficina pueda revisarlos.';
        } else if (message.type !== 'text' && !message.text.trim()) {
          reply =
            'Recibí tu mensaje. Para completar el pedido, escribe los datos por texto. Los audios y documentos aún necesitan revisión de oficina.\n' +
            (awaitingConfirmation
              ? customerSummary(draft)
              : customerQuestion(draft));
        } else {
          try {
            const history = await this.conversationHistory(message);
            const turn = await this.ai.extract(
              message.text,
              draft,
              message.sentAt,
              history,
            );
            const response = customerTurnReply(turn, history, draft);
            draft = response.draft;
            awaitingConfirmation = response.awaitingConfirmation;
            reply = response.reply;
            preserveConfirmation = response.summaryRepeated === true;
          } catch {
            paused = true;
            handoff = true;
            reply =
              'Tu mensaje quedó guardado para revisión de oficina. El asistente no pudo completar el pedido y queda en pausa; puedes dejar aquí los detalles por escrito.';
          }
        }
      }
      if (
        reply &&
        (stale ||
          !chat.lastCustomerAt ||
          !sameBusinessDay(chat.lastCustomerAt, new Date()))
      )
        reply = `${contactGreeting(draft.contactName || chat.contactName)}\n${reply}`;
      await this.prisma.$transaction(async (tx) => {
        const owns = await tx.whatsappCustomerChat.updateMany({
          where: {
            phone: message.phone,
            leaseToken: token,
            leaseUntil: { gt: new Date() },
          },
          data: { leaseUntil: new Date(Date.now() + 15000) },
        });
        if (!owns.count) throw new Error('Customer lease lost');
        if (submit)
          await tx.whatsappCustomerRequest.create({
            data: {
              phone: message.phone,
              sourceMessageId: message.id,
              details: {
                ...draft,
                requestedAt: message.sentAt.toISOString(),
                timezone: 'America/Bogota',
              },
            },
          });
        await tx.whatsappCustomerChat.update({
          where: { phone: message.phone },
          data: {
            draft: submit ? emptyCustomerDraft() : draft,
            awaitingConfirmation: submit ? false : awaitingConfirmation,
            paused,
            lastCustomerAt: message.sentAt,
            confirmationMessageId:
              !submit && awaitingConfirmation && reply
                ? preserveConfirmation
                  ? chat.confirmationMessageId
                  : message.id
                : null,
            leaseToken: null,
            leaseUntil: new Date(0),
          },
        });
        await tx.whatsappInboundMessage.update({
          where: { id: message.id },
          data: {
            status: 'CUSTOMER_PROCESSED',
            replyText: reply,
            replyKind: handoff ? 'CUSTOMER_HANDOFF' : 'CUSTOMER_TEXT',
            error: null,
          },
        });
      });
    } catch {
      await this.prisma.$transaction(async (tx) => {
        const owns = await tx.whatsappCustomerChat.updateMany({
          where: { phone: message.phone, leaseToken: token },
          data: { leaseToken: null, leaseUntil: new Date(0), paused: true },
        });
        if (owns.count)
          await tx.whatsappInboundMessage.update({
            where: { id: message.id },
            data: {
              status: 'CUSTOMER_FAILED',
              error: 'CUSTOMER_REVIEW_REQUIRED',
              replyText: null,
            },
          });
      });
    }
    return true;
  }

  private async conversationHistory(
    message: WhatsappInboundMessage,
  ): Promise<CustomerHistoryEntry[]> {
    const since = new Date(message.createdAt.getTime() - 7 * 24 * 3600000);
    const [inbound, office, privateFlows] = await Promise.all([
      this.prisma.whatsappInboundMessage.findMany({
        where: {
          phone: message.phone,
          phoneNumberId: message.phoneNumberId,
          id: { not: message.id },
          createdAt: { gte: since, lte: message.createdAt },
          status: { startsWith: 'CUSTOMER_' },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 16,
        select: {
          id: true,
          text: true,
          createdAt: true,
          replyText: true,
          replySentAt: true,
        },
      }),
      this.prisma.whatsappOfficeMessage.findMany({
        where: {
          phone: message.phone,
          phoneNumberId: message.phoneNumberId,
          createdAt: { gte: since, lte: message.createdAt },
          status: { in: ['SENT', 'DELIVERED', 'READ'] },
          sentAt: { not: null },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 8,
        select: { id: true, text: true, sentAt: true, createdAt: true },
      }),
      this.prisma.whatsappPrivateOpening.findMany({
        where: { phone: message.phone, phoneNumberId: message.phoneNumberId },
        select: {
          openingMessageId: true,
          replyMessageId: true,
          triggerMessageId: true,
        },
      }),
    ]);
    const privateIds = new Set(
      privateFlows
        .flatMap((flow) => [
          flow.openingMessageId,
          flow.replyMessageId,
          flow.triggerMessageId,
        ])
        .filter(Boolean),
    );
    const history: CustomerHistoryEntry[] = [];
    for (const row of inbound) {
      if (privateIds.has(row.id)) continue;
      if (row.text)
        history.push({
          id: row.id,
          role: 'CUSTOMER',
          text: row.text,
          at: row.createdAt.toISOString(),
        });
      if (row.replyText && row.replySentAt)
        history.push({
          id: row.id + ':reply',
          role: 'BOT',
          text: row.replyText,
          at: row.replySentAt.toISOString(),
        });
    }
    for (const row of office.filter((entry) => !privateIds.has(entry.id)))
      history.push({
        id: row.id,
        role: 'OFFICE',
        text: row.text,
        at: row.createdAt.toISOString(),
      });
    return history.sort((a, b) => a.at.localeCompare(b.at)).slice(-40);
  }

  private async customerNames() {
    const rows = await this.prisma.customer.findMany({
      where: { active: true },
      select: {
        name: true,
        phone: true,
        documentsPhone: true,
        billingPhone: true,
        billingAlternatePhone: true,
        contactDirectory: true,
      },
    });
    const names = new Map<string, Set<string>>();
    for (const c of rows) {
      const contacts = Array.isArray(c.contactDirectory)
        ? c.contactDirectory
        : [];
      const phones = [
        c.phone,
        c.documentsPhone,
        c.billingPhone,
        c.billingAlternatePhone,
        ...contacts.map((v) =>
          typeof v === 'object' && v && 'phone' in v ? String(v.phone) : null,
        ),
      ];
      for (const value of phones) {
        const phone = normalizePhone(value);
        if (!phone) continue;
        const set = names.get(phone) ?? new Set<string>();
        set.add(c.name);
        names.set(phone, set);
      }
    }
    return names;
  }
  async list(search = '', status = 'all', page = 0) {
    if (
      !Number.isInteger(page) ||
      page < 0 ||
      page > 10000 ||
      ![
        'all',
        'pending',
        'reviewed',
        'paused',
        'requests',
        'unlinked',
      ].includes(status)
    )
      throw new BadRequestException('Filtro inválido');
    const [employees, names] = await Promise.all([
      this.employeePhones(),
      this.customerNames(),
    ]);
    const matching = [...names.entries()]
      .filter(([, ns]) =>
        [...ns].some((n) => normalized(n).includes(normalized(search))),
      )
      .map(([p]) => p);
    const exclusion = employees.length
      ? Prisma.sql`AND m."phone" NOT IN (${Prisma.join(employees)})`
      : Prisma.empty;
    const pattern = `%${search.trim().replace(/[\\%_]/g, '')}%`;
    const searchClause = search.trim()
      ? Prisma.sql`AND (
          m."phone" LIKE ${`%${search.replace(/[^0-9]/g, '') || 'no-phone'}%`}
          ${matching.length ? Prisma.sql`OR m."phone" IN (${Prisma.join(matching)})` : Prisma.empty}
          OR EXISTS (SELECT 1 FROM "WhatsappCustomerChat" s LEFT JOIN "Customer" sc ON sc."id"=s."customerId" WHERE s."phone"=m."phone" AND concat_ws(' ',s."contactName",s."draft"->>'contactName',s."draft"->>'customer',s."draft"->>'worksite',sc."name") ILIKE ${pattern})
          OR EXISTS (SELECT 1 FROM "WhatsappCustomerRequest" q WHERE q."phone"=m."phone" AND concat_ws(' ',q."details"->>'contactName',q."details"->>'customer',q."details"->>'worksite',q."linkedContactName",q."linkedCustomerName",q."linkedWorksiteName") ILIKE ${pattern})
        )`
      : Prisma.empty;
    const filter =
      status === 'pending'
        ? Prisma.sql`WHERE c."reviewedThrough" IS NULL OR c."reviewedThrough" < g.latest`
        : status === 'reviewed'
          ? Prisma.sql`WHERE c."reviewedThrough" >= g.latest`
          : status === 'paused'
            ? Prisma.sql`WHERE c."paused" = true`
            : status === 'requests'
              ? Prisma.sql`WHERE EXISTS(SELECT 1 FROM "WhatsappCustomerRequest" f WHERE f."phone"=g."phone")`
              : status === 'unlinked'
                ? Prisma.sql`WHERE c."contactName" IS NULL OR c."customerId" IS NULL`
                : Prisma.empty;
    const rows = await this.prisma.$queryRaw<
      Array<{
        phone: string;
        latest: Date;
        count: bigint;
        reviewedThrough: Date | null;
        paused: boolean | null;
        text: string | null;
        registeredContactName: string | null;
        linkedCustomerName: string | null;
        declared: Prisma.JsonValue | null;
        requestCount: number;
      }>
    >(Prisma.sql`
      WITH g AS (SELECT m."phone", MAX(m."createdAt") AS latest, COUNT(*) AS count FROM "WhatsappInboundMessage" m WHERE ${eligible} AND ${publicInbox} ${exclusion} ${searchClause} GROUP BY m."phone")
      SELECT g.*, c."reviewedThrough", c."paused",c."contactName" AS "registeredContactName",lc."name" AS "linkedCustomerName",
        CASE WHEN COALESCE(jsonb_array_length(c."draft"->'items'),0)>0 THEN c."draft" ELSE latest_request."details" END AS declared,
        (SELECT COUNT(*)::int FROM "WhatsappCustomerRequest" q WHERE q."phone"=g."phone") AS "requestCount",
        (SELECT x."text" FROM "WhatsappInboundMessage" x WHERE x."phone"=g."phone" AND x."employeeId" IS NULL ORDER BY x."createdAt" DESC, x."id" DESC LIMIT 1) AS text
      FROM g LEFT JOIN "WhatsappCustomerChat" c ON c."phone"=g."phone"
        LEFT JOIN "Customer" lc ON lc."id"=c."customerId"
        LEFT JOIN LATERAL (SELECT q."details" FROM "WhatsappCustomerRequest" q WHERE q."phone"=g."phone" ORDER BY q."createdAt" DESC,q."id" DESC LIMIT 1) latest_request ON true
      ${filter} ORDER BY g.latest DESC, g."phone" ASC LIMIT 51 OFFSET ${page * 50}`);
    return {
      enabled: customerChannelEnabled(),
      profilesEnabled: true,
      nextPage: rows.length > 50 ? page + 1 : null,
      chats: rows.slice(0, 50).map((r) => {
        const d = (
          r.declared &&
          typeof r.declared === 'object' &&
          !Array.isArray(r.declared)
            ? r.declared
            : {}
        ) as Record<string, unknown>;
        const text = (v: unknown) => (typeof v === 'string' ? v : null);
        return {
          phone: r.phone,
          customers: [
            ...new Set([
              ...(names.get(r.phone) ?? []),
              ...(r.linkedCustomerName ? [r.linkedCustomerName] : []),
            ]),
          ],
          latest: r.latest,
          count: Number(r.count),
          pending: !r.reviewedThrough || r.reviewedThrough < r.latest,
          paused: !!r.paused,
          preview: r.text || 'Mensaje adjunto',
          contactName: text(d.contactName) || r.registeredContactName,
          declaredCustomer: text(d.customer),
          declaredWorksite: text(d.worksite),
          registered: !!r.registeredContactName && !!r.linkedCustomerName,
          requestCount: r.requestCount,
          itemSummary: Array.isArray(d.items)
            ? d.items
                .slice(0, 3)
                .map(
                  (item: any) =>
                    `${typeof item?.quantity === 'number' ? item.quantity + ' × ' : ''}${text(item?.equipment) || ''}`,
                )
                .join(' · ')
            : '',
        };
      }),
    };
  }
  async detail(phone: string, before?: string) {
    await this.assertCustomerPhone(phone);
    const beforeRow = before
      ? await this.prisma.whatsappInboundMessage.findFirst({
          where: { id: before, phone, employeeId: null },
        })
      : null;
    if (before && !beforeRow) throw new BadRequestException('Página inválida');
    const [chat, messages, requests, officeRows, latestInbound] =
      await Promise.all([
        this.prisma.whatsappCustomerChat.findUnique({
          where: { phone },
          include: {
            customer: { select: { id: true, name: true, active: true } },
            customerWorksite: {
              select: {
                id: true,
                active: true,
                worksite: { select: { name: true, active: true } },
              },
            },
          },
        }),
        this.prisma.whatsappInboundMessage.findMany({
          where: {
            phone,
            employeeId: null,
            ...(beforeRow
              ? {
                  OR: [
                    { createdAt: { lt: beforeRow.createdAt } },
                    {
                      createdAt: beforeRow.createdAt,
                      id: { lt: beforeRow.id },
                    },
                  ],
                }
              : {}),
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 101,
          select: {
            id: true,
            text: true,
            type: true,
            sentAt: true,
            createdAt: true,
            replyText: true,
            replySentAt: true,
            error: true,
            mediaId: true,
            mediaFilename: true,
          },
        }),
        this.prisma.whatsappCustomerRequest.findMany({
          where: { phone },
          orderBy: { createdAt: 'desc' },
          take: 30,
        }),
        this.prisma.whatsappOfficeMessage.findMany({
          where: { phone },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 51,
          select: officeMessageSelect,
        }),
        this.prisma.whatsappInboundMessage.findFirst({
          where: {
            phone,
            employeeId: null,
            phoneNumberId:
              process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() || 'not-configured',
            sentAt: { lte: new Date() },
          },
          orderBy: { sentAt: 'desc' },
          select: { sentAt: true },
        }),
      ]);
    if (!messages.length && !chat)
      throw new NotFoundException('Conversación no encontrada');
    const visible = messages.slice(0, 100);
    const names = await this.customerNames();
    return {
      phone,
      customers: [
        ...new Set([
          ...(names.get(phone) ?? []),
          ...(chat?.customer?.name ? [chat.customer.name] : []),
        ]),
      ],
      draft: { ...emptyCustomerDraft(), ...((chat?.draft as object) ?? {}) },
      profile: {
        contactName: chat?.contactName ?? null,
        customer: chat?.customer ?? null,
        customerWorksite: chat?.customerWorksite ?? null,
        version: chat?.profileVersion ?? 0,
        updatedAt: chat?.profileUpdatedAt ?? null,
      },
      paused: !!chat?.paused,
      notes: chat?.notes ?? '',
      reviewedThrough: chat?.reviewedThrough ?? null,
      latest: before ? null : (visible[0]?.createdAt ?? null),
      messages: visible.reverse().map(({ mediaId, ...m }) => ({
        ...m,
        audioAvailable: m.type === 'audio' && !!mediaId,
        documentAvailable: m.type === 'document' && !!mediaId,
      })),
      before: messages.length > 100 ? visible[0].id : null,
      requests,
      officeMessages: officeRows
        .slice(0, 50)
        .reverse()
        .map(presentOfficeMessage),
      officeBefore: officeRows.length > 50 ? officeRows[49].id : null,
      replyWindowEndsAt: latestInbound
        ? new Date(latestInbound.sentAt.getTime() + 24 * 3600000).toISOString()
        : null,
      officeRepliesEnabled:
        customerChannelEnabled() &&
        process.env.WHATSAPP_REPORTS_ENABLED === 'true',
    };
  }
  async review(
    phone: string,
    body: { notes: string; paused: boolean; reviewedThrough?: string },
    userId: string,
  ) {
    await this.assertCustomerPhone(phone);
    const latest = await this.prisma.whatsappInboundMessage.findFirst({
      where: { phone, employeeId: null },
      orderBy: { createdAt: 'desc' },
    });
    if (!latest) throw new NotFoundException('Conversación no encontrada');
    const reviewedThrough = body.reviewedThrough
      ? new Date(body.reviewedThrough)
      : undefined;
    if (
      reviewedThrough &&
      (!Number.isFinite(reviewedThrough.getTime()) ||
        reviewedThrough > latest.createdAt)
    )
      throw new BadRequestException('Fecha inválida');
    return this.prisma.$transaction(async (tx) => {
      // Do not overwrite a draft while a worker holds its lease.
      await tx.whatsappCustomerChat.upsert({
        where: { phone },
        create: { phone, draft: emptyCustomerDraft(), leaseUntil: new Date(0) },
        update: {},
      });
      const result = await tx.whatsappCustomerChat.updateMany({
        where: { phone, leaseUntil: { lte: new Date() } },
        data: {
          notes: body.notes,
          paused: body.paused,
          ...(reviewedThrough ? { reviewedThrough, reviewedBy: userId } : {}),
        },
      });
      if (!result.count)
        throw new ConflictException(
          'El bot está procesando un mensaje. Intenta de nuevo.',
        );
      if (body.paused)
        await tx.whatsappInboundMessage.updateMany({
          where: {
            phone,
            replyKind: { in: ['CUSTOMER_TEXT', 'CUSTOMER_HANDOFF'] },
            replySentAt: null,
          },
          data: { replyText: null },
        });
      return { ok: true };
    });
  }
}
