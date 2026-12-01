ALTER TABLE "WhatsappInboundMessage" ADD COLUMN "contextMessageId" TEXT;
CREATE TABLE "WhatsappPrivateOpening" (
 "id" TEXT NOT NULL,
 "phone" TEXT NOT NULL,
 "phoneNumberId" TEXT NOT NULL,
 "templateName" TEXT NOT NULL,
 "templateLanguage" TEXT NOT NULL,
 "openingText" TEXT NOT NULL,
 "bodyText" TEXT NOT NULL,
 "buttonToken" TEXT NOT NULL,
 "createdByUserId" TEXT NOT NULL,
 "authorName" TEXT NOT NULL,
 "consentConfirmedAt" TIMESTAMP(3) NOT NULL,
 "status" TEXT NOT NULL DEFAULT 'WAITING_APPROVAL',
 "nextCheckAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "openingMessageId" TEXT,
 "openingProviderMessageId" TEXT,
 "replyMessageId" TEXT,
 "triggerMessageId" TEXT,
 "openedAt" TIMESTAMP(3),
 "expiresAt" TIMESTAMP(3) NOT NULL,
 "error" TEXT,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "WhatsappPrivateOpening_pkey" PRIMARY KEY ("id"),
 CONSTRAINT "WhatsappPrivateOpening_status_check" CHECK ("status" IN ('WAITING_APPROVAL','OPENING_SENDING','WAITING_CLICK','REPLY_SENDING','SENT','FAILED','UNCERTAIN','REJECTED','EXPIRED','CANCELLED')),
 CONSTRAINT "WhatsappPrivateOpening_content_check" CHECK (length("openingText") BETWEEN 1 AND 1024 AND length("bodyText") BETWEEN 1 AND 4000 AND "expiresAt">"createdAt" AND "phone" ~ '^[0-9]{10,15}$')
);
CREATE UNIQUE INDEX "WhatsappPrivateOpening_buttonToken_key" ON "WhatsappPrivateOpening"("buttonToken");
CREATE UNIQUE INDEX "WhatsappPrivateOpening_openingMessageId_key" ON "WhatsappPrivateOpening"("openingMessageId");
CREATE UNIQUE INDEX "WhatsappPrivateOpening_replyMessageId_key" ON "WhatsappPrivateOpening"("replyMessageId");
CREATE UNIQUE INDEX "WhatsappPrivateOpening_triggerMessageId_key" ON "WhatsappPrivateOpening"("triggerMessageId");
CREATE UNIQUE INDEX "WhatsappPrivateOpening_phoneNumberId_phone_templateName_key" ON "WhatsappPrivateOpening"("phoneNumberId","phone","templateName");
CREATE INDEX "WhatsappPrivateOpening_status_nextCheckAt_idx" ON "WhatsappPrivateOpening"("status","nextCheckAt");
