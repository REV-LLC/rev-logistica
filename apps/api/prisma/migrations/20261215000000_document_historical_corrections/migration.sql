ALTER TABLE "Document" ADD COLUMN "correctionVersion" INTEGER NOT NULL DEFAULT 0;
CREATE TABLE "DocumentCorrection" (
  "id" TEXT NOT NULL,
  "documentId" TEXT NOT NULL,
  "createdBy" TEXT NOT NULL,
  "requestId" TEXT NOT NULL,
  "actorLabel" TEXT NOT NULL,
  "reason" VARCHAR(2000) NOT NULL,
  "request" JSONB NOT NULL,
  "payloadHash" VARCHAR(64) NOT NULL,
  "fingerprint" VARCHAR(64) NOT NULL,
  "preview" JSONB NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PREVIEW',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "confirmedAt" TIMESTAMP(3),
  "appliedAt" TIMESTAMP(3),
  "stagedPdf" JSONB,
  "beforeState" JSONB,
  "afterState" JSONB,
  "result" JSONB,
  CONSTRAINT "DocumentCorrection_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "DocumentCorrection_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "DocumentCorrection_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "DocumentCorrection_status_check" CHECK ("status" IN ('PREVIEW','BLOCKED','APPLIED'))
);
CREATE UNIQUE INDEX "DocumentCorrection_createdBy_documentId_requestId_key" ON "DocumentCorrection"("createdBy","documentId","requestId");
CREATE INDEX "DocumentCorrection_documentId_status_createdAt_idx" ON "DocumentCorrection"("documentId","status","createdAt" DESC);
CREATE INDEX "DocumentCorrection_expiresAt_status_idx" ON "DocumentCorrection"("expiresAt","status");

ALTER TABLE "FileObject" ADD COLUMN "historicalEvidence" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "deletionPendingAt" TIMESTAMP(3);
CREATE TABLE "InventoryCorrectionEpoch" (
  "id" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "InventoryCorrectionEpoch_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "CustomerWorksite" ADD COLUMN "correctionVersion" INTEGER NOT NULL DEFAULT 0;
