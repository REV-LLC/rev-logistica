import { employeeDocumentFilename } from './employee-document-name';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DocumentStatus, DocumentType, Prisma, Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import sharp from 'sharp';
import type { Readable } from 'stream';
import { DocumentCustomerEmailsService } from '../document-emails/document-customer-emails.service';
import {
  DocumentPdfSnapshotService,
  GENERATED_DOCUMENT_PDF,
} from '../documents/document-pdf-snapshot.service';
import { PrismaService } from '../prisma/prisma.service';

export type UploadedBusinessFile = {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
};

export type FileEntityType =
  | 'DOCUMENT'
  | 'EMPLOYEE'
  | 'VEHICLE'
  | 'CUSTOMER'
  | 'WAREHOUSE'
  | 'ASSET'
  | 'SKU';

const MAX_FILE_SIZE_BYTES = 100 * 1024 * 1024;
const MAX_FILES_PER_UPLOAD = 12;
const IMAGE_THUMBNAIL_DIMENSION = 480;
const IMAGE_THUMBNAIL_WEBP_QUALITY = 76;
const IMMUTABLE_FILE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const STORAGE_PROVIDER = 'R2';
const EVIDENCE_FILE_TYPE = 'PHOTO_EVIDENCE';
const HOUR_METER_EVIDENCE_CATEGORY = 'EVIDENCIA_HOROMETRO';

const ENTITY_TYPES = new Set<FileEntityType>([
  'DOCUMENT',
  'EMPLOYEE',
  'VEHICLE',
  'CUSTOMER',
  'WAREHOUSE',
  'ASSET',
  'SKU',
]);

const CATEGORIES_BY_ENTITY: Record<FileEntityType, Set<string>> = {
  DOCUMENT: new Set([
    'PHOTO_EVIDENCE',
    'EVIDENCIA_ENTREGA_PROVEEDOR',
    'COMPROBANTE_RECEPCION_PROVEEDOR',
    'COMPROBANTE_SALIDA_PROVEEDOR',
    'SIGNATURE_RECEIVED',
    'INTERNAL_SOURCE_DOCUMENT',
    'DOCUMENTO',
    'FIRMA',
    'OTRO',
  ]),
  EMPLOYEE: new Set([
    'HOJA_VIDA',
    'CEDULA',
    'ARL',
    'EPS',
    'PLANILLA',
    'CURSO_ALTURAS',
    'CONTRATO',
    'CERTIFICADO',
    'OTRO',
  ]),
  VEHICLE: new Set([
    'TARJETA_PROPIEDAD',
    'SOAT',
    'SEGURO',
    'TECNOMECANICA',
    'CONTRATO',
    'MANTENIMIENTO',
    'OTRO',
  ]),
  CUSTOMER: new Set([
    'RUT',
    'CAMARA_COMERCIO',
    'REPRESENTANTE_LEGAL',
    'CONTRATO',
    'CERTIFICADO',
    'OTRO',
  ]),
  WAREHOUSE: new Set(['GUIA_MOVILIDAD_PROVEEDOR', 'OTRO']),
  SKU: new Set(['PHOTO']),
  ASSET: new Set([
    'PHOTO',
    'TARJETA_PROPIEDAD',
    'FICHA_TECNICA',
    'MANTENIMIENTO',
    'MANUAL',
    'CERTIFICADO',
    'GUIA_MOVILIDAD',
    'OTRO',
    HOUR_METER_EVIDENCE_CATEGORY,
  ]),
};

const ALLOWED_MIME_TYPES = new Set([
  'image/png',
  'image/webp',
  'image/jpeg',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain',
  'text/csv',
]);

const EXTENSION_BY_MIME_TYPE: Record<string, string> = {
  'image/png': 'png',
  'image/webp': 'webp',
  'image/jpeg': 'jpg',
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
    'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'text/plain': 'txt',
  'text/csv': 'csv',
};

