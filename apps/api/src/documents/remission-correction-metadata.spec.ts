import { DocumentsService } from './documents.service';

describe('official PDF metadata after historical correction', () => {
  it('uses the active PDF after refresh and retains the correction result unchanged', async () => {
    const historical = {
      id: 'correction',
      reason: 'Corrección revisada',
      result: {
        pdf: { fileId: 'initial-corrected-pdf', archivedFileIds: ['original'] },
      },
    };
    const service = Object.create(DocumentsService.prototype) as any;
    service.prisma = {
      documentCorrection: {
        findFirst: jest.fn().mockResolvedValue(historical),
      },
      fileObject: {
        findFirst: jest.fn().mockResolvedValue({ id: 'current-refreshed-pdf' }),
      },
    };
    const value = await service.latestCorrectionMetadata('document');
    expect(value.pdf).toEqual({
      fileId: 'current-refreshed-pdf',
      archivedFileIds: ['original'],
    });
    expect(historical.result.pdf.fileId).toBe('initial-corrected-pdf');
    expect(service.prisma.fileObject.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { documentId: 'document', fileType: 'GENERATED_DOCUMENT_PDF' },
      }),
    );
  });

  it('does not announce an archived file as the current PDF if no active PDF exists', async () => {
    const service = Object.create(DocumentsService.prototype) as any;
    service.prisma = {
      documentCorrection: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ result: { pdf: { fileId: 'old' } } }),
      },
      fileObject: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    expect((await service.latestCorrectionMetadata('document')).pdf).toBeNull();
  });
});
