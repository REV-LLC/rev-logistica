BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rev_office_reader') THEN
    ALTER ROLE rev_office_reader NOLOGIN PASSWORD NULL;
  END IF;
END
$$;

DROP VIEW IF EXISTS
  rev_office.inventory_balances,
  rev_office.provider_prices,
  rev_office.movements,
  rev_office.document_items,
  rev_office.documents,
  rev_office.assets,
  rev_office.customer_worksites,
  rev_office.worksites,
  rev_office.customers,
  rev_office.warehouses,
  rev_office.owners,
  rev_office.catalog
RESTRICT;

DROP SCHEMA IF EXISTS rev_office RESTRICT;

COMMIT;
