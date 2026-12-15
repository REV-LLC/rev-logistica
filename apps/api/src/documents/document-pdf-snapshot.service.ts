import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import {
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { parseDocumentResponsibleIds } from './document-responsibles';
import { PrismaService } from '../prisma/prisma.service';
import {
  DocumentPdfService,
  type SharedDocument,
  type DocumentCorrectionTrace,
} from './document-pdf.service';

export const GENERATED_DOCUMENT_PDF = 'GENERATED_DOCUMENT_PDF';
export const GENERATED_DOCUMENT_PDF_CATEGORY = 'GENERATED_DOCUMENT_PDF_V3';
export const ARCHIVED_DOCUMENT_PDF = 'ARCHIVED_DOCUMENT_PDF';
export const CORRECTION_ORIGINAL_PDF_CATEGORY = 'CORRECTION_ORIGINAL_PDF';

export type StagedDocumentPdf = {
  documentId: string;
  entityType: string;
  entityId: string;
  fileType: string;
  category: string;
  displayName: string;
  originalName: string;
  storageKey: string;
  objectKey: string;
  storageProvider: string;
  mimeType: string;
  sizeBytes: number;
  createdBy: string;
};

export type CorrectionStagedPdf = {
  current: StagedDocumentPdf;
  original?: StagedDocumentPdf;
};

type StoredPdfSnapshot = {
  id: string;
  documentId: string | null;
  storageKey: string;
  objectKey: string | null;
  originalName: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
};

@Injectable()
export class DocumentPdfSnapshotService {
  private readonly logger = new Logger(DocumentPdfSnapshotService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly documentPdf: DocumentPdfService,
  ) {}

  private stageSourceHash(document: SharedDocument & { id: string }, actorId: string) {
    const sort = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(sort);
      if (value && typeof value === 'object') return Object.fromEntries(
        Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, sort(item)]),
      );
      return value;
    };
    // Normalize Dates and Decimal values first, then ignore JSON object key order.
    const source = JSON.parse(JSON.stringify({ document, actorId })) as unknown;
    return createHash('sha256').update(JSON.stringify(sort(source))).digest('hex');
  }

  private storageStatus(error: unknown) {
    return (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
  }

  /** Upload outside the transaction; immutable correction candidates are retry-safe. */
  private async stage(
    document: SharedDocument & { id: string; createdBy: string },
    objectKey: string,
    actorId: string,
    requireAllEvidence = false,
  ): Promise<StagedDocumentPdf> {
    const fileName = this.documentPdf.fileName(document);
    const config = this.getR2Config();
    const storage = this.createR2Client(config);
    const immutable = (objectKey.includes('/corrections/') || objectKey.includes('/worksite-transfers/'));
    const sourceHash = immutable ? this.stageSourceHash(document, actorId) : undefined;
    const metadata = (sizeBytes: number): StagedDocumentPdf => ({
      documentId: document.id, entityType: 'DOCUMENT', entityId: document.id,
      fileType: GENERATED_DOCUMENT_PDF, category: GENERATED_DOCUMENT_PDF_CATEGORY,
      displayName: fileName, originalName: fileName,
      storageKey: `${config.publicBaseUrl}/${objectKey}`, objectKey,
      storageProvider: 'R2', mimeType: 'application/pdf', sizeBytes,
      createdBy: actorId,
    });
    const existingCandidate = async () => {
      const head = await storage.send(new HeadObjectCommand({ Bucket: config.bucket, Key: objectKey }));
      if (head.Metadata?.sourcehash !== sourceHash || head.Metadata?.documentid !== document.id
        || head.ContentType !== 'application/pdf' || !head.ContentLength || head.ContentLength <= 0) {
        throw new ConflictException('El PDF preparado pertenece a otra versión del documento. Genera una nueva vista previa.');
      }
      return metadata(head.ContentLength);
    };
    if (immutable) {
      try { return await existingCandidate(); }
      catch (error) { if (this.storageStatus(error) !== 404) throw error; }
    }
    const buffer = requireAllEvidence
      ? await this.documentPdf.render(document, { requireAllEvidence: true })
      : await this.documentPdf.render(document);
    try {
      await storage.send(new PutObjectCommand({
        Bucket: config.bucket, Key: objectKey, Body: buffer, ContentType: 'application/pdf',
        ...(immutable ? { IfNoneMatch: '*' } : {}),
        Metadata: {
          documentid: document.id, generatedby: 'rev-logistica',
          ...(sourceHash ? { sourcehash: sourceHash } : {}),
          ...(document.correction ? { correctionid: document.correction.id } : {}),
        },
      }));
    } catch (error) {
      if (immutable && this.storageStatus(error) === 412) return existingCandidate();
      throw error;
    }
    return metadata(buffer.length);
  }

  async stageTransfer(
    document: SharedDocument & { id: string; createdBy: string },
    commandId: string,
    actorId: string,
  ) {
    return this.stage(
      document,
      `document/${document.id}/worksite-transfers/${commandId}.pdf`,
      actorId,
      true,
    );
  }
  async publishTransfer(
    tx: Prisma.TransactionClient,
    staged: StagedDocumentPdf,
    commandId: string,
    actorId: string,
  ) {
    if (
      staged.objectKey !==
        `document/${staged.documentId}/worksite-transfers/${commandId}.pdf` ||
      staged.entityId !== staged.documentId ||
      staged.fileType !== GENERATED_DOCUMENT_PDF || staged.category !== GENERATED_DOCUMENT_PDF_CATEGORY ||
      staged.mimeType !== 'application/pdf' || !Number.isInteger(staged.sizeBytes) ||
      staged.sizeBytes <= 0 ||
      staged.storageProvider !== 'R2'
    )
      throw new ConflictException('El PDF no corresponde al traslado.');
    await tx.$queryRaw(
      Prisma.sql`SELECT id FROM "Document" WHERE id=${staged.documentId} FOR UPDATE`,
    );
    const old = await tx.fileObject.findMany({
      where: {
        documentId: staged.documentId,
        fileType: GENERATED_DOCUMENT_PDF,
      },
      select: { id: true, objectKey: true },
    });
    if (old.length === 1 && old[0].objectKey === staged.objectKey)
      return { id: old[0].id };
    await tx.fileObject.updateMany({
      where: { id: { in: old.map((f) => f.id) } },
      data: {
        fileType: ARCHIVED_DOCUMENT_PDF,
        category: 'WORKSITE_TRANSFER_PRIOR_PDF',
        historicalEvidence: true,
      },
    });
    return tx.fileObject.create({
      data: { ...staged, createdBy: actorId, historicalEvidence: true },
      select: { id: true, documentId: true },
    });
  }

  async stageCorrection(
    document: SharedDocument & { id: string; createdBy: string },
    correction: DocumentCorrectionTrace,
    actorId: string,
  ) {
    return this.stage({ ...document, correction },
      `document/${document.id}/corrections/${correction.id}.pdf`, actorId, true);
  }

  /** Historical imports can lack a generated PDF; archive their before-state too. */
  async stageCorrectionOriginal(
    document: SharedDocument & { id: string; createdBy: string },
    correctionId: string,
    actorId: string,
  ): Promise<StagedDocumentPdf> {
    return this.stage(document, `document/${document.id}/corrections/${correctionId}-original.pdf`, actorId, true);
  }

  /** The caller commits this together with document, ledger, annex revisions and audit. */
  async publishCorrection(
    tx: Prisma.TransactionClient,
    documentId: string,
    staged: StagedDocumentPdf,
    correctionId: string,
    actorId: string,
    originalStaged?: StagedDocumentPdf,
  ) {
    if (staged.documentId !== documentId || staged.entityId !== documentId
      || staged.objectKey !== `document/${documentId}/corrections/${correctionId}.pdf`
      || staged.fileType !== GENERATED_DOCUMENT_PDF || staged.category !== GENERATED_DOCUMENT_PDF_CATEGORY
      || staged.storageProvider !== 'R2' || staged.mimeType !== 'application/pdf'
      || !Number.isInteger(staged.sizeBytes) || staged.sizeBytes <= 0) {
      throw new ConflictException('El PDF preparado no corresponde a esta corrección. Genera una nueva vista previa.');
    }
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "Document" WHERE id=${documentId} FOR UPDATE`);
    const previous = await tx.fileObject.findMany({
      where: { documentId, fileType: GENERATED_DOCUMENT_PDF }, select: this.snapshotSelect,
    });
    if (previous.length === 1 && previous[0].objectKey === staged.objectKey) {
      return { id: previous[0].id, archivedFileIds: [], snapshot: previous[0] };
    }
    const archivedFileIds = previous.map(file => file.id);
    if (!previous.length) {
      if (!originalStaged || originalStaged.documentId !== documentId || originalStaged.entityId !== documentId
        || originalStaged.objectKey !== `document/${documentId}/corrections/${correctionId}-original.pdf`
        || originalStaged.fileType !== GENERATED_DOCUMENT_PDF || originalStaged.category !== GENERATED_DOCUMENT_PDF_CATEGORY
        || originalStaged.storageProvider !== 'R2' || originalStaged.mimeType !== 'application/pdf'
        || !Number.isInteger(originalStaged.sizeBytes) || originalStaged.sizeBytes <= 0) {
        throw new ConflictException('Falta el PDF original preparado para archivar esta corrección. Reintenta la preparación.');
      }
      const original = await tx.fileObject.create({
        data: { ...originalStaged, createdBy: actorId, fileType: ARCHIVED_DOCUMENT_PDF, category: CORRECTION_ORIGINAL_PDF_CATEGORY },
        select: { id: true },
      });
      archivedFileIds.push(original.id);
    }
    await tx.fileObject.updateMany({
      where: { documentId, fileType: GENERATED_DOCUMENT_PDF },
      data: { fileType: ARCHIVED_DOCUMENT_PDF, category: CORRECTION_ORIGINAL_PDF_CATEGORY },
    });
    const snapshot = await tx.fileObject.create({
      data: { ...staged, createdBy: actorId }, select: this.snapshotSelect,
    });
    return { id: snapshot.id, archivedFileIds, snapshot };
  }

  async refresh(documentId: string) {
    const document = await this.loadDocument(documentId);
    const staged = await this.stage(document,
      `document/${document.id}/generated-pdf/${randomUUID()}.pdf`, document.createdBy, (document.correctionVersion ?? 0) > 0);
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "Document" WHERE id=${documentId} FOR UPDATE`);
      const current = await tx.document.findUnique({
        where: { id: documentId }, select: { correctionVersion: true, status: true },
      });
      if (!current) throw new NotFoundException('Document not found');
      if (current.correctionVersion !== (document.correctionVersion ?? 0) || current.status !== document.status) {
        // The uploaded candidate remains unreferenced. Never delete an original or a
        // potentially committed object when publication is stale or uncertain.
        throw new ConflictException('El documento cambió mientras se generaba el PDF. Vuelve a solicitarlo.');
      }
      const previous = await tx.fileObject.findMany({
        where: { documentId, fileType: GENERATED_DOCUMENT_PDF }, select: { id: true, objectKey: true },
      });
      if (current.status === 'CONFIRMED') {
        await tx.fileObject.updateMany({
          where: { documentId, fileType: GENERATED_DOCUMENT_PDF },
          data: { fileType: ARCHIVED_DOCUMENT_PDF, category: 'GENERATED_DOCUMENT_PDF_ARCHIVE' },
        });
      } else {
        await tx.fileObject.deleteMany({ where: { documentId, fileType: GENERATED_DOCUMENT_PDF } });
      }
      const created = await tx.fileObject.create({ data: { ...staged, ...((current.correctionVersion ?? 0) > 0 ? { historicalEvidence: true } : {}) }, select: this.snapshotSelect });
      return { created, disposable: current.status === 'CONFIRMED' ? [] : previous };
    });
    // Draft regeneration retains the existing storage cleanup. Confirmed PDFs,
    // including every prior corrected version, are never removed.
    if (result.disposable.length) {
      const config = this.getR2Config();
      const storage = this.createR2Client(config);
      await Promise.all(result.disposable.flatMap(file => file.objectKey ? [storage.send(new DeleteObjectCommand({
        Bucket: config.bucket, Key: file.objectKey,
      })).catch(error => this.logger.warn(`No se pudo eliminar el PDF anterior ${file.id}: ${String(error)}`))] : []));
    }
    return result.created;
  }

  async getOrCreate(documentId: string) {
    const existing = await this.getStored(documentId);
    return existing ?? this.refresh(documentId);
  }

  async read(documentId: string) {
    const snapshot = await this.getOrCreate(documentId);
    if (!snapshot.objectKey) {
      throw new InternalServerErrorException(
        'El PDF guardado no tiene objectKey',
      );
    }
    const config = this.getR2Config();
    const response = await this.createR2Client(config).send(
      new GetObjectCommand({
        Bucket: config.bucket,
        Key: snapshot.objectKey,
      }),
    );
    if (!response.Body)
      throw new NotFoundException('PDF guardado no encontrado');
    const bytes = await response.Body.transformToByteArray();
    return {
      buffer: Buffer.from(bytes),
      fileName: snapshot.originalName ?? 'documento.pdf',
    };
  }

  private getStored(documentId: string): Promise<StoredPdfSnapshot | null> {
    return this.prisma.fileObject.findFirst({
      where: {
        documentId,
        fileType: GENERATED_DOCUMENT_PDF,
        category: GENERATED_DOCUMENT_PDF_CATEGORY,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: this.snapshotSelect,
    });
  }

  async loadDocument(
    documentId: string,
    client: Prisma.TransactionClient = this.prisma,
  ): Promise<SharedDocument & { id: string; createdBy: string }> {
    const document = await client.document.findUnique({
      where: { id: documentId },
      select: {
        id: true,
        createdBy: true,
        performedByEmployeeName: true,
        worksiteTransferDeparture:{select:{lines:{select:{openingOriginReview:true}},number:true,mode:true,reason:true,actorLabel:true,arrivedAt:true,originSite:{select:{worksite:{select:{name:true}}}},destinationSite:{select:{worksite:{select:{name:true}}}}}},
        worksiteTransferArrival:{select:{lines:{select:{openingOriginReview:true}},number:true,mode:true,reason:true,actorLabel:true,arrivedAt:true,originSite:{select:{worksite:{select:{name:true}}}},destinationSite:{select:{worksite:{select:{name:true}}}}}},
        correctionVersion: true,
        corrections: {
          where: { status: 'APPLIED' },
          orderBy: [{ appliedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }, { id: 'desc' }],
          take: 1,
          select: { id: true, reason: true, actorLabel: true, confirmedAt: true, appliedAt: true, createdAt: true },
        },
        type: true,
        status: true,
        consecutive: true,
        createdAt: true,
        docDate: true,
        notes: true,
        creator: {
          select: {
            email: true,
            employee: { select: { name: true, lastName: true } },
          },
        },
        customerWorksite: {
          select: {
            alias: true,
            customer: { select: { name: true } },
            worksite: { select: { name: true, address: true } },
          },
        },
        items: {
          select: {
            accessoryId: true,
            accessoryName: true,
            accessoryCode: true,
            quantity: true,
            requestedTag: true,
            deliveryFuel: true,
            conditionNote: true,
            sku: {
              select: {
                name: true,
                assetFamily: { select: { name: true } },
              },
            },
            asset: {
              select: {
                serialOrEngine: true,
                description: true,
                internalNumber: true,
                sku: {
                  select: {
                    name: true,
                    assetFamily: { select: { name: true } },
                  },
                },
              },
            },
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
        files: {
          select: {
            fileType: true,
            displayName: true,
            originalName: true,
            storageKey: true,
            mimeType: true,
          },
          where: {
            fileType: { in: ['SIGNATURE_RECEIVED', 'PHOTO_EVIDENCE'] },
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
      },
    });
    if (!document) throw new NotFoundException('Document not found');

    const responsibleIds = this.parseResponsibleIds(document.notes);
    const employeeIds = [
      responsibleIds.driverId,
      responsibleIds.receiverId,
      responsibleIds.dispatcherId,
    ].filter((id): id is string => Boolean(id));
    const employees = employeeIds.length
      ? await client.employee.findMany({
          where: { id: { in: employeeIds } },
          select: { id: true, name: true, lastName: true },
        })
      : [];
    const employeeNameById = new Map(
      employees.map((employee) => [
        employee.id,
        `${employee.name} ${employee.lastName}`.trim(),
      ]),
    );
    const driverName = responsibleIds.driverId
      ? (employeeNameById.get(responsibleIds.driverId) ?? null)
      : null;
    const dispatcherName = responsibleIds.dispatcherId
      ? (employeeNameById.get(responsibleIds.dispatcherId) ?? null)
      : null;
    const receiverName = responsibleIds.receiverId
      ? (employeeNameById.get(responsibleIds.receiverId) ?? null)
      : null;
    const preparedBy = document.performedByEmployeeName ?? (document.creator.employee
      ? `${document.creator.employee.name} ${document.creator.employee.lastName}`.trim()
      : document.creator.email);
    const isOnSite = this.parseDeliveryMode(document.notes) === 'ON_SITE';
    const { creator: _creator, corrections, ...pdfDocument } = document;
    const correction = corrections[0];
    const transfer=document.worksiteTransferDeparture??document.worksiteTransferArrival;

    return {
      ...pdfDocument,
      ...(transfer
        ? {
            transfer: {
              reviewedOpening:transfer.lines.some(line=>line.openingOriginReview!==null),
              code: `TR-${String(transfer.number).padStart(6, '0')}`,
              mode: transfer.mode,
              phase: document.worksiteTransferDeparture
                ? 'DEPARTURE'
                : 'ARRIVAL',
              origin: transfer.originSite.worksite.name,
              destination: transfer.destinationSite.worksite.name,
              actor: transfer.actorLabel,
              reason: transfer.reason,
              arrivedOn: transfer.arrivedAt
                ? new Intl.DateTimeFormat('en-CA', {
                    timeZone: 'America/Bogota',
                    year: 'numeric',
                    month: '2-digit',
                    day: '2-digit',
                  }).format(transfer.arrivedAt)
                : null,
            },
          }
        : {}),
      ...(correction ? { correction: {
        id: correction.id, reason: correction.reason, actor: correction.actorLabel,
        authorizedAt: (correction.confirmedAt ?? correction.appliedAt ?? correction.createdAt).toISOString(),
      } } : {}),
      responsibles: {
        preparedBy,
        transportedBy: transfer ? transfer.mode==='CORRECTION'?'No aplica - rectificación histórica':'Traslado entre obras; conductor no registrado' : isOnSite
          ? (driverName ?? 'Sin conductor asignado')
          : 'No aplica - retiro en bodega',
        deliveredBy: transfer ? transfer.mode==='CORRECTION'?'No aplica - rectificación histórica':'Registro de oficina' : isOnSite
          ? (driverName ?? 'Sin conductor asignado')
          : (dispatcherName ?? 'Sin despachador asignado'),
        receivedBy: receiverName,
      },
    };
  }

  private parseResponsibleIds(notes?: string | null) {
    return parseDocumentResponsibleIds(notes);
  }

  private parseDeliveryMode(notes?: string | null) {
    const entry = notes
      ?.split('|')
      .map((value) => value.trim())
      .find((value) => value.toLowerCase().startsWith('entrega:'));
    return entry?.split(':').slice(1).join(':').trim().toUpperCase() ===
      'ON_SITE'
      ? 'ON_SITE'
      : 'WAREHOUSE';
  }

  private readonly snapshotSelect = {
    id: true,
    documentId: true,
    storageKey: true,
    objectKey: true,
    originalName: true,
    mimeType: true,
    sizeBytes: true,
  } as const;

  private createR2Client(
    config: ReturnType<DocumentPdfSnapshotService['getR2Config']>,
  ) {
    return new S3Client({
      region: 'auto',
      endpoint: `https://${config.accountId}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
  }

  private getR2Config() {
    const accountId = process.env.R2_ACCOUNT_ID;
    const accessKeyId = process.env.R2_ACCESS_KEY_ID;
    const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
    const bucket = process.env.R2_BUCKET;
    const publicBaseUrl = process.env.R2_PUBLIC_BASE_URL?.replace(/\/+$/, '');
    if (
      !accountId ||
      !accessKeyId ||
      !secretAccessKey ||
      !bucket ||
      !publicBaseUrl
    ) {
      throw new InternalServerErrorException('R2 storage is not configured');
    }
    return { accountId, accessKeyId, secretAccessKey, bucket, publicBaseUrl };
  }
}
