import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { UnauthorizedException } from '@nestjs/common';
import request from 'supertest';
import { CatalogController } from './catalog.controller';
import { CatalogPublicController } from './catalog-public.controller';
import { CatalogService } from './catalog.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';

describe('catalog HTTP permissions and validation', () => {
  let app: any;
  const catalog = {
    listOptions: jest.fn(async () => [
      {
        groupKey: 'CONTACT_TYPES',
        value: 'GENERAL',
        label: 'General',
        active: true,
      },
    ]),
    listPublicOptions: jest.fn(async () => [
      {
        groupKey: 'CONTACT_TYPES',
        value: 'GENERAL',
        label: 'General',
        active: true,
      },
    ]),
    listGroups: jest.fn(() => []),
    replaceOptions: jest.fn(async () => []),
  };
  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      controllers: [CatalogController, CatalogPublicController],
      providers: [RolesGuard, { provide: CatalogService, useValue: catalog }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: any) => {
          const req = context.switchToHttp().getRequest();
          if (!req.headers['x-test-role']) throw new UnauthorizedException();
          req.user = { role: req.headers['x-test-role'] };
          return true;
        },
      })
      .compile();
    app = mod.createNestApplication();
    await app.init();
  });
  afterAll(async () => app.close());
  beforeEach(() => jest.clearAllMocks());
  it('serves only the dedicated public contact catalog without a session', async () => {
    await request(app.getHttpServer())
      .get('/catalog/public/options')
      .expect(200);
    expect(catalog.listPublicOptions).toHaveBeenCalledTimes(1);
    expect(catalog.listOptions).not.toHaveBeenCalled();
    await request(app.getHttpServer()).get('/catalog/options').expect(401);
  });
  it.each(['ADMIN', 'OFFICE', 'DRIVER', 'OPERATOR', 'WAREHOUSE_TABLET'])(
    'allows %s to read form choices',
    async (role) => {
      await request(app.getHttpServer())
        .get('/catalog/options')
        .set('x-test-role', role)
        .expect(200);
    },
  );
  it('limits group administration to ADMIN', async () => {
    await request(app.getHttpServer())
      .get('/catalog/groups')
      .set('x-test-role', 'OFFICE')
      .expect(403);
    await request(app.getHttpServer())
      .put('/catalog/options/EQUIPMENT_FUELS')
      .set('x-test-role', 'OFFICE')
      .send({ options: [{ value: 'DIESEL', label: 'Diésel' }] })
      .expect(403);
    expect(catalog.replaceOptions).not.toHaveBeenCalled();
    await request(app.getHttpServer())
      .get('/catalog/groups')
      .set('x-test-role', 'ADMIN')
      .expect(200);
    await request(app.getHttpServer())
      .put('/catalog/options/EQUIPMENT_FUELS')
      .set('x-test-role', 'ADMIN')
      .send({ options: [{ value: 'DIESEL', label: 'Diésel' }] })
      .expect(200);
  });
  it('rejects unexpected fields before the service writes', async () => {
    await request(app.getHttpServer())
      .put('/catalog/options/EQUIPMENT_FUELS')
      .set('x-test-role', 'ADMIN')
      .send({ options: [{ value: 'DIESEL', role: 'ADMIN' }] })
      .expect(400);
    expect(catalog.replaceOptions).not.toHaveBeenCalled();
  });
});
