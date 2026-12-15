BEGIN;
DO $$ DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['WorksiteTransfer','WorksiteTransferLine'] LOOP
    IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgname='rev_correction_history_fence' AND tgrelid=format('%I',table_name)::regclass) THEN
      EXECUTE format('CREATE CONSTRAINT TRIGGER rev_correction_history_fence AFTER INSERT OR UPDATE OR DELETE ON %I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rev_correction_history_fence()',table_name);
    END IF;
  END LOOP;
END $$;
DO $$ BEGIN
  IF NOT EXISTS(SELECT FROM pg_constraint WHERE conname='WorksiteTransfer_valid_state') THEN
    ALTER TABLE "WorksiteTransfer" ADD CONSTRAINT "WorksiteTransfer_valid_state" CHECK (
      "originSiteId"<>"destinationSiteId" AND mode IN ('CORRECTION','PHYSICAL') AND status IN ('DRAFT','IN_TRANSIT','ARRIVED','CORRECTED')
      AND (status<>'IN_TRANSIT' OR (mode='PHYSICAL' AND "departedAt" IS NOT NULL AND "arrivedAt" IS NULL))
      AND (status NOT IN ('ARRIVED','CORRECTED') OR ("arrivedAt" IS NOT NULL AND "departedAt" IS NOT NULL AND "arrivedAt">="departedAt"))
    );
  END IF;
  IF NOT EXISTS(SELECT FROM pg_constraint WHERE conname='WorksiteTransferLine_valid_quantity') THEN
    ALTER TABLE "WorksiteTransferLine" ADD CONSTRAINT "WorksiteTransferLine_valid_quantity" CHECK (
      quantity>0 AND "priorBillableDays">=0 AND "minimumDays">=0 AND ("assetId" IS NULL OR quantity=1)
    );
  END IF;
  IF NOT EXISTS(SELECT FROM pg_constraint WHERE conname='WorksiteTransferCommand_valid_phase') THEN
    ALTER TABLE "WorksiteTransferCommand" ADD CONSTRAINT "WorksiteTransferCommand_valid_phase" CHECK (phase IN ('DISPATCH','RECEIVE') AND status IN ('PREPARING','PREVIEW','BLOCKED','APPLIED'));
  END IF;
END $$;
COMMIT;
