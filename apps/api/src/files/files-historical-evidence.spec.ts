import { ForbiddenException } from '@nestjs/common';
import { Role } from '@prisma/client';
import { FilesService } from './files.service';

describe('FilesService historical correction evidence', () => {
  function setup(
    overrides: Record<string, unknown> = {},
    correctionVersion = 1,
  ) {
    const events: string[] = [];
    const file = {
      id: 'file',
      documentId: 'document',
      entityType: 'DOCUMENT',
      entityId: 'document',
      objectKey: 'original/photo.png',
      fileType: 'PHOTO_EVIDENCE',
      historicalEvidence: false,
      deletionPendingAt: null as Date | null,
      ...overrides,
    };
    let exists = true;
    const document = {
      correctionVersion,
      status: 'CONFIRMED',
      createdBy: 'office',
    };
    const db = {
      whatsappReportEvidence: { count: jest.fn().mockResolvedValue(0) },
      whatsappInboundMessage: { count: jest.fn().mockResolvedValue(0) },
      document: { findUnique: jest.fn(async () => document) },
      fileObject: {
        findUnique: jest.fn(async () => (exists ? { ...file } : null)),
        update: jest.fn(async ({ data }) => {
          events.push('claim');
          Object.assign(file, data);
          return file;
        }),
        deleteMany: jest.fn(async () => {
          events.push('delete-row');
          exists = false;
          return { count: 1 };
        }),
      },
      $queryRaw: jest.fn(async () => {
        events.push('document-lock');
        return [{ id: 'document' }];
      }),
      $transaction: jest.fn(async (run: (tx: unknown) => unknown) => run(db)),
    };
    const service = new FilesService(db as never, {} as never, {} as never);
    const send = jest.fn(async () => {
      events.push('delete-object');
    });
    jest
      .spyOn(service as any, 'assertEntityAccess')
      .mockResolvedValue(undefined);
    jest
      .spyOn(service as any, 'getR2Config')
      .mockReturnValue({ bucket: 'isolated-fixture' });
    jest.spyOn(service as any, 'createR2Client').mockReturnValue({ send });
    return { service, db, file, events, send };
  }
  const office = { id: 'office', role: Role.OFFICE };

  it.each(['DRAFT', 'CONFIRMED', 'IN_PROGRESS'])(
    'evidence upload does not send an automatic draft email for %s documents',
    async (status) => {
      const prisma = {
        document: { findUnique: jest.fn().mockResolvedValue({ status }) },
      };
      const mail = {
        sendDraftIfNeeded: jest.fn().mockResolvedValue({ sent: true }),
      };
      const pdf = { refresh: jest.fn().mockResolvedValue(undefined) };
      const service = new FilesService(
        prisma as never,
        mail as never,
        pdf as never,
      );
      jest.spyOn(service, 'uploadEntityFiles').mockResolvedValue({ files: [] });
      await service.uploadDocumentEvidence('document', [], office);
      expect(pdf.refresh).toHaveBeenCalledWith('document');
      expect(mail.sendDraftIfNeeded).toHaveBeenCalledTimes(
        status === 'DRAFT' ? 1 : 0,
      );
    },
  );

  it.each([
    { historicalEvidence: true },
    { fileType: 'ARCHIVED_DOCUMENT_PDF' },
    { fileType: 'GENERATED_DOCUMENT_PDF' },
  ])(
    'protects original evidence and PDFs before contacting storage: %j',
    async (attributes) => {
      const { service, send, db } = setup(attributes);
      await expect(service.deleteFile('file', office)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(send).not.toHaveBeenCalled();
      expect(db.fileObject.deleteMany).not.toHaveBeenCalled();
      expect(db.$queryRaw).toHaveBeenCalledTimes(1);
    },
  );

  it('retention cannot delete an archived original', async () => {
    const { service, send } = setup({ fileType: 'ARCHIVED_DOCUMENT_PDF' });
    await expect(service.deleteFileForRetention('file')).rejects.toThrow(
      'debe conservarse',
    );
    expect(send).not.toHaveBeenCalled();
  });

  it('claims the document file under its lock before deletion and locks again to finish', async () => {
    const { service, events, file } = setup({}, 0);
    await expect(service.deleteFile('file', office)).resolves.toEqual({
      ok: true,
    });
    expect(events).toEqual([
      'document-lock',
      'claim',
      'delete-object',
      'delete-object',
      'document-lock',
      'delete-row',
    ]);
    expect(file.deletionPendingAt).toBeInstanceOf(Date);
  });

  it('keeps an interrupted deletion claimed and allows an idempotent retry', async () => {
    const { service, send, file, db } = setup({}, 0);
    send.mockRejectedValueOnce(new Error('storage unavailable') as never);
    await expect(service.deleteFile('file', office)).rejects.toThrow(
      'storage unavailable',
    );
    const claimedAt = file.deletionPendingAt;
    expect(claimedAt).toBeInstanceOf(Date);
    expect(db.fileObject.deleteMany).not.toHaveBeenCalled();
    await expect(service.deleteFile('file', office)).resolves.toEqual({
      ok: true,
    });
    expect(file.deletionPendingAt).toEqual(claimedAt);
  });

  it('rechecks driver draft ownership inside the document lock', async () => {
    const { service, send } = setup({}, 0);
    await expect(
      service.deleteFile('file', { id: 'driver', role: Role.DRIVER }),
    ).rejects.toThrow('tus borradores');
    expect(send).not.toHaveBeenCalled();
  });
});
