ALTER TABLE "WhatsappOfficeMessage"
 ADD COLUMN "type" TEXT NOT NULL DEFAULT 'text',
 ADD COLUMN "mediaId" TEXT,
 ADD COLUMN "mediaFilename" TEXT,
 ADD COLUMN "mimeType" TEXT,
 ADD COLUMN "mediaSha256" TEXT,
 ADD COLUMN "mediaSize" INTEGER;
ALTER TABLE "WhatsappOfficeMessage" DROP CONSTRAINT "WhatsappOfficeMessage_text_check";
ALTER TABLE "WhatsappOfficeMessage" ADD CONSTRAINT "WhatsappOfficeMessage_text_check" CHECK (
 ("type"='text' AND length("text") BETWEEN 1 AND 4000 AND "mediaSha256" IS NULL AND "mediaFilename" IS NULL AND "mimeType" IS NULL AND "mediaSize" IS NULL AND "mediaId" IS NULL)
 OR ("type" IN ('image','document') AND length("text") BETWEEN 0 AND 1024 AND "mediaSha256" IS NOT NULL AND "mediaFilename" IS NOT NULL AND "mimeType" IS NOT NULL AND "mediaSize" IS NOT NULL AND "mediaSize" BETWEEN 1 AND 20971520)
);
CREATE INDEX "WhatsappInboundMessage_phoneNumberId_createdAt_id_idx" ON "WhatsappInboundMessage"("phoneNumberId","createdAt","id");
