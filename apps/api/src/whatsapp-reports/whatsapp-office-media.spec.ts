import sharp from 'sharp';
import { prepareOfficeMedia } from './whatsapp-office-media';
describe('Office attachments', () => {
  it('normalizes a large photo to a bounded JPEG without metadata', async () => {
    const buffer = await sharp({
      create: { width: 2500, height: 1800, channels: 3, background: 'blue' },
    })
      .png()
      .toBuffer();
    const file = await prepareOfficeMedia({
      buffer,
      size: buffer.length,
      mimetype: 'image/png',
      originalname: '../Equipo.png',
    });
    const meta = await sharp(file.buffer).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.width).toBeLessThanOrEqual(1600);
    expect(meta.height).toBeLessThanOrEqual(1600);
    expect(meta.exif).toBeUndefined();
    expect(file.filename).toBe('Equipo.jpg');
    expect(file.size).toBeLessThan(5 * 1024 * 1024);
    expect(file.sha256).toHaveLength(64);
  });
  it('retains PDF bytes with a safe filename and stable identity', async () => {
    const buffer = Buffer.from('%PDF-1.7 QA'),
      input = {
        buffer,
        size: buffer.length,
        mimetype: 'application/pdf',
        originalname: '../../Contrato.exe',
      };
    const file = await prepareOfficeMedia(input);
    expect(file.type).toBe('document');
    expect(file.filename).toBe('Contrato.pdf');
    expect(file.buffer).toEqual(buffer);
    expect((await prepareOfficeMedia(input)).sha256).toBe(file.sha256);
  });
  it.each([
    ['image/png', 'not a photo'],
    ['text/html', '<html>not a document</html>'],
    ['application/pdf', 'not a PDF'],
  ])('rejects mismatched or unsupported %s', async (mimetype, text) => {
    const buffer = Buffer.from(text);
    await expect(
      prepareOfficeMedia({
        buffer,
        size: buffer.length,
        mimetype,
        originalname: 'fake.pdf',
      }),
    ).rejects.toThrow();
  });
  it('rejects large uploads before decoding or sending', async () => {
    const buffer = Buffer.alloc(20 * 1024 * 1024 + 1);
    await expect(
      prepareOfficeMedia({
        buffer,
        size: buffer.length,
        mimetype: 'application/pdf',
        originalname: 'large.pdf',
      }),
    ).rejects.toThrow('20 MB');
  });
});
