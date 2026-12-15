import { HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { ConflictException } from '@nestjs/common';
import { inflateSync } from 'node:zlib';
import sharp from 'sharp';
import {
  ARCHIVED_DOCUMENT_PDF,
  CORRECTION_ORIGINAL_PDF_CATEGORY,
  DocumentPdfSnapshotService,
  GENERATED_DOCUMENT_PDF,
  GENERATED_DOCUMENT_PDF_CATEGORY,
  type StagedDocumentPdf,
} from './document-pdf-snapshot.service';
import {
  buildHistoricalCorrectionText,
  DocumentPdfService,
  type SharedDocument,
} from './document-pdf.service';

const correction = {
  id: 'correction-1',
  reason: 'La remisión física identifica la obra destino correcta.',
  actor: 'Ana Oficina',
  authorizedAt: '2026-12-15T15:00:00.000Z',
};
const document = (): SharedDocument & { id: string; createdBy: string } => ({
  id: 'doc-1',
  createdBy: 'original-author',
  correctionVersion: 0,
  type: 'REMISSION',
  status: 'CONFIRMED',
  consecutive: 'RM-TEST-000001',
  createdAt: new Date('2026-09-09T13:37:00.000Z'),
  docDate: new Date('2026-09-09T13:37:00.000Z'),
  notes: 'Nota original',
  customerWorksite: {
    alias: 'UNICENTRO',
    customer: { name: 'CLIENTE AISLADO' },
    worksite: { name: 'UNICENTRO', address: 'Dirección original' },
  },
  items: [
    {
      quantity: 28,
      requestedTag: null,
      conditionNote: null,
      sku: { name: 'PLAQUETA' },
      asset: null,
    },
  ],
  files: [],
});
const staged = (original = false): StagedDocumentPdf => ({
  documentId: 'doc-1',
  entityType: 'DOCUMENT',
  entityId: 'doc-1',
  fileType: GENERATED_DOCUMENT_PDF,
  category: GENERATED_DOCUMENT_PDF_CATEGORY,
  displayName: 'remision-RM-TEST-000001.pdf',
  originalName: 'remision-RM-TEST-000001.pdf',
  objectKey: `document/doc-1/corrections/correction-1${original ? '-original' : ''}.pdf`,
  storageKey: `https://files.test/document/doc-1/corrections/correction-1${original ? '-original' : ''}.pdf`,
  storageProvider: 'R2',
  mimeType: 'application/pdf',
  sizeBytes: 123,
  createdBy: 'office-user',
});
function fixture(initialFiles: Array<Record<string, unknown>> = []) {
  let files = structuredClone(initialFiles);
  const state = { status: 'CONFIRMED', correctionVersion: 0 };
  const objects = new Map<
    string,
    { metadata: Record<string, string>; buffer: Buffer; contentType: string }
  >();
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'doc-1' }]),
    document: {
      findUnique: jest.fn().mockImplementation(async () => ({ ...state })),
    },
    fileObject: {
      findMany: jest
        .fn()
        .mockImplementation(async ({ where }) =>
          files
            .filter(
              (file) =>
                file.documentId === where.documentId &&
                file.fileType === where.fileType,
            )
            .map((file) => ({ ...file })),
        ),
      updateMany: jest.fn().mockImplementation(async ({ where, data }) => {
        const matches = files.filter(
          (file) =>
            file.documentId === where.documentId &&
            file.fileType === where.fileType,
        );
        matches.forEach((file) => Object.assign(file, data));
        return { count: matches.length };
      }),
      deleteMany: jest.fn().mockImplementation(async ({ where }) => {
        files = files.filter(
          (file) =>
            !(
              file.documentId === where.documentId &&
              file.fileType === where.fileType
            ),
        );
        return { count: 1 };
      }),
      create: jest.fn().mockImplementation(async ({ data }) => {
        const value = { id: `pdf-${files.length + 1}`, ...data };
        files.push(value);
        return { ...value };
      }),
    },
  };
  const prisma = {
    ...tx,
    $transaction: jest.fn().mockImplementation(async (run) => {
      const before = structuredClone(files);
      try {
        return await run(tx);
      } catch (error) {
        files = before;
        throw error;
      }
    }),
  };
  const pdf = {
    render: jest.fn().mockResolvedValue(Buffer.from('%PDF-content')),
    fileName: jest.fn().mockReturnValue('remision-RM-TEST-000001.pdf'),
  };
  const service = new DocumentPdfSnapshotService(prisma as never, pdf as never);
  const send = jest.fn().mockImplementation(async (command) => {
    const key = command.input.Key as string;
    if (command instanceof HeadObjectCommand) {
      const object = objects.get(key);
      if (!object) throw { $metadata: { httpStatusCode: 404 } };
      return {
        Metadata: object.metadata,
        ContentLength: object.buffer.length,
        ContentType: object.contentType,
      };
    }
    if (command instanceof PutObjectCommand) {
      if (command.input.IfNoneMatch === '*' && objects.has(key))
        throw { $metadata: { httpStatusCode: 412 } };
      objects.set(key, {
        metadata: command.input.Metadata ?? {},
        buffer: command.input.Body as Buffer,
        contentType: command.input.ContentType ?? '',
      });
    }
    return {};
  });
  jest
    .spyOn(service as never, 'getR2Config')
    .mockReturnValue({
      bucket: 'test',
      publicBaseUrl: 'https://files.test',
      accountId: 'test',
      accessKeyId: 'fake',
      secretAccessKey: 'fake',
    } as never);
  jest
    .spyOn(service as never, 'createR2Client')
    .mockReturnValue({ send } as never);
  return { service, prisma, tx, pdf, send, state, objects, files: () => files };
}
const previous = () => ({
  id: 'original-pdf',
  documentId: 'doc-1',
  fileType: GENERATED_DOCUMENT_PDF,
  category: GENERATED_DOCUMENT_PDF_CATEGORY,
  storageKey: 'https://files.test/original.pdf',
  objectKey: 'document/doc-1/original.pdf',
  createdBy: 'original-author',
  createdAt: new Date('2026-09-09'),
  originalName: 'original.pdf',
  mimeType: 'application/pdf',
  sizeBytes: 4096,
});

