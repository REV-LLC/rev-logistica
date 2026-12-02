import { BadRequestException } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'pgsql-ast-parser';
import { CatalogService } from './catalog.service';
import { CATALOG_GROUP_DEFINITIONS } from './catalog-groups';

describe('application select catalog', () => {
  let rows: any[];
  let db: any;
  let service: CatalogService;
  beforeEach(() => {
    rows = [];
    db = {
      catalogOption: {
        findMany: jest.fn(async ({ where }) =>
          rows.filter((row) =>
            typeof where.groupKey === 'string'
              ? row.groupKey === where.groupKey
              : where.groupKey.in.includes(row.groupKey),
          ),
        ),
        deleteMany: jest.fn(async ({ where }) => {
          rows = rows.filter((row) => row.groupKey !== where.groupKey);
        }),
        createMany: jest.fn(async ({ data }) => {
          rows.push(...data);
        }),
      },
    };
    db.$transaction = jest.fn(async (callback) => callback(db));
    service = new CatalogService(db);
  });
  it('preserves process values separately from edited labels, order and inactive options', async () => {
    const result = await service.replaceOptions('CHARGE_TYPES', {
      options: [
        { value: 'HOUR', label: 'Horas de operación' },
        { value: 'DAY', label: 'Día calendario', active: false },
      ],
    });
    expect(result).toEqual([
      {
        groupKey: 'CHARGE_TYPES',
        value: 'HOUR',
        label: 'Horas de operación',
        active: true,
        sortOrder: 10,
      },
      {
        groupKey: 'CHARGE_TYPES',
        value: 'DAY',
        label: 'Día calendario',
        active: false,
        sortOrder: 20,
      },
    ]);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
  });
  it('rejects unknown groups, unsupported process codes, duplicate values and no active options before writing', async () => {
    for (const [key, options] of [
      ['UNKNOWN', [{ value: 'A' }]],
      ['CHARGE_TYPES', [{ value: 'WEEK' }]],
      ['EQUIPMENT_FUELS', [{ value: 'diesel' }, { value: 'DIESEL' }]],
      ['CHARGE_TYPES', [{ value: 'DAY', active: false }]],
    ] as Array<[string, any[]]>)
      await expect(
        service.replaceOptions(key, { options }),
      ).rejects.toBeInstanceOf(BadRequestException);
    expect(db.$transaction).not.toHaveBeenCalled();
  });
  it('exposes only configured contact types to the public form', async () => {
    rows = [
      { groupKey: 'CONTACT_TYPES', value: 'GENERAL' },
      { groupKey: 'ACCOUNT_ROLES', value: 'ADMIN' },
    ];
    expect(await service.listPublicOptions()).toEqual([rows[0]]);
  });
  it('seeds valid PostgreSQL and covers every fixed workflow option', () => {
    const sql = readFileSync(
      resolve(
        __dirname,
        '../../prisma/migrations/20261202160000_application_select_catalog/migration.sql',
      ),
      'utf8',
    );
    expect(() => parse(sql)).not.toThrow();
    const keys = CATALOG_GROUP_DEFINITIONS.map((group) => group.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const group of CATALOG_GROUP_DEFINITIONS.filter(
      (group) => group.values,
    )) {
      for (const value of group.values!)
        expect(sql).toContain(`'${group.key}', '${value.replace(/'/g, "''")}'`);
    }
  });
});
