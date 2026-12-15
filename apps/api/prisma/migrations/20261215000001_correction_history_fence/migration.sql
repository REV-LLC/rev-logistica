BEGIN;

-- READ COMMITTED writers do not participate in PostgreSQL SSI predicate tracking.
-- Touch one row at commit so the correcting SERIALIZABLE transaction can detect
-- a writer that committed while it waited on a stock/site/document lock.
-- Ordinary SERIALIZABLE transactions already participate in SSI and do not need
-- this extra write. RC transactions touch it once, after their business writes.
INSERT INTO "InventoryCorrectionEpoch" (id, version) VALUES ('history', 0)
ON CONFLICT (id) DO NOTHING;

CREATE OR REPLACE FUNCTION rev_correction_history_fence() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('transaction_isolation') = 'serializable'
     OR current_setting('rev.correction_history_fenced', true) = 'yes' THEN
    RETURN NULL;
  END IF;
  INSERT INTO "InventoryCorrectionEpoch" (id, version) VALUES ('history', 1)
  ON CONFLICT (id) DO UPDATE SET version = "InventoryCorrectionEpoch".version + 1;
  PERFORM set_config('rev.correction_history_fenced', 'yes', true);
  RETURN NULL;
END $$;

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'Document', 'DocumentItem', 'StockLedger', 'CustomerWorksite', 'Customer',
    'Project', 'Warehouse', 'Sku', 'Asset', 'FileObject', 'AnnexDraft',
    'AnnexDraftRevision', 'CommercialProfile', 'CommercialProfileRevision',
    'AppSetting', 'EquipmentConfiguration', 'EquipmentConfigurationEntry',
    'AccessoryBalance', 'AccessoryMovement', 'LegacyEquipmentOrigin',
    'ProviderReceiptItem'
  ] LOOP
    IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgname = 'rev_correction_history_fence'
      AND tgrelid = format('%I', table_name)::regclass) THEN
      EXECUTE format('CREATE CONSTRAINT TRIGGER rev_correction_history_fence
        AFTER INSERT OR UPDATE OR DELETE ON %I DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION rev_correction_history_fence()', table_name);
    END IF;
  END LOOP;
END $$;

COMMIT;
