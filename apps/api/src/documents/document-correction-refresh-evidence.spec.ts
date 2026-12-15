import { DocumentPdfSnapshotService } from './document-pdf-snapshot.service';
import {
  DocumentPdfService,
  type SharedDocument,
} from './document-pdf.service';

/** Historical corrections must never silently lose original evidence during later reprints. */
describe('refresh of a historically corrected document', () => {
  it.each(['PHOTO_EVIDENCE', 'SIGNATURE_RECEIVED'])(
    'preserves the stored PDF when original %s cannot be loaded, even if its audit trace is missing',
    async (fileType) => {
      const document: SharedDocument & { id: string; createdBy: string } = {
        id: 'qa-corrected-document',
        createdBy: 'qa-original-author',
        correctionVersion: 1,
        type: 'REMISSION',
        status: 'CONFIRMED',
        consecutive: 'QA-CORRECTED',
        createdAt: new Date('2026-09-08T13:37:00Z'),
        docDate: new Date('2026-09-08T13:37:00Z'),
        items: [],
        files: [
          {
            fileType,
            storageKey: 'data:image/png;base64,invalid',
            originalName: 'original.png',
            mimeType: 'image/png',
          },
        ],
      };
      const prisma = {
        $transaction: jest.fn(),
        fileObject: {
          updateMany: jest.fn(),
          create: jest.fn(),
          deleteMany: jest.fn(),
        },
      };
      const renderer = new DocumentPdfService();
      const render = jest.spyOn(renderer, 'render');
      const service = new DocumentPdfSnapshotService(prisma as never, renderer);
      jest.spyOn(service, 'loadDocument').mockResolvedValue(document);
      const send = jest.fn();
      // Explicit QA configuration avoids reading credentials or contacting any external storage.
      (service as any).getR2Config = () => ({
        bucket: 'qa-never-sent',
        publicBaseUrl: 'https://qa.invalid',
      });
      (service as any).createR2Client = () => ({ send });
      await expect(service.refresh(document.id)).rejects.toThrow(
        'No se pudieron conservar todas las fotos y la firma originales',
      );
      expect(render).toHaveBeenCalledWith(document, {
        requireAllEvidence: true,
      });
      expect(send).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.fileObject.create).not.toHaveBeenCalled();
      expect(prisma.fileObject.updateMany).not.toHaveBeenCalled();
      expect(prisma.fileObject.deleteMany).not.toHaveBeenCalled();
    },
  );
});
