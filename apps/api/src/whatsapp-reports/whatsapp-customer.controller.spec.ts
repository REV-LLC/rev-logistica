import { WhatsappOfficeService } from './whatsapp-office.service';
import { WhatsappCustomerProfilesService } from './whatsapp-customer-profiles.service';
import { INestApplication, UnauthorizedException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import sharp from 'sharp';
import { WhatsappCustomerController } from './whatsapp-customer.controller';
import { WhatsappCustomerService } from './whatsapp-customer.service';
import { WhatsappCloudService } from './whatsapp-cloud.service';
import { PrismaService } from '../prisma/prisma.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
describe('Customer chat access', () => {
  let app: INestApplication;
  const photoId = '11111111-2222-4333-8444-555555555555';
  const phone = '573001234567';
  const photoPath = `/whatsapp-customers/${phone}/messages/${photoId}/photo`;
  const cloud = { photo: jest.fn() };
  const inbound = { findFirst: jest.fn() };
  const service = {
    list: jest.fn().mockResolvedValue({ chats: [] }),
    detail: jest.fn().mockResolvedValue({}),
    review: jest.fn().mockResolvedValue({ ok: true }),
    assertCustomerPhone: jest.fn(),
    updates: jest
      .fn()
      .mockResolvedValue({ messages: [], cursor: 'empty', pendingChats: 0 }),
  };
  beforeAll(async () => {
    const m = await Test.createTestingModule({
      controllers: [WhatsappCustomerController],
      providers: [
        {
          provide: WhatsappOfficeService,
          useValue: {
            send: jest.fn().mockResolvedValue({ status: 'SENT' }),
            list: jest.fn().mockResolvedValue({ messages: [], before: null }),
          },
        },
        { provide: WhatsappCustomerService, useValue: service },
        {
          provide: WhatsappCustomerProfilesService,
          useValue: {
            customers: jest.fn().mockResolvedValue([]),
            worksites: jest.fn().mockResolvedValue([]),
            save: jest.fn().mockResolvedValue({ saved: true }),
          },
        },
        { provide: WhatsappCloudService, useValue: cloud },
        { provide: PrismaService, useValue: { whatsappInboundMessage: inbound } },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate(ctx: any) {
          const req = ctx.switchToHttp().getRequest();
          if (!req.headers['x-role']) throw new UnauthorizedException();
          req.user = { sub: 'qa-reviewer', role: req.headers['x-role'] };
          return true;
        },
      })
      .compile();
    app = m.createNestApplication();
    await app.init();
  });
  afterAll(() => app.close());
  it.each(['ADMIN', 'OFFICE'])(
    'permits %s to read and review',
    async (role) => {
      await request(app.getHttpServer())
        .get('/whatsapp-customers')
        .set('x-role', role)
        .expect(200);
      await request(app.getHttpServer())
        .patch('/whatsapp-customers/573001234567')
        .set('x-role', role)
        .send({
          notes: 'Llamar',
          paused: true,
          reviewedThrough: '2026-11-20T12:00:00.000Z',
        })
        .expect(200);
      expect(service.review).toHaveBeenCalledWith(
        '573001234567',
        expect.anything(),
        'qa-reviewer',
      );
    },
  );
  it.each(['DRIVER', 'OPERATOR', 'EMPLOYEE', 'WAREHOUSE_TABLET'])(
    'denies %s across list, detail, review and photos',
    async (role) => {
      for (const path of [
        '/whatsapp-customers',
        '/whatsapp-customers/573001234567',
        photoPath,
        `${photoPath}?download=1`,
      ])
        await request(app.getHttpServer())
          .get(path)
          .set('x-role', role)
          .expect(403);
      await request(app.getHttpServer())
        .patch('/whatsapp-customers/573001234567')
        .set('x-role', role)
        .send({ notes: '', paused: false })
        .expect(403);
    },
  );
  it('downloads the full-size validated image while keeping the chat preview small', async () => {
    const buffer = await sharp({
      create: { width: 1800, height: 1000, channels: 3, background: '#246075' },
    }).jpeg().toBuffer();
    inbound.findFirst.mockResolvedValue({ mediaId: '123456' });
    cloud.photo.mockResolvedValue({ buffer, mimetype: 'image/jpeg' });

    const download = await request(app.getHttpServer())
      .get(`${photoPath}?download=1`)
      .set('x-role', 'OFFICE')
      .expect('Content-Type', /image\/jpeg/)
      .expect('Cache-Control', 'private, no-store')
      .expect('Content-Disposition', `attachment; filename="whatsapp-${photoId}.jpg"`)
      .expect(200);
    expect(download.body).toEqual(buffer);
    expect(inbound.findFirst).toHaveBeenCalledWith({
      where: { id: photoId, phone, employeeId: null, type: 'image' },
    });
    expect(cloud.photo).toHaveBeenCalledWith('123456');

    const preview = await request(app.getHttpServer())
      .get(photoPath)
      .set('x-role', 'OFFICE')
      .expect(200);
    expect((await sharp(preview.body).metadata()).width).toBe(900);
    expect(preview.headers['content-disposition']).toBeUndefined();
  });

  it('does not fetch media for a photo outside the requested conversation or a missing photo', async () => {
    inbound.findFirst.mockResolvedValueOnce(null);
    cloud.photo.mockClear();
    await request(app.getHttpServer())
      .get(`${photoPath.replace(phone, '573009876543')}?download=1`)
      .set('x-role', 'ADMIN')
      .expect(404);
    expect(cloud.photo).not.toHaveBeenCalled();
    await request(app.getHttpServer()).get(`${photoPath}?download=1`).expect(401);
  });

  it.each(['ADMIN', 'OFFICE'])(
    'lets %s explicitly link a validated contact profile',
    async (role) => {
      await request(app.getHttpServer())
        .get('/whatsapp-customers/catalog/customers?search=obra')
        .set('x-role', role)
        .expect(200);
      await request(app.getHttpServer())
        .post('/whatsapp-customers/573001234567/profile')
        .set('x-role', role)
        .send({
          contactName: 'Juan QA',
          customerId: '11111111-2222-4333-8444-555555555555',
          version: 0,
        })
        .expect(201);
      await request(app.getHttpServer())
        .post('/whatsapp-customers/573001234567/profile')
        .set('x-role', role)
        .send({ contactName: 'X', customerId: 'bad', version: -1 })
        .expect(400);
    },
  );
  it.each(['DRIVER', 'OPERATOR', 'EMPLOYEE', 'WAREHOUSE_TABLET'])(
    'denies %s customer directories and profile creation',
    async (role) => {
      await request(app.getHttpServer())
        .get('/whatsapp-customers/catalog/customers')
        .set('x-role', role)
        .expect(403);
      await request(app.getHttpServer())
        .post('/whatsapp-customers/573001234567/profile')
        .set('x-role', role)
        .send({
          contactName: 'Juan QA',
          customerId: '11111111-2222-4333-8444-555555555555',
          version: 0,
        })
        .expect(403);
    },
  );
  it('rejects anonymous and malformed reviews', async () => {
    await request(app.getHttpServer()).get('/whatsapp-customers').expect(401);
    for (const body of [
      { notes: '', paused: 'false' },
      { notes: '', paused: false, customerId: 'forged' },
      { notes: '', paused: true, reviewedThrough: 'tomorrow' },
    ])
      await request(app.getHttpServer())
        .patch('/whatsapp-customers/573001234567')
        .set('x-role', 'ADMIN')
        .send(body)
        .expect(400);
  });
  it.each(['ADMIN', 'OFFICE'])(
    'allows %s to send a validated explicit reply',
    async (role) => {
      await request(app.getHttpServer())
        .post('/whatsapp-customers/573001234567/messages')
        .set('x-role', role)
        .send({
          id: '11111111-2222-4333-8444-555555555555',
          text: 'Mensaje de oficina',
        })
        .expect(201);
      await request(app.getHttpServer())
        .post('/whatsapp-customers/573001234567/messages')
        .set('x-role', role)
        .send({ id: 'invalid', text: '' })
        .expect(400);
    },
  );
  it.each(['DRIVER', 'OPERATOR', 'EMPLOYEE', 'WAREHOUSE_TABLET'])(
    'denies %s manual sending and outbound history',
    async (role) => {
      await request(app.getHttpServer())
        .post('/whatsapp-customers/573001234567/messages')
        .set('x-role', role)
        .send({ id: '11111111-2222-4333-8444-555555555555', text: 'No enviar' })
        .expect(403);
      await request(app.getHttpServer())
        .get('/whatsapp-customers/573001234567/office-messages')
        .set('x-role', role)
        .expect(403);
    },
  );
  it.each(['ADMIN', 'OFFICE'])(
    'allows %s to upload an explicit attachment and read the update feed',
    async (role) => {
      await request(app.getHttpServer())
        .post('/whatsapp-customers/573001234567/media')
        .set('x-role', role)
        .field('id', '11111111-2222-4333-8444-555555555555')
        .field('text', '')
        .attach('file', Buffer.from('%PDF-1.7 QA'), 'Contrato.pdf')
        .expect(201);
      await request(app.getHttpServer())
        .get('/whatsapp-customers/updates')
        .set('x-role', role)
        .expect(200);
      expect(service.updates).toHaveBeenCalled();
    },
  );
  it.each(['DRIVER', 'OPERATOR', 'EMPLOYEE', 'WAREHOUSE_TABLET'])(
    'denies %s uploads, attachments and message notifications',
    async (role) => {
      await request(app.getHttpServer())
        .post('/whatsapp-customers/573001234567/media')
        .set('x-role', role)
        .field('id', '11111111-2222-4333-8444-555555555555')
        .attach('file', Buffer.from('%PDF-1.7 QA'), 'Contrato.pdf')
        .expect(403);
      await request(app.getHttpServer())
        .get(
          '/whatsapp-customers/573001234567/office-messages/11111111-2222-4333-8444-555555555555/attachment',
        )
        .set('x-role', role)
        .expect(403);
      await request(app.getHttpServer())
        .get('/whatsapp-customers/updates')
        .set('x-role', role)
        .expect(403);
    },
  );
});