describe('correction PDF storage protocol', () => {
  it('stages without database writes and an R2 failure never changes the original', async () => {
    const f = fixture([previous()]);
    f.send
      .mockImplementationOnce(async () => {
        throw { $metadata: { httpStatusCode: 404 } };
      })
      .mockRejectedValueOnce(new Error('R2 unavailable'));
    await expect(
      f.service.stageCorrection(document(), correction, 'office-user'),
    ).rejects.toThrow('R2 unavailable');
    expect(f.files()).toEqual([previous()]);
    expect(f.tx.fileObject.updateMany).not.toHaveBeenCalled();
    expect(f.tx.fileObject.create).not.toHaveBeenCalled();
    expect(f.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('reuses an immutable staged object, retaining actor/date and original evidence references', async () => {
    const f = fixture([previous()]);
    const doc = document();
    doc.files = [
      {
        fileType: 'PHOTO_EVIDENCE',
        displayName: 'Original',
        originalName: 'foto.jpg',
        storageKey: 'https://files.test/photo.jpg',
        mimeType: 'image/jpeg',
      },
    ];
    const first = await f.service.stageCorrection(
      doc,
      correction,
      'office-user',
    );
    const second = await f.service.stageCorrection(
      { ...doc },
      { ...correction },
      'office-user',
    );
    expect(second).toEqual(first);
    expect(f.pdf.render).toHaveBeenCalledTimes(1);
    expect(f.pdf.render).toHaveBeenCalledWith(
      expect.objectContaining({
        files: doc.files,
        docDate: doc.docDate,
        correction,
      }),
      { requireAllEvidence: true },
    );
    expect(doc.correction).toBeUndefined();
    const writes = f.send.mock.calls
      .map((call) => call[0])
      .filter((command) => command instanceof PutObjectCommand);
    expect(writes).toHaveLength(1);
    expect(writes[0].input.IfNoneMatch).toBe('*');
    await expect(
      f.service.stageCorrection(
        doc,
        { ...correction, reason: 'Otro cambio' },
        'office-user',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(f.files()).toEqual([previous()]);
  });

  it('recovers an upload whose response was lost without rendering or overwriting it again', async () => {
    const f = fixture([previous()]);
    const send = f.send.getMockImplementation()!;
    let loseResponse = true;
    f.send.mockImplementation(async (command) => {
      const result = await send(command);
      if (command instanceof PutObjectCommand && loseResponse) {
        loseResponse = false;
        throw new Error('response lost after upload');
      }
      return result;
    });
    await expect(
      f.service.stageCorrection(document(), correction, 'office-user'),
    ).rejects.toThrow('response lost');
    const retry = await f.service.stageCorrection(
      document(),
      correction,
      'office-user',
    );
    expect(retry.objectKey).toBe('document/doc-1/corrections/correction-1.pdf');
    expect(f.pdf.render).toHaveBeenCalledTimes(1);
    expect(f.objects.size).toBe(1);
    expect(f.files()).toEqual([previous()]);
  });

  it('concurrent staging uses the single winning object instead of overwriting it', async () => {
    const f = fixture();
    const results = await Promise.all([
      f.service.stageCorrection(document(), correction, 'office-user'),
      f.service.stageCorrection(document(), correction, 'office-user'),
    ]);
    expect(results[0]).toEqual(results[1]);
    expect(f.objects.size).toBe(1);
    expect(
      f.send.mock.calls.filter(
        ([command]) => command instanceof PutObjectCommand,
      ),
    ).toHaveLength(2);
    expect(f.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('archives all prior active PDFs and preserves photos, signatures, URLs and original authors', async () => {
    const old = previous();
    const photo = {
      id: 'photo',
      documentId: 'doc-1',
      fileType: 'PHOTO_EVIDENCE',
      storageKey: 'https://files.test/photo.jpg',
    };
    const signature = {
      id: 'signature',
      documentId: 'doc-1',
      fileType: 'SIGNATURE_RECEIVED',
      storageKey: 'https://files.test/signature.png',
    };
    const f = fixture([old, photo, signature]);
    const result = await f.prisma.$transaction((tx) =>
      f.service.publishCorrection(
        tx as never,
        'doc-1',
        staged(),
        correction.id,
        'office-user',
      ),
    );
    expect(result.archivedFileIds).toEqual(['original-pdf']);
    expect(f.files().find((file) => file.id === old.id)).toEqual({
      ...old,
      fileType: ARCHIVED_DOCUMENT_PDF,
      category: CORRECTION_ORIGINAL_PDF_CATEGORY,
    });
    expect(f.files()).toContainEqual(photo);
    expect(f.files()).toContainEqual(signature);
    expect(
      f.files().filter((file) => file.fileType === GENERATED_DOCUMENT_PDF),
    ).toHaveLength(1);
    expect(f.send).not.toHaveBeenCalled();
    expect(f.tx.fileObject.deleteMany).not.toHaveBeenCalled();
    const retry = await f.prisma.$transaction((tx) =>
      f.service.publishCorrection(
        tx as never,
        'doc-1',
        staged(),
        correction.id,
        'office-user',
      ),
    );
    expect(retry.id).toBe(result.id);
    expect(f.tx.fileObject.create).toHaveBeenCalledTimes(1);
  });

  it('requires and archives a prepared before-state when an import had no original PDF', async () => {
    const f = fixture();
    await expect(
      f.service.publishCorrection(
        f.tx as never,
        'doc-1',
        staged(),
        correction.id,
        'office-user',
      ),
    ).rejects.toThrow('original');
    expect(f.files()).toEqual([]);
    const original = await f.service.stageCorrectionOriginal(
      document(),
      correction.id,
      'office-user',
    );
    expect(original.objectKey).toBe(
      'document/doc-1/corrections/correction-1-original.pdf',
    );
    const result = await f.service.publishCorrection(
      f.tx as never,
      'doc-1',
      staged(),
      correction.id,
      'office-user',
      original,
    );
    expect(result.archivedFileIds).toHaveLength(1);
    expect(
      f.files().find((file) => file.id === result.archivedFileIds[0]),
    ).toMatchObject({
      fileType: ARCHIVED_DOCUMENT_PDF,
      objectKey: original.objectKey,
    });
  });

  it('rolls back the archive pointer if the new active PDF record fails to persist', async () => {
    const f = fixture([previous()]);
    f.tx.fileObject.create.mockRejectedValueOnce(new Error('write failed'));
    await expect(
      f.prisma.$transaction((tx) =>
        f.service.publishCorrection(
          tx as never,
          'doc-1',
          staged(),
          correction.id,
          'office-user',
        ),
      ),
    ).rejects.toThrow('write failed');
    expect(f.files()).toEqual([previous()]);
    expect(f.send).not.toHaveBeenCalled();
  });

  it('a refresh rendered before a concurrent correction cannot replace its PDF', async () => {
    const f = fixture([previous()]);
    jest.spyOn(f.service, 'loadDocument').mockResolvedValue(document());
    f.pdf.render.mockImplementation(async () => {
      f.state.correctionVersion = 1;
      return Buffer.from('%PDF-obsolete');
    });
    await expect(f.service.refresh('doc-1')).rejects.toThrow('cambió');
    expect(f.files()).toEqual([previous()]);
    expect(f.tx.fileObject.updateMany).not.toHaveBeenCalled();
    expect(f.tx.fileObject.deleteMany).not.toHaveBeenCalled();
  });

  it('later confirmed refreshes keep previous correction PDFs instead of deleting their objects', async () => {
    const f = fixture([previous()]);
    jest
      .spyOn(f.service, 'loadDocument')
      .mockResolvedValue({ ...document(), correction });
    await f.service.refresh('doc-1');
    expect(f.files().find((file) => file.id === 'original-pdf')).toMatchObject({
      fileType: ARCHIVED_DOCUMENT_PDF,
      storageKey: previous().storageKey,
      objectKey: previous().objectKey,
    });
    expect(
      f.send.mock.calls.every(
        ([command]) => command instanceof PutObjectCommand,
      ),
    ).toBe(true);
    expect(f.tx.fileObject.deleteMany).not.toHaveBeenCalled();
  });

  it('draft refreshes retain ordinary cleanup while leaving evidence alone', async () => {
    const photo = {
      id: 'photo',
      documentId: 'doc-1',
      fileType: 'PHOTO_EVIDENCE',
      storageKey: 'https://files.test/photo.jpg',
    };
    const f = fixture([previous(), photo]);
    f.state.status = 'DRAFT';
    jest
      .spyOn(f.service, 'loadDocument')
      .mockResolvedValue({ ...document(), status: 'DRAFT' });
    await f.service.refresh('doc-1');
    expect(f.tx.fileObject.deleteMany).toHaveBeenCalled();
    expect(f.files()).toContainEqual(photo);
    expect(f.files().some((file) => file.id === 'original-pdf')).toBe(false);
    expect(
      f.send.mock.calls.some(
        ([command]) => command.constructor.name === 'DeleteObjectCommand',
      ),
    ).toBe(true);
  });

  it('rejects staged metadata for another document before touching database pointers', async () => {
    const f = fixture([previous()]);
    await expect(
      f.service.publishCorrection(
        f.tx as never,
        'doc-1',
        { ...staged(), documentId: 'other' },
        correction.id,
        'office-user',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(f.tx.$queryRaw).not.toHaveBeenCalled();
    expect(f.files()).toEqual([previous()]);
  });

  it('loads employees and the latest applied trace through the caller transaction', async () => {
    const f = fixture();
    const tx = {
      document: {
        findUnique: jest
          .fn()
          .mockResolvedValue({
            ...document(),
            notes: 'Conductor: aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            creator: { email: 'creator@example.test', employee: null },
            performedByEmployeeName: null,
            corrections: [
              {
                ...correction,
                actorLabel: correction.actor,
                confirmedAt: new Date(correction.authorizedAt),
                appliedAt: new Date(correction.authorizedAt),
                createdAt: new Date(correction.authorizedAt),
              },
            ],
          }),
      },
      employee: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            {
              id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
              name: 'Carlos',
              lastName: 'Conductor',
            },
          ]),
      },
    };
    const loaded = await f.service.loadDocument('doc-1', tx as never);
    expect(loaded.correction).toEqual(correction);
    expect(tx.document.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          correctionVersion: true,
          corrections: expect.objectContaining({
            where: { status: 'APPLIED' },
          }),
        }),
      }),
    );
    expect(tx.employee.findMany).toHaveBeenCalled();
    expect(f.tx.document.findUnique).not.toHaveBeenCalled();
  });
});

describe('correction PDF representation', () => {
  const decodedPdf = (buffer: Buffer) =>
    [
      ...buffer
        .toString('latin1')
        .matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g),
    ]
      .map((match) => {
        try {
          return inflateSync(Buffer.from(match[1], 'latin1')).toString(
            'latin1',
          );
        } catch {
          return '';
        }
      })
      .flatMap((stream) =>
        [...stream.matchAll(/<([a-f0-9]+)>/g)].map((match) =>
          Buffer.from(match[1], 'hex').toString('latin1'),
        ),
      )
      .join('');

  it('renders correction identity, reason and authorization separately from the original document date', async () => {
    const service = new DocumentPdfService();
    const doc = document();
    const buffer = await service.render({ ...doc, correction });
    const text = decodedPdf(buffer);
    for (const value of [
      'CORRECCIÓN HISTÓRICA',
      'RM-TEST-000001',
      'correction-1',
      'Ana Oficina',
      '09/09/2026',
      '15/12/2026',
      'nueva entrega',
      'UNICENTRO',
    ])
      expect(text).toContain(value);
    expect(doc.docDate.toISOString()).toBe('2026-09-09T13:37:00.000Z');
    expect(buildHistoricalCorrectionText(correction)).toContain(
      correction.reason,
    );
  });

  it('keeps the original signature and all photos in a corrected copy', async () => {
    const image = await sharp({
      create: { width: 200, height: 100, channels: 4, background: '#5588aa' },
    })
      .png()
      .toBuffer();
    const storageKey = `data:image/png;base64,${image.toString('base64')}`;
    const files = [
      'SIGNATURE_RECEIVED',
      'PHOTO_EVIDENCE',
      'PHOTO_EVIDENCE',
    ].map((fileType, index) => ({
      fileType,
      displayName: `Original ${index}`,
      originalName: 'original.png',
      storageKey,
      mimeType: 'image/png',
    }));
    const buffer = await new DocumentPdfService().render({
      ...document(),
      correction,
      files,
    });
    expect(
      buffer.toString('latin1').match(/\/Subtype \/Image/g)?.length,
    ).toBeGreaterThanOrEqual(3);
    expect(decodedPdf(buffer)).toContain('Original 1');
    expect(decodedPdf(buffer)).toContain('Original 2');
    const pages =
      buffer.toString('latin1').match(/\/Type \/Page\b/g)?.length ?? 0;
    expect(
      (decodedPdf(buffer).match(/Corrección histórica: correction-1/g) ?? [])
        .length,
    ).toBe(pages);
  });

  it('fails correction generation instead of silently dropping unavailable evidence', async () => {
    for (const fileType of ['PHOTO_EVIDENCE', 'SIGNATURE_RECEIVED']) {
      const files = [
        {
          fileType,
          displayName: 'Original',
          originalName: 'original.png',
          storageKey: 'data:image/png;base64,invalid',
          mimeType: 'image/png',
        },
      ];
      await expect(
        new DocumentPdfService().render({ ...document(), correction, files }),
      ).rejects.toThrow('conservar');
    }
    await expect(
      new DocumentPdfService().render(document(), { requireAllEvidence: true }),
    ).resolves.toBeInstanceOf(Buffer);
  });
});