@Injectable()
export class FilesService {
  private readonly logger = new Logger(FilesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly documentEmails: DocumentCustomerEmailsService,
    private readonly documentPdfSnapshots: DocumentPdfSnapshotService,
  ) {}

  async getCategories(entityType: string) {
    const normalized = this.normalizeEntityType(entityType);
    return this.prisma.catalogOption.findMany({
      where: { groupKey: `FILE_CATEGORIES_${normalized}`, active: true },
      orderBy: { sortOrder: 'asc' },
      select: { value: true, label: true },
    });
  }

  async listProviderRemissions(providerWarehouseId: string) {
    const provider = await this.prisma.warehouse.findUnique({
      where: { id: providerWarehouseId },
      select: { id: true, name: true, type: true, active: true },
    });
    if (!provider || provider.type !== 'ALLY') {
      throw new NotFoundException('Proveedor no encontrado');
    }

    const files = await this.prisma.fileObject.findMany({
      where: {
        providerWarehouseId,
        category: 'COMPROBANTE_SALIDA_PROVEEDOR',
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        ...this.fileSelect,
        document: {
          select: {
            id: true,
            consecutive: true,
            type: true,
            status: true,
            createdAt: true,
          },
        },
      },
    });

    return { provider, files };
  }

  async listEntityFiles(
    entityTypeInput: string,
    entityId: string,
    user: { id: string; role: Role },
  ) {
    const entityType = this.normalizeEntityType(entityTypeInput);
    await this.assertEntityAccess(entityType, entityId, user, 'read');
    const hourEvidenceIds =
      entityType === 'ASSET'
        ? (
            await this.prisma.assetHourReading.findMany({
              where: {
                assetId: entityId,
                evidenceFileObjectId: { not: null },
              },
              select: { evidenceFileObjectId: true },
            })
          ).flatMap((reading) =>
            reading.evidenceFileObjectId ? [reading.evidenceFileObjectId] : [],
          )
        : [];

    return this.prisma.fileObject.findMany({
      where: {
        entityType,
        entityId,
        ...(entityType === 'EMPLOYEE' ? { employeeDocument: { is: { employeeId: entityId } } } : {}),
        fileType: {
          notIn:
            entityType === 'ASSET'
              ? [GENERATED_DOCUMENT_PDF, HOUR_METER_EVIDENCE_CATEGORY]
              : [GENERATED_DOCUMENT_PDF],
        },
        id: hourEvidenceIds.length ? { notIn: hourEvidenceIds } : undefined,
        ...(entityType === 'ASSET'
          ? {
              OR: [
                { category: null },
                { category: { not: HOUR_METER_EVIDENCE_CATEGORY } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: this.fileSelect,
    });
  }

  async uploadEntityFiles(
    entityTypeInput: string,
    entityId: string,
    files: UploadedBusinessFile[] | undefined,
    payload: {
      category?: string;
      displayName?: string;
      expiresAt?: string;
      providerWarehouseId?: string;
    },
    user: { id: string; role: Role },
  ) {
    const entityType = this.normalizeEntityType(entityTypeInput);
    await this.assertEntityAccess(entityType, entityId, user, 'write');

    if (!files?.length) {
      throw new BadRequestException('At least one file is required');
    }
    if (files.length > MAX_FILES_PER_UPLOAD) {
      throw new BadRequestException(
        `Maximum ${MAX_FILES_PER_UPLOAD} files per upload`,
      );
    }

    const category = this.normalizeCategory(entityType, payload.category);
    const providerWarehouseId = await this.resolveProviderWarehouseId(
      category,
      payload.providerWarehouseId,
    );
    const expiresAt = this.parseOptionalDate(payload.expiresAt, 'expiresAt');
    files.forEach((file) => this.validateFile(file));

    return this.persistEntityFiles(
      entityType,
      entityId,
      files,
      category,
      payload,
      user.id,
      expiresAt,
      providerWarehouseId,
    );
  }

  // Internal WhatsApp ingestion: attribution is the authenticated employee, not an invented admin user.
  async storeWhatsappEvidence(employeeId: string, file: UploadedBusinessFile) {
    const employee = await this.prisma.employee.findFirst({
      where: { id: employeeId, active: true },
      select: { id: true },
    });
    if (!employee) throw new ForbiddenException('Employee is not active');
    if (!file.mimetype.startsWith('image/'))
      throw new BadRequestException('Photo required');
    this.validateFile(file);
    return this.persistEntityFiles(
      'EMPLOYEE',
      employeeId,
      [file],
      'EVIDENCIA_WHATSAPP',
      { displayName: 'Evidencia de reporte por WhatsApp' },
      `whatsapp:${employeeId}`,
      null,
      null,
    );
  }

  private async persistEntityFiles(
    entityType: FileEntityType,
    entityId: string,
    files: UploadedBusinessFile[],
    category: string,
    payload: { displayName?: string },
    createdBy: string,
    expiresAt: Date | null,
    providerWarehouseId: string | null,
  ) {
    const config = this.getR2Config();
    const s3 = this.createR2Client(config);
    const uploaded: Array<{
      id: string;
      documentId: string | null;
      entityType: string | null;
      entityId: string | null;
      fileType: string;
      category: string | null;
      displayName: string | null;
      originalName: string | null;
      storageKey: string;
      objectKey: string | null;
      storageProvider: string;
      mimeType: string | null;
      sizeBytes: number | null;
      expiresAt: Date | null;
      createdAt: Date;
      createdBy: string;
      providerWarehouseId: string | null;
    }> = [];
    const personnelDocument = entityType === 'EMPLOYEE' && CATEGORIES_BY_ENTITY.EMPLOYEE.has(category);
    const employee = personnelDocument ? await this.prisma.employee.findUnique({ where: { id: entityId }, select: { name: true, lastName: true, epsId: true, arlId: true } }) : null;
    if (personnelDocument && !employee) throw new NotFoundException('Empleado no encontrado');
    for (const file of files) {
      const extension =
        EXTENSION_BY_MIME_TYPE[file.mimetype] ??
        this.inferExtension(file.originalname);
      const generatedName = employee ? employeeDocumentFilename(employee, category, file) : null;
      const objectKey = generatedName
        ? `employee-documents/${entityId}/${category.toLowerCase()}/${randomUUID()}/${generatedName}`
        : category === 'EVIDENCIA_WHATSAPP'
          ? `whatsapp-evidence/${entityId}/${randomUUID()}.${extension}`
          : `${entityType.toLowerCase()}/${entityId}/${category.toLowerCase()}/${randomUUID()}.${extension}`;
      await s3.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: objectKey,
          Body: file.buffer,
          ContentType: file.mimetype,
          CacheControl: IMMUTABLE_FILE_CACHE_CONTROL,
          Metadata: {
            originalName: this.sanitizeMetadataValue(file.originalname),
            category,
            entityType,
            entityId,
            ...(providerWarehouseId ? { providerWarehouseId } : {}),
          },
        }),
      );

      if (file.mimetype.startsWith('image/')) {
        const thumbnail = await this.createImageThumbnail(file.buffer);
        await s3.send(
          new PutObjectCommand({
            Bucket: config.bucket,
            Key: `${objectKey}.thumbnail.webp`,
            Body: thumbnail,
            ContentType: 'image/webp',
            CacheControl: IMMUTABLE_FILE_CACHE_CONTROL,
          }),
        );
      }

      const fileId = randomUUID();
      const certificateKind = personnelDocument && (category === 'EPS' || category === 'ARL') ? category : null;
      const publicUrl = `${config.publicBaseUrl}/${objectKey}`;
      const created = await this.prisma.fileObject.create({
        data: {
          id: fileId,
          documentId: entityType === 'DOCUMENT' ? entityId : null,
          entityType,
          entityId,
          fileType: category,
          category,
          displayName: generatedName || payload.displayName?.trim() || null,
          originalName: file.originalname,
          storageKey: publicUrl,
          objectKey,
          storageProvider: STORAGE_PROVIDER,
          mimeType: file.mimetype,
          sizeBytes: file.size,
          expiresAt,
          createdBy,
          providerWarehouseId,
          ...(personnelDocument ? { employeeDocument: { create: { employeeId: entityId, ...(certificateKind ? { affiliationRecognition: { create: { employeeId: entityId, sourceFileObjectId: fileId, kind: certificateKind, expectedProviderId: (certificateKind === 'EPS' ? employee?.epsId : employee?.arlId) || null } } } : {}) } } } : {}),
        },
        select: this.fileSelect,
      });
      uploaded.push(created);
    }

    return { files: uploaded };
  }

  async uploadDocumentEvidence(
    documentId: string,
    files: UploadedBusinessFile[] | undefined,
    user: { id: string; role: Role },
  ) {
    const result = await this.uploadEntityFiles(
      'DOCUMENT',
      documentId,
      files,
      { category: EVIDENCE_FILE_TYPE },
      user,
    );

    await this.documentPdfSnapshots.refresh(documentId);

    try {
      const current = await this.prisma.document.findUnique({ where: { id: documentId }, select: { status: true } });
      if (current?.status === DocumentStatus.DRAFT) await this.documentEmails.sendDraftIfNeeded(documentId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `Draft customer email failed after evidence upload: ${message}`,
      );
    }

    return result;
  }

  async getFileDownload(
    fileId: string,
    user: { id: string; role: Role },
    thumbnail = false,
  ) {
    const file = await this.prisma.fileObject.findUnique({
      where: { id: fileId },
      select: {
        id: true,
        entityType: true,
        entityId: true,
        objectKey: true,
        storageKey: true,
        mimeType: true,
        originalName: true,
        displayName: true,
        createdBy: true,
      },
    });
    if (!file) throw new NotFoundException('File not found');
    if (!file.entityType || !file.entityId) {
      throw new BadRequestException(
        'File is not linked to a downloadable entity',
      );
    }
    await this.assertEntityAccess(file.entityType, file.entityId, user, 'read');
    if (!file.objectKey) {
      throw new BadRequestException('File does not have an R2 object key');
    }

    if (thumbnail && !file.mimeType?.startsWith('image/'))
      throw new BadRequestException('Este archivo no es una imagen.');
    const config = this.getR2Config();
    const response = await this.createR2Client(config).send(
      new GetObjectCommand({
        Bucket: config.bucket,
        Key: thumbnail ? `${file.objectKey}.thumbnail.webp` : file.objectKey,
      }),
    );
    if (!response.Body) {
      throw new NotFoundException('File object not found');
    }

    return {
      body: response.Body as Readable,
      contentType: thumbnail
        ? 'image/webp'
        : (response.ContentType ?? file.mimeType ?? 'application/octet-stream'),
      contentLength: response.ContentLength,
      etag: response.ETag,
      fileName:
        file.displayName?.trim() ||
        file.originalName?.trim() ||
        `${file.id}.bin`,
    };
  }

  private async assertEvidenceRemovable(fileId: string) {
    if ((await this.prisma.whatsappReportEvidence.count({ where: { fileObjectId: fileId } })) ||
      (await this.prisma.whatsappInboundMessage.count({ where: { evidenceFileObjectId: fileId } }))) {
      throw new ForbiddenException('La evidencia de WhatsApp debe conservarse con su reporte.');
    }
  }

  /** Claim before contacting object storage. Corrections use this same document lock.
   * A failed delete retains the claim so a correction cannot archive a missing object;
   * deleting again is safe and completes that interrupted operation. */
  private async claimDocumentDeletion(file: { id: string; documentId: string | null; entityType: string | null; entityId: string | null }, user?: { id: string; role: Role }) {
    const documentId = file.documentId ?? (file.entityType === 'DOCUMENT' ? file.entityId : null);
    if (!documentId) return null;
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "Document" WHERE id=${documentId} FOR UPDATE`);
      const [current, document] = await Promise.all([
        tx.fileObject.findUnique({ where: { id: file.id } }),
        tx.document.findUnique({ where: { id: documentId }, select: { correctionVersion: true, status: true, createdBy: true } }),
      ]);
      if (!current) return documentId;
      if (current.historicalEvidence || current.fileType === 'ARCHIVED_DOCUMENT_PDF' ||
        (current.fileType === 'GENERATED_DOCUMENT_PDF' && (document?.correctionVersion ?? 0) > 0)) {
        throw new ForbiddenException('El archivo forma parte del historial de una corrección y debe conservarse.');
      }
      if (user?.role === Role.DRIVER && (document?.status !== DocumentStatus.DRAFT || document.createdBy !== user.id)) {
        throw new ForbiddenException('Solo puedes eliminar archivos de tus borradores.');
      }
      await tx.fileObject.update({ where: { id: file.id }, data: { deletionPendingAt: current.deletionPendingAt ?? new Date() } });
      return documentId;
    });
  }

  private async removeStoredFile(file: { id: string; objectKey: string | null }, documentId: string | null) {
    if (file.objectKey) {
      const config = this.getR2Config();
      const client = this.createR2Client(config);
      await client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: file.objectKey }));
      await client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: `${file.objectKey}.thumbnail.webp` }));
    }
    if (documentId) {
      await this.prisma.$transaction(async tx => {
        await tx.$queryRaw(Prisma.sql`SELECT id FROM "Document" WHERE id=${documentId} FOR UPDATE`);
        await tx.fileObject.deleteMany({ where: { id: file.id, historicalEvidence: false, deletionPendingAt: { not: null } } });
      });
    } else {
      await this.prisma.fileObject.deleteMany({ where: { id: file.id } });
    }
    return { ok: true };
  }

  async deleteFile(fileId: string, user: { id: string; role: Role }) {
    await this.assertEvidenceRemovable(fileId);
    const file = await this.prisma.fileObject.findUnique({ where: { id: fileId }, select: { id: true, documentId: true, entityType: true, entityId: true, objectKey: true } });
    if (!file) throw new NotFoundException('File not found');
    if (!file.entityType || !file.entityId) throw new BadRequestException('File is not linked to a removable entity');
    await this.assertEntityAccess(file.entityType, file.entityId, user, 'write');
    return this.removeStoredFile(file, await this.claimDocumentDeletion(file, user));
  }

  async deleteFileForRetention(fileId: string) {
    await this.assertEvidenceRemovable(fileId);
    const file = await this.prisma.fileObject.findUnique({ where: { id: fileId }, select: { id: true, documentId: true, entityType: true, entityId: true, objectKey: true } });
    if (!file) return { ok: true };
    return this.removeStoredFile(file, await this.claimDocumentDeletion(file));
  }

  private readonly fileSelect = {
    id: true,
    documentId: true,
    entityType: true,
    entityId: true,
    fileType: true,
    category: true,
    displayName: true,
    originalName: true,
    storageKey: true,
    objectKey: true,
    storageProvider: true,
    mimeType: true,
    sizeBytes: true,
    expiresAt: true,
    createdAt: true,
    createdBy: true,
    providerWarehouseId: true,
    historicalEvidence: true,
    deletionPendingAt: true,
  } as const;

  private async resolveProviderWarehouseId(category: string, value?: string) {
    const providerWarehouseId = value?.trim() || null;
    if (category !== 'COMPROBANTE_SALIDA_PROVEEDOR') {
      return null;
    }
    if (!providerWarehouseId) {
      throw new BadRequestException(
        'La remisión física debe estar asociada a un proveedor',
      );
    }
    const warehouse = await this.prisma.warehouse.findUnique({
      where: { id: providerWarehouseId },
      select: { id: true, type: true },
    });
    if (!warehouse || warehouse.type !== 'ALLY') {
      throw new BadRequestException(
        'La bodega asociada a la remisión física debe ser de tipo ALLY',
      );
    }
    return warehouse.id;
  }

  private normalizeEntityType(value: string): FileEntityType {
    const normalized = value.trim().toUpperCase() as FileEntityType;
    if (!ENTITY_TYPES.has(normalized)) {
      throw new BadRequestException(
        'El tipo de entidad del archivo no es válido',
      );
    }
    return normalized;
  }

  private normalizeCategory(entityType: FileEntityType, value?: string) {
    const normalized = value?.trim().toUpperCase() || 'OTRO';
    const allowed = CATEGORIES_BY_ENTITY[entityType];
    if (!allowed.has(normalized)) {
      throw new BadRequestException(
        'La categoría del archivo no es válida para este tipo de registro',
      );
    }
    return normalized;
  }

  private async assertEntityAccess(
    entityType: string,
    entityId: string,
    user: { id: string; role: Role },
    mode: 'read' | 'write',
  ) {
    if (entityType === 'EMPLOYEE' && user.role !== Role.ADMIN && user.role !== Role.OFFICE) {
      const actor = await this.prisma.user.findUnique({ where: { id: user.id }, select: { active: true, employee: { select: { id: true, active: true } } } });
      if (mode !== 'read' || !actor?.active || !actor.employee?.active || actor.employee.id !== entityId) throw new ForbiddenException('Solo puedes consultar tus propios documentos.');
      return;
    }
    if (user.role === Role.OPERATOR) {
      if (entityType !== 'ASSET') {
        throw new ForbiddenException(
          'Operators can only access asset evidence',
        );
      }
      const ownAsset = await this.prisma.asset.findFirst({
        where: {
          id: entityId,
          warehouseOwner: { type: 'OWN' },
          sku: { chargeType: 'HOUR' },
        },
        select: { id: true },
      });
      if (!ownAsset) {
        throw new ForbiddenException(
          'Operators can only access assets from own warehouses',
        );
      }
      return;
    }

    if (
      mode === 'write' &&
      (user.role === Role.DRIVER || user.role === Role.WAREHOUSE_TABLET)
    ) {
      if (entityType !== 'DOCUMENT') {
        throw new ForbiddenException(
          'Este perfil solo puede subir evidencias de documentos.',
        );
      }
    }

    if (entityType === 'DOCUMENT') {
      const document = await this.prisma.document.findUnique({
        where: { id: entityId },
        select: { id: true, type: true, status: true, createdBy: true },
      });
      if (!document) throw new NotFoundException('Document not found');
      if (
        document.type !== DocumentType.REMISSION &&
        document.type !== DocumentType.RETURN &&
        document.type !== DocumentType.PROVIDER_RECEIPT &&
        document.type !== DocumentType.PROVIDER_PICKUP
      ) {
        throw new BadRequestException(
          'Files are not available for this document type',
        );
      }
      if (
        (user.role === Role.DRIVER || user.role === Role.WAREHOUSE_TABLET) &&
        document.createdBy !== user.id
      ) {
        throw new ForbiddenException(
          'Solo puedes acceder a archivos de documentos creados desde tu perfil.',
        );
      }
      if (
        mode === 'write' &&
        (user.role === Role.DRIVER || user.role === Role.WAREHOUSE_TABLET) &&
        document.status !== DocumentStatus.DRAFT
      ) {
        throw new ForbiddenException(
          'Solo puedes añadir archivos a solicitudes pendientes de aprobación creadas desde tu perfil.',
        );
      }
      return;
    }

    if (entityType === 'EMPLOYEE') {
      const found = await this.prisma.employee.findUnique({
        where: { id: entityId },
        select: { id: true },
      });
      if (!found) throw new NotFoundException('Employee not found');
      return;
    }

    if (entityType === 'VEHICLE') {
      const found = await this.prisma.vehicle.findUnique({
        where: { id: entityId },
        select: { id: true },
      });
      if (!found) throw new NotFoundException('Vehicle not found');
      return;
    }

    if (entityType === 'CUSTOMER') {
      const found = await this.prisma.customer.findUnique({
        where: { id: entityId },
        select: { id: true },
      });
      if (!found) throw new NotFoundException('Customer not found');
      return;
    }

    if (entityType === 'WAREHOUSE') {
      const found = await this.prisma.warehouse.findUnique({
        where: { id: entityId },
        select: { id: true, type: true },
      });
      if (!found) throw new NotFoundException('Proveedor no encontrado');
      if (found.type !== 'ALLY') {
        throw new BadRequestException(
          'La bodega seleccionada no es un proveedor',
        );
      }
      return;
    }

    if (entityType === 'SKU') {
      const found = await this.prisma.sku.findUnique({
        where: { id: entityId },
        select: { id: true },
      });
      if (!found) throw new NotFoundException('Referencia no encontrada');
      return;
    }

    if (entityType === 'ASSET') {
      const found = await this.prisma.asset.findUnique({
        where: { id: entityId },
        select: { id: true },
      });
      if (!found) throw new NotFoundException('Asset not found');
      return;
    }

    throw new BadRequestException('Invalid file entity type');
  }

  private validateFile(file: UploadedBusinessFile) {
    if (!file.buffer?.length) {
      throw new BadRequestException('File is empty');
    }
    if (file.size > MAX_FILE_SIZE_BYTES) {
      throw new BadRequestException('Files must be 100 MB or smaller');
    }
    if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
      throw new BadRequestException('File type is not allowed');
    }
    if (!this.hasExpectedSignature(file.buffer, file.mimetype)) {
      throw new BadRequestException(
        'File content does not match the declared type',
      );
    }
  }

  private createImageThumbnail(buffer: Buffer) {
    return sharp(buffer)
      .rotate()
      .resize({
        width: IMAGE_THUMBNAIL_DIMENSION,
        height: IMAGE_THUMBNAIL_DIMENSION,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: IMAGE_THUMBNAIL_WEBP_QUALITY, effort: 4 })
      .toBuffer();
  }

  private hasExpectedSignature(buffer: Buffer, mimetype: string) {
    if (mimetype === 'image/png') {
      return buffer
        .subarray(0, 8)
        .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    }
    if (mimetype === 'image/jpeg') {
      return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    }
    if (mimetype === 'image/webp') {
      return (
        buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buffer.subarray(8, 12).toString('ascii') === 'WEBP'
      );
    }
    if (mimetype === 'application/pdf') {
      return buffer.subarray(0, 4).toString('ascii') === '%PDF';
    }
    if (mimetype.includes('openxmlformats-officedocument')) {
      return buffer.subarray(0, 2).toString('ascii') === 'PK';
    }
    if (
      mimetype === 'application/msword' ||
      mimetype === 'application/vnd.ms-excel'
    ) {
      return buffer
        .subarray(0, 4)
        .equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]));
    }
    return mimetype === 'text/plain' || mimetype === 'text/csv';
  }

  private parseOptionalDate(value: string | undefined, fieldName: string) {
    const raw = value?.trim();
    if (!raw) return null;
    const parsed = new Date(raw.length === 10 ? `${raw}T12:00:00.000Z` : raw);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(`${fieldName} is invalid`);
    }
    return parsed;
  }

  private formatCategoryLabel(value: string) {
    if (value === 'INTERNAL_SOURCE_DOCUMENT') {
      return 'Documento interno de bodega';
    }
    return value
      .toLowerCase()
      .split('_')
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ');
  }

  private inferExtension(fileName: string) {
    const match = fileName
      .trim()
      .toLowerCase()
      .match(/\.([a-z0-9]{1,8})$/);
    return match?.[1] ?? 'bin';
  }

  private sanitizeMetadataValue(value: string) {
    return value.replace(/[^\x20-\x7e]/g, '').slice(0, 256);
  }

  private createR2Client(config: ReturnType<FilesService['getR2Config']>) {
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

    return {
      accountId,
      accessKeyId,
      secretAccessKey,
      bucket,
      publicBaseUrl,
    };
  }
}
