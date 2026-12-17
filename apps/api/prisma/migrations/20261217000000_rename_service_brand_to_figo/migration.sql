UPDATE "AppSetting"
SET "value" = to_jsonb('FIGO'::text), "updatedAt" = CURRENT_TIMESTAMP
WHERE "key" = 'branding.service_name'
  AND lower(btrim("value" #>> '{}')) = 'finge';
