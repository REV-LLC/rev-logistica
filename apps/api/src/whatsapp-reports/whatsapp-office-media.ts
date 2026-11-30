import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import {
  DOCUMENT_EXTENSIONS,
  MAX_DOCUMENT_BYTES,
  safeDownloadName,
  validDocument,
} from './whatsapp-document';
export type OfficeUpload = {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
};
export type OfficeMedia = {
  buffer: Buffer;
  type: 'image' | 'document';
  mime: string;
  filename: string;
  sha256: string;
  size: number;
};
export async function prepareOfficeMedia(
  file: OfficeUpload,
): Promise<OfficeMedia> {
  if (!file?.buffer?.length || file.buffer.length > MAX_DOCUMENT_BYTES)
    throw new BadRequestException(
      'Adjunta una foto o documento de hasta 20 MB.',
    );
  let buffer = file.buffer,
    mime = file.mimetype?.split(';')[0]?.trim().toLowerCase(),
    type: 'image' | 'document',
    filename: string;
  if (['image/jpeg', 'image/png', 'image/webp'].includes(mime)) {
    try {
      buffer = await sharp(buffer, { limitInputPixels: 40000000 })
        .rotate()
        .resize({
          width: 1600,
          height: 1600,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .jpeg({ quality: 82 })
        .toBuffer();
    } catch {
      throw new BadRequestException(
        'No se pudo leer la foto. Usa JPG, PNG o WebP.',
      );
    }
    if (buffer.length > 5 * 1024 * 1024)
      throw new BadRequestException('La foto supera el tamaño permitido.');
    type = 'image';
    mime = 'image/jpeg';
    filename = safeDownloadName(file.originalname, 'jpg');
  } else {
    if (!DOCUMENT_EXTENSIONS[mime] || !validDocument(buffer, mime))
      throw new BadRequestException(
        'Usa PDF, Word, Excel, PowerPoint o texto. El archivo debe coincidir con su formato.',
      );
    type = 'document';
    filename = safeDownloadName(file.originalname, DOCUMENT_EXTENSIONS[mime]);
  }
  return {
    buffer,
    type,
    mime,
    filename,
    size: buffer.length,
    sha256: createHash('sha256').update(buffer).digest('hex'),
  };
}
