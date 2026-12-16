import { queueExpiredGuideMovement } from '../pending/guide-movement-outbox';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  DocumentPdfSnapshotService,
  type StagedDocumentPdf,
} from '../documents/document-pdf-snapshot.service';
import { isSerializationConflict } from '../documents/document-transaction-conflict';
import { WorksiteTransferPlanner } from './worksite-transfer-planner.service';
import {
  loadTransferSources,
  transferLotView,
  transferSiteSelect,
} from './worksite-transfer-sources';
import {
  dispatchTransferSchema,
  receiveTransferSchema,
  confirmTransferSchema,
  parseTransfer,
  transferHash,
  jsonValue,
  TransferSimulation,
  type TransferPlan,
  transferCode,
} from './worksite-transfer.contract';
@Injectable()
export class WorksiteTransfersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly planner: WorksiteTransferPlanner,
    private readonly pdf: DocumentPdfSnapshotService,
  ) {}
  private async actor(id: string, tx: Prisma.TransactionClient = this.prisma) {
    const user = await tx.user.findUnique({
      where: { id },
      select: {
        id: true,
        email: true,
        active: true,
        role: true,
        employee: { select: { name: true, lastName: true } },
      },
    });
    if (
      !user?.active ||
      !([Role.ADMIN, Role.OFFICE] as Role[]).includes(user.role)
    )
      throw new ForbiddenException(
        'Solo usuarios activos de administración u oficina pueden trasladar equipos.',
      );
    return {
      id: user.id,
      label: user.employee
        ? `${user.employee.name} ${user.employee.lastName}`.trim()
        : user.email,
    };
  }
  async context(siteId: string, userId: string) {
    await this.actor(userId);
    return this.prisma.$transaction(
      async (tx) => {
        const site = await tx.customerWorksite.findUnique({
          where: { id: siteId },
          select: transferSiteSelect,
        });
        if (!site) throw new NotFoundException('No se encontró la obra.');
        const [destinations, sources, history] = await Promise.all([
          tx.customerWorksite.findMany({
            where: { customerId: site.customerId, id: { not: site.id } },
            select: transferSiteSelect,
            orderBy: { worksite: { name: 'asc' } },
            take: 5001,
          }),
          loadTransferSources(tx, site.id),
          tx.worksiteTransfer.findMany({
            where: {
              status: { not: 'DRAFT' },
              OR: [{ originSiteId: site.id }, { destinationSiteId: site.id }],
            },
            include: {
              originSite: { select: transferSiteSelect },
              destinationSite: { select: transferSiteSelect },
              lines: true,
              outboundDocument: {
                select: {
                  id: true,
                  consecutive: true,
                  files: {
                    where: { fileType: 'GENERATED_DOCUMENT_PDF' },
                    select: { id: true },
                  },
                },
              },
              inboundDocument: {
                select: {
                  id: true,
                  consecutive: true,
                  files: {
                    where: { fileType: 'GENERATED_DOCUMENT_PDF' },
                    select: { id: true },
                  },
                },
              },
            },
            orderBy: { createdAt: 'desc' },
            take: 100,
          }),
        ]);
        if (destinations.length > 5000)
          throw new BadRequestException(
            'El catálogo de obras requiere búsqueda por lotes.',
          );
        return {
          enabled: true,
          site,
          destinations,
          lots: sources.lots
            .filter((l) => l.remaining.gt(0))
            .map(transferLotView),
          issues: sources.issues,
          history: history.map((t) => ({ ...t, code: transferCode(t.number) })),
        };
      },
      { isolationLevel: 'RepeatableRead', timeout: 30000 },
    );
  }
  private envelope(record: any) {
    return {
      id: record.id,
      transferId: record.transferId,
      status: record.status,
      fingerprint: record.fingerprint,
      expiresAt: record.expiresAt,
      confirmedAt: record.confirmedAt,
      appliedAt: record.appliedAt,
      preview: record.preview,
      result: record.result,
      phase: record.phase,
    };
  }
  async get(id: string, userId: string) {
    await this.actor(userId);
    const record = await this.prisma.worksiteTransferCommand.findUnique({
      where: { id },
    });
    if (!record) throw new NotFoundException('No se encontró la propuesta.');
    if (record.createdBy !== userId && record.status !== 'APPLIED')
      throw new ForbiddenException('La propuesta pertenece a otro usuario.');
    return this.envelope(record);
  }
  private async transaction<T>(
    run: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.prisma.$transaction(run, {
          isolationLevel: 'Serializable',
          timeout: 60000,
          maxWait: 15000,
        });
      } catch (error) {
        if (!isSerializationConflict(error)) throw error;
        if (attempt >= 2)
          throw new ConflictException(
            'El historial está cambiando. Genera nuevamente la vista previa.',
          );
      }
    }
  }
  private async simulation(id: string): Promise<TransferPlan> {
    try {
      await this.transaction(async (tx) => {
        const plan = await this.planner.plan(tx, id);
        throw new TransferSimulation(plan);
      });
    } catch (error) {
      if (error instanceof TransferSimulation) return error.plan;
      throw error;
    }
    throw new Error('No preview');
  }
  async preview(body: unknown, userId: string, transferId?: string) {
    const actor = await this.actor(userId);
    const request = transferId
      ? parseTransfer(receiveTransferSchema, body)
      : parseTransfer(dispatchTransferSchema, body);
    const phase = transferId ? 'RECEIVE' : 'DISPATCH';
    const payloadHash = transferHash({
      request,
      transferId: transferId ?? null,
      phase,
    });
    let record = await this.prisma.worksiteTransferCommand.findUnique({
      where: {
        createdBy_requestId: {
          createdBy: userId,
          requestId: request.requestId,
        },
      },
    });
    if (record && record.payloadHash !== payloadHash)
      throw new ConflictException(
        'Este identificador ya se usó para otra propuesta.',
      );
    if (!record) {
      try {
        record = await this.prisma.$transaction(async (tx) => {
          let id = transferId;
          if (id) {
            const t = await tx.worksiteTransfer.findUnique({ where: { id } });
            if (!t || t.mode !== 'PHYSICAL' || t.status !== 'IN_TRANSIT')
              throw new ConflictException(
                'El traslado no está pendiente de llegada.',
              );
          } else {
            const r = request as any;
            const t = await tx.worksiteTransfer.create({
              data: {
                mode: r.mode,
                originSiteId: r.originSiteId,
                destinationSiteId: r.destinationSiteId,
                reason: r.reason,
                createdBy: userId,
                actorLabel: actor.label,
              },
            });
            id = t.id;
          }
          return tx.worksiteTransferCommand.create({
            data: {
              transferId: id!,
              phase,
              requestId: request.requestId,
              createdBy: userId,
              actorLabel: actor.label,
              reason: request.reason,
              request: jsonValue(request) as Prisma.InputJsonValue,
              payloadHash,
              expiresAt: new Date(Date.now() + 1800000),
            },
          });
        });
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        )
          return this.preview(body, userId, transferId);
        throw error;
      }
    }
    if (record.status === 'PREPARING') {
      const plan = await this.simulation(record.id);
      await this.prisma.worksiteTransferCommand.updateMany({
        where: { id: record.id, status: 'PREPARING' },
        data: {
          fingerprint: plan.fingerprint,
          preview: jsonValue(plan.preview) as Prisma.InputJsonValue,
          status: plan.preview.blockers.length ? 'BLOCKED' : 'PREVIEW',
        },
      });
      record = await this.prisma.worksiteTransferCommand.findUniqueOrThrow({
        where: { id: record.id },
      });
    }
    return this.envelope(record);
  }
  private validate(
    record: any,
    userId: string,
    fingerprint: string,
    ack: boolean,
  ) {
    if (record.createdBy !== userId)
      throw new ForbiddenException(
        'Solo quien revisó la propuesta puede confirmarla.',
      );
    if (record.fingerprint !== fingerprint)
      throw new ConflictException('La vista previa no coincide. Genera otra.');
    if (record.status === 'APPLIED') return;
    if (
      record.status !== 'PREVIEW' ||
      (!record.confirmedAt && record.expiresAt.getTime() <= Date.now())
    )
      throw new ConflictException(
        'La propuesta está bloqueada o vencida. Genera otra vista previa.',
      );
    if (record.preview?.annexes?.some((a: any) => a.invoiceNumber) && !ack)
      throw new BadRequestException(
        'Confirma expresamente la revisión de los anexos facturados. La factura externa no cambia.',
      );
  }
  async confirm(id: string, body: unknown, userId: string) {
    await this.actor(userId);
    const { fingerprint, acknowledgeInvoicedAnnexes: ack } = parseTransfer(
      confirmTransferSchema,
      body,
    );
    const record = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT id FROM "WorksiteTransferCommand" WHERE id=${id} FOR UPDATE`,
      );
      const r = await tx.worksiteTransferCommand.findUniqueOrThrow({
        where: { id },
      });
      this.validate(r, userId, fingerprint, ack);
      return r.status === 'APPLIED' || r.confirmedAt
        ? r
        : tx.worksiteTransferCommand.update({
            where: { id },
            data: { confirmedAt: new Date() },
          });
    });
    if (record.status === 'APPLIED') return record.result;
    let candidate: TransferPlan;
    try {
      candidate = await this.simulation(id);
    } catch (error) {
      const winner = await this.prisma.worksiteTransferCommand.findUnique({
        where: { id },
      });
      if (winner?.status === 'APPLIED') return winner.result;
      throw error;
    }
    if (candidate.fingerprint !== fingerprint) {
      const winner = await this.prisma.worksiteTransferCommand.findUnique({
        where: { id },
      });
      if (winner?.status === 'APPLIED') return winner.result;
      throw new ConflictException(
        'Cambió el inventario, las condiciones o los anexos. Genera otra vista previa.',
      );
    }
    let staged: StagedDocumentPdf[];
    try {
      staged = await Promise.all(
        candidate.pdfDocuments.map((document) =>
          this.pdf.stageTransfer(document, id, userId),
        ),
      );
      await this.prisma.worksiteTransferCommand.updateMany({
        where: { id, status: 'PREVIEW' },
        data: { stagedPdf: jsonValue(staged) as Prisma.InputJsonValue },
      });
    } catch (error) {
      const winner = await this.prisma.worksiteTransferCommand.findUnique({
        where: { id },
      });
      if (winner?.status === 'APPLIED') return winner.result;
      if (error instanceof ConflictException) throw error;
      throw new ServiceUnavailableException(
        'No se pudo preparar el PDF. No cambió el inventario ni los anexos. Reintenta esta misma propuesta.',
      );
    }
    return this.transaction(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT id FROM "WorksiteTransferCommand" WHERE id=${id} FOR UPDATE`,
      );
      const r = await tx.worksiteTransferCommand.findUniqueOrThrow({
        where: { id },
      });
      this.validate(r, userId, fingerprint, ack);
      if (r.status === 'APPLIED') return r.result;
      await tx.$queryRaw(
        Prisma.sql`SELECT id FROM "User" WHERE id=${userId} FOR SHARE`,
      );
      await this.actor(userId, tx);
      const plan = await this.planner.plan(tx, id);
      if (plan.fingerprint !== fingerprint)
        throw new ConflictException(
          'Los datos cambiaron mientras se preparaba el PDF. Genera otra vista previa.',
        );
      const pdfs: Array<{ id: string; documentId?: string | null }> = [];
      for (const file of staged)
        pdfs.push(await this.pdf.publishTransfer(tx, file, id, userId));
      if (plan.preview.mode === 'PHYSICAL') {
        // A later receipt does not post the outbound movement a second time.
        for (const document of plan.preview.documents) {
          if (r.phase === 'RECEIVE' && document.kind !== 'REMISSION') continue;
          await queueExpiredGuideMovement(tx, document.id, userId);
        }
      }
      await tx.inventoryCorrectionEpoch.upsert({
        where: { id: 'global' },
        create: { id: 'global', version: 1 },
        update: { version: { increment: 1 } },
      });
      await tx.inventoryCorrectionEpoch.upsert({
        where: { id: 'history' },
        create: { id: 'history', version: 1 },
        update: { version: { increment: 1 } },
      });
      const result = jsonValue({
        id,
        transferId: r.transferId,
        status: 'APPLIED',
        phase: r.phase,
        code: plan.preview.code,
        documents: plan.preview.documents,
        pdfs,
        annexes: plan.preview.annexes,
      });
      await tx.worksiteTransferCommand.update({
        where: { id },
        data: {
          status: 'APPLIED',
          appliedAt: new Date(),
          result: result as Prisma.InputJsonValue,
          beforeState: jsonValue(plan.beforeState) as Prisma.InputJsonValue,
          afterState: jsonValue(plan.afterState) as Prisma.InputJsonValue,
        },
      });
      return result;
    });
  }
}
