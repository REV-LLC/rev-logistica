import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { InventoryService } from '../inventory/inventory.service';
import {
  DocumentPdfSnapshotService,
  type CorrectionStagedPdf,
} from './document-pdf-snapshot.service';
import {
  RemissionCorrectionPlanner,
  correctionSiteSelect,
} from './remission-correction-planner.service';
import {
  CorrectionSimulation,
  correctionConfirmationSchema,
  correctionHash,
  jsonValue,
  parseCorrectionRequest,
  type CorrectionPlan,
  type CorrectionRequest,
} from './remission-correction.contract';
import { isSerializationConflict } from './document-transaction-conflict';

@Injectable()
export class RemissionCorrectionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly planner: RemissionCorrectionPlanner,
    private readonly pdf: DocumentPdfSnapshotService,
    private readonly inventory: InventoryService,
  ) {}

  private async actor(
    userId: string,
    tx: Prisma.TransactionClient = this.prisma,
  ) {
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        active: true,
        role: true,
        email: true,
        employee: { select: { name: true, lastName: true } },
      },
    });
    if (
      !user?.active ||
      !([Role.ADMIN, Role.OFFICE] as Role[]).includes(user.role)
    )
      throw new ForbiddenException(
        'Solo usuarios activos de administración u oficina pueden corregir remisiones aprobadas.',
      );
    return {
      id: user.id,
      label: user.employee
        ? `${user.employee.name} ${user.employee.lastName}`.trim()
        : user.email,
    };
  }
  private envelope(record: any) {
    return {
      id: record.id,
      status: record.status,
      fingerprint: record.fingerprint,
      expiresAt: record.expiresAt,
      confirmedAt: record.confirmedAt,
      appliedAt: record.appliedAt,
      actorLabel: record.actorLabel,
      request: record.request,
      preview: record.preview,
      result: record.result,
    };
  }
  async context(documentId: string, userId: string) {
    await this.actor(userId);
    const [document, sites, history] = await Promise.all([
      this.planner.load(this.prisma, documentId),
      this.prisma.customerWorksite.findMany({
        select: correctionSiteSelect,
        orderBy: [{ customer: { name: 'asc' } }, { worksite: { name: 'asc' } }],
        take: 5001,
      }),
      this.prisma.documentCorrection.findMany({
        where: {
          documentId,
          OR: [{ status: 'APPLIED' }, { createdBy: userId }],
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 100,
        select: {
          id: true,
          status: true,
          reason: true,
          actorLabel: true,
          createdBy: true,
          createdAt: true,
          appliedAt: true,
          confirmedAt: true,
          result: true,
          requestId: true,
        },
      }),
    ]);
    if (sites.length > 5000)
      throw new BadRequestException(
        'El catálogo de obras requiere búsqueda por lotes antes de generar una corrección.',
      );
    return { document, sites, history };
  }
  async assets(documentId: string, search: unknown, userId: string) {
    await this.actor(userId);
    await this.prisma.document.findUniqueOrThrow({
      where: { id: documentId },
      select: { id: true },
    });
    if (
      search !== undefined &&
      (typeof search !== 'string' || search.length > 120)
    )
      throw new BadRequestException('La búsqueda de equipos no es válida.');
    const query = typeof search === 'string' ? search.trim() : '';
    return this.prisma.asset.findMany({
      where: {
        deletedAt: null,
        kind: 'STANDARD',
        isImplement: false,
        ...(query
          ? {
              OR: [
                { description: { contains: query, mode: 'insensitive' } },
                { serialOrEngine: { contains: query, mode: 'insensitive' } },
                { sku: { name: { contains: query, mode: 'insensitive' } } },
                ...(/^\d+$/.test(query) &&
                Number.isSafeInteger(Number(query)) &&
                Number(query) <= 2147483647
                  ? [{ internalNumber: Number(query) }]
                  : []),
              ],
            }
          : {}),
      },
      select: {
        id: true,
        description: true,
        internalNumber: true,
        serialOrEngine: true,
        active: true,
        sku: { select: { id: true, name: true } },
        warehouseOwner: { select: { id: true, name: true } },
      },
      orderBy: [{ sku: { name: 'asc' } }, { internalNumber: 'asc' }],
      take: 40,
    });
  }
  async get(documentId: string, correctionId: string, userId: string) {
    await this.actor(userId);
    const record = await this.prisma.documentCorrection.findFirst({
      where: { id: correctionId, documentId },
    });
    if (!record) throw new NotFoundException('No se encontró la corrección.');
    if (record.createdBy !== userId && record.status !== 'APPLIED')
      throw new ForbiddenException('La propuesta pertenece a otro usuario.');
    return this.envelope(record);
  }
  private async simulation(
    documentId: string,
    request: CorrectionRequest,
    actorId: string,
    correctionId: string,
  ): Promise<CorrectionPlan> {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await this.prisma.$transaction(
          async (tx) => {
            const plan = await this.planner.plan(
              tx,
              documentId,
              request,
              actorId,
              correctionId,
            );
            throw new CorrectionSimulation(plan);
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
            timeout: 60000,
            maxWait: 15000,
          },
        );
      } catch (error) {
        if (error instanceof CorrectionSimulation) return error.plan;
        if (isSerializationConflict(error)) {
          if (attempt < 2) continue;
          throw new ConflictException(
            'El historial está cambiando. Genera nuevamente la vista previa.',
          );
        }
        throw error;
      }
    }
    throw new ConflictException('No se pudo obtener una vista previa estable.');
  }
  async preview(documentId: string, body: unknown, userId: string) {
    const actor = await this.actor(userId);
    const request = parseCorrectionRequest(body);
    const key = { createdBy: userId, documentId, requestId: request.requestId };
    const payloadHash = correctionHash(request);
    const existing = await this.prisma.documentCorrection.findUnique({
      where: { createdBy_documentId_requestId: key },
    });
    if (existing) {
      if (existing.payloadHash !== payloadHash)
        throw new ConflictException(
          'El identificador de propuesta ya se usó para otra corrección.',
        );
      return this.envelope(existing);
    }
    const id = randomUUID();
    const plan = await this.simulation(documentId, request, userId, id);
    try {
      const record = await this.prisma.documentCorrection.create({
        data: {
          id,
          ...key,
          actorLabel: actor.label,
          reason: request.reason,
          request: request as unknown as Prisma.InputJsonValue,
          payloadHash,
          fingerprint: plan.fingerprint,
          preview: jsonValue(plan.preview) as unknown as Prisma.InputJsonValue,
          status: plan.preview.blockers.length ? 'BLOCKED' : 'PREVIEW',
          expiresAt: new Date(Date.now() + 30 * 60 * 1000),
        },
      });
      return this.envelope(record);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      )
        return this.preview(documentId, request, userId);
      throw error;
    }
  }
  private async blocked(correctionId: string, message: string) {
    // Never turn a concurrent successful confirmation back into a blocked proposal.
    const record = await this.prisma.documentCorrection.findUnique({
      where: { id: correctionId },
    });
    if (record?.status !== 'PREVIEW') return;
    const preview = record.preview as any;
    await this.prisma.documentCorrection.updateMany({
      where: { id: correctionId, status: 'PREVIEW' },
      data: {
        status: 'BLOCKED',
        preview: {
          ...preview,
          blockers: [...(preview.blockers ?? []), message],
        } as Prisma.InputJsonValue,
      },
    });
  }
  private authorizeConfirmation(
    record: any,
    fingerprint: string,
    invoiced: boolean,
    userId: string,
  ) {
    if (!record)
      throw new NotFoundException('No se encontró la propuesta de corrección.');
    if (record.createdBy !== userId)
      throw new ForbiddenException(
        'Solo quien revisó la propuesta puede confirmar esta corrección.',
      );
    if (record.fingerprint !== fingerprint)
      throw new ConflictException(
        'La vista previa no coincide con esta corrección. Genera otra.',
      );
    if (record.status === 'APPLIED') return;
    if (record.status !== 'PREVIEW')
      throw new ConflictException(
        'La propuesta está bloqueada. Revisa el motivo y genera una nueva vista previa.',
      );
    if (!record.confirmedAt && record.expiresAt.getTime() <= Date.now())
      throw new ConflictException(
        'La vista previa venció. Genera otra antes de confirmar.',
      );
    if (
      (record.preview as any).annexes?.some(
        (annex: any) => annex.invoiceNumber,
      ) &&
      !invoiced
    )
      throw new BadRequestException(
        'Confirma expresamente la revisión de los anexos con factura. Su factura externa no será modificada.',
      );
  }
  async confirm(
    documentId: string,
    correctionId: string,
    body: unknown,
    userId: string,
  ) {
    await this.actor(userId);
    const parsed = correctionConfirmationSchema.safeParse(body);
    if (!parsed.success)
      throw new BadRequestException(
        'Se requiere la huella de la vista previa y la confirmación de anexos facturados.',
      );
    const { fingerprint, acknowledgeInvoicedAnnexes } = parsed.data;
    let record = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT id FROM "DocumentCorrection" WHERE id=${correctionId} AND "documentId"=${documentId} FOR UPDATE`,
      );
      const current = await tx.documentCorrection.findFirst({
        where: { id: correctionId, documentId },
      });
      this.authorizeConfirmation(
        current,
        fingerprint,
        acknowledgeInvoicedAnnexes,
        userId,
      );
      if (current!.status === 'APPLIED' || current!.confirmedAt)
        return current!;
      return tx.documentCorrection.update({
        where: { id: correctionId },
        data: { confirmedAt: new Date() },
      });
    });
    if (record.status === 'APPLIED') return record.result;
    const request = parseCorrectionRequest(record.request);
    let candidate = await this.simulation(
      documentId,
      request,
      userId,
      correctionId,
    );
    if (
      candidate.fingerprint !== fingerprint ||
      candidate.preview.blockers.length
    ) {
      const winner = await this.prisma.documentCorrection.findUnique({
        where: { id: correctionId },
      });
      if (winner?.status === 'APPLIED') return winner.result;
      await this.blocked(
        correctionId,
        'El documento, inventario, condiciones comerciales o anexos cambiaron desde la vista previa.',
      );
      throw new ConflictException(
        'Los datos cambiaron desde la vista previa. No se aplicó la corrección; genera otra y revisa sus efectos.',
      );
    }
    let staged: CorrectionStagedPdf;
    try {
      const document = this.hydratePdf(candidate.pdfDocument);
      const correction = {
        id: correctionId,
        reason: record.reason,
        actor: record.actorLabel,
        authorizedAt: record.confirmedAt!.toISOString(),
      };
      const [current, original] = await Promise.all([
        this.pdf.stageCorrection(document, correction, userId),
        candidate.beforePdfDocument
          ? this.pdf.stageCorrectionOriginal(
              this.hydratePdf(candidate.beforePdfDocument),
              correctionId,
              userId,
            )
          : undefined,
      ]);
      staged = { current, ...(original ? { original } : {}) };
      await this.prisma.documentCorrection.updateMany({
        where: { id: correctionId, status: 'PREVIEW' },
        data: {
          stagedPdf: jsonValue(staged) as unknown as Prisma.InputJsonValue,
        },
      });
    } catch (error) {
      const applied = await this.prisma.documentCorrection.findUnique({
        where: { id: correctionId },
      });
      if (applied?.status === 'APPLIED') return applied.result;
      if (error instanceof ConflictException) {
        await this.blocked(correctionId, error.message);
        throw error;
      }
      // No document, movement, annex or active PDF has changed at this point.
      throw new ServiceUnavailableException(
        'No se pudo preparar el PDF o su almacenamiento. El original sigue intacto. Reintenta esta misma corrección.',
      );
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const result = await this.prisma.$transaction(
          async (tx) => {
            await tx.$queryRaw(
              Prisma.sql`SELECT id FROM "DocumentCorrection" WHERE id=${correctionId} FOR UPDATE`,
            );
            const current = await tx.documentCorrection.findUniqueOrThrow({
              where: { id: correctionId },
            });
            this.authorizeConfirmation(
              current,
              fingerprint,
              acknowledgeInvoicedAnnexes,
              userId,
            );
            if (current.status === 'APPLIED') return current.result;
            await tx.$queryRaw(
              Prisma.sql`SELECT id FROM "User" WHERE id=${userId} FOR SHARE`,
            );
            await this.actor(userId, tx);
            candidate = await this.planner.plan(
              tx,
              documentId,
              request,
              userId,
              correctionId,
            );
            if (
              candidate.fingerprint !== fingerprint ||
              candidate.preview.blockers.length
            )
              throw new ConflictException(
                'El historial cambió mientras se preparaba el PDF. Genera otra vista previa.',
              );
            const appliedAt = new Date();
            await tx.document.update({
              where: { id: documentId },
              data: {
                correctionVersion: { increment: 1 },
                officeModifiedAt: appliedAt,
                officeModifiedBy: userId,
              },
            });
            const published = await this.pdf.publishCorrection(
              tx,
              documentId,
              staged.current,
              correctionId,
              userId,
              staged.original,
            );
            await tx.fileObject.updateMany({
              where: {
                id: {
                  in: [
                    ...((candidate.preview.before as any).evidenceIds ?? []),
                    ...published.archivedFileIds,
                    published.id,
                  ],
                },
              },
              data: { historicalEvidence: true },
            });
            // Read-after-write inventory is global across API replicas, even if deleting an old cache entry fails.
            const epoch = await tx.inventoryCorrectionEpoch.upsert({
              where: { id: 'global' },
              create: { id: 'global', version: 1 },
              update: { version: { increment: 1 } },
            });
            // Deferred RC writers advance this fence at commit. Under SSI this
            // update rejects a stale snapshot even after waiting for another lock.
            await tx.inventoryCorrectionEpoch.upsert({
              where: { id: 'history' },
              create: { id: 'history', version: 1 },
              update: { version: { increment: 1 } },
            });
            const outcome = jsonValue({
              id: correctionId,
              status: 'APPLIED',
              documentId,
              appliedAt: appliedAt.toISOString(),
              pdf: {
                fileId: published.id,
                archivedFileIds: published.archivedFileIds,
              },
              annexes: candidate.preview.annexes,
              correctionVersion: Number(
                (candidate.preview.after as any).correctionVersion,
              ),
              inventoryVersion: epoch.version,
              warnings: candidate.preview.warnings,
            });
            await tx.documentCorrection.update({
              where: { id: correctionId },
              data: {
                status: 'APPLIED',
                appliedAt,
                result: outcome as unknown as Prisma.InputJsonValue,
                beforeState: jsonValue(
                  candidate.auditBefore,
                ) as Prisma.InputJsonValue,
                afterState: jsonValue({
                  ...candidate.auditAfter,
                  document: await this.planner.load(tx, documentId),
                }) as Prisma.InputJsonValue,
              },
            });
            return outcome;
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
            timeout: 60000,
            maxWait: 15000,
          },
        );
        // Best effort cleanup only. Cache keys already changed atomically with the ledger.
        await Promise.allSettled(
          candidate.cache.siteIds.map((site) =>
            this.inventory.invalidateDocumentMovementCaches(
              candidate.cache.warehouseIds,
              site,
            ),
          ),
        );
        return result;
      } catch (error) {
        if (isSerializationConflict(error) && attempt < 2) continue;
        if (
          isSerializationConflict(error) ||
          error instanceof ConflictException
        ) {
          const applied = await this.prisma.documentCorrection.findUnique({
            where: { id: correctionId },
          });
          if (applied?.status === 'APPLIED') return applied.result;
          await this.blocked(
            correctionId,
            'Los datos cambiaron durante la confirmación; se requiere revisar otra vista previa.',
          );
          throw new ConflictException(
            'Los datos cambiaron durante la confirmación. La transacción se revirtió; genera otra vista previa.',
          );
        }
        throw error;
      }
    }
    throw new ConflictException('No se pudo confirmar de forma estable.');
  }
  private hydratePdf(value: any) {
    if (!value)
      throw new BadRequestException(
        'Falta la instantánea del PDF de esta corrección.',
      );
    return {
      ...value,
      docDate: new Date(value.docDate),
      createdAt: new Date(value.createdAt),
    };
  }
}
