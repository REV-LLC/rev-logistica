-- AlterTable
ALTER TABLE "DocumentItem" ADD COLUMN     "continuesRental" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "StockLedger" ADD COLUMN     "worksiteTransferId" TEXT;

-- CreateTable
CREATE TABLE "WorksiteTransfer" (
    "id" TEXT NOT NULL,
    "number" SERIAL NOT NULL,
    "mode" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "originSiteId" TEXT NOT NULL,
    "destinationSiteId" TEXT NOT NULL,
    "reason" VARCHAR(2000) NOT NULL,
    "createdBy" TEXT NOT NULL,
    "actorLabel" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "departedAt" TIMESTAMP(3),
    "arrivedAt" TIMESTAMP(3),
    "receivedBy" TEXT,
    "receivedAt" TIMESTAMP(3),
    "outboundDocumentId" TEXT,
    "inboundDocumentId" TEXT,

    CONSTRAINT "WorksiteTransfer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorksiteTransferLine" (
    "id" TEXT NOT NULL,
    "transferId" TEXT NOT NULL,
    "sourceLedgerId" TEXT NOT NULL,
    "sourceDocumentItemId" TEXT,
    "skuId" TEXT,
    "assetId" TEXT,
    "ownerWarehouseId" TEXT NOT NULL,
    "quantity" DECIMAL(20,6) NOT NULL,
    "originalEffectiveAt" TIMESTAMP(3) NOT NULL,
    "billingStartsOn" DATE NOT NULL,
    "minimumDays" INTEGER NOT NULL DEFAULT 0,
    "priorBillableDays" DECIMAL(14,6) NOT NULL DEFAULT 0,
    "commercialSnapshot" JSONB,
    "pricingSnapshot" JSONB NOT NULL,
    "sourceRules" JSONB NOT NULL,
    "sourceMetadata" JSONB NOT NULL,
    "outboundItemId" TEXT NOT NULL,
    "inboundItemId" TEXT,
    "outboundLedgerId" TEXT NOT NULL,
    "inboundLedgerId" TEXT,

    CONSTRAINT "WorksiteTransferLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorksiteTransferCommand" (
    "id" TEXT NOT NULL,
    "transferId" TEXT NOT NULL,
    "phase" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "actorLabel" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "reason" VARCHAR(2000) NOT NULL,
    "request" JSONB NOT NULL,
    "payloadHash" VARCHAR(64) NOT NULL,
    "fingerprint" VARCHAR(64) NOT NULL DEFAULT '',
    "preview" JSONB,
    "status" TEXT NOT NULL DEFAULT 'PREPARING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "confirmedAt" TIMESTAMP(3),
    "appliedAt" TIMESTAMP(3),
    "stagedPdf" JSONB,
    "result" JSONB,
    "beforeState" JSONB,
    "afterState" JSONB,

    CONSTRAINT "WorksiteTransferCommand_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WorksiteTransfer_number_key" ON "WorksiteTransfer"("number");

-- CreateIndex
CREATE UNIQUE INDEX "WorksiteTransfer_outboundDocumentId_key" ON "WorksiteTransfer"("outboundDocumentId");

-- CreateIndex
CREATE UNIQUE INDEX "WorksiteTransfer_inboundDocumentId_key" ON "WorksiteTransfer"("inboundDocumentId");

-- CreateIndex
CREATE INDEX "WorksiteTransfer_originSiteId_status_createdAt_idx" ON "WorksiteTransfer"("originSiteId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "WorksiteTransfer_destinationSiteId_status_createdAt_idx" ON "WorksiteTransfer"("destinationSiteId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "WorksiteTransferLine_outboundItemId_key" ON "WorksiteTransferLine"("outboundItemId");

-- CreateIndex
CREATE UNIQUE INDEX "WorksiteTransferLine_inboundItemId_key" ON "WorksiteTransferLine"("inboundItemId");

-- CreateIndex
CREATE UNIQUE INDEX "WorksiteTransferLine_outboundLedgerId_key" ON "WorksiteTransferLine"("outboundLedgerId");

-- CreateIndex
CREATE UNIQUE INDEX "WorksiteTransferLine_inboundLedgerId_key" ON "WorksiteTransferLine"("inboundLedgerId");

-- CreateIndex
CREATE INDEX "WorksiteTransferLine_sourceLedgerId_idx" ON "WorksiteTransferLine"("sourceLedgerId");

-- CreateIndex
CREATE INDEX "WorksiteTransferLine_sourceDocumentItemId_idx" ON "WorksiteTransferLine"("sourceDocumentItemId");

-- CreateIndex
CREATE INDEX "WorksiteTransferLine_assetId_idx" ON "WorksiteTransferLine"("assetId");

-- CreateIndex
CREATE INDEX "WorksiteTransferLine_skuId_ownerWarehouseId_idx" ON "WorksiteTransferLine"("skuId", "ownerWarehouseId");

-- CreateIndex
CREATE UNIQUE INDEX "WorksiteTransferLine_transferId_sourceLedgerId_key" ON "WorksiteTransferLine"("transferId", "sourceLedgerId");

-- CreateIndex
CREATE INDEX "WorksiteTransferCommand_transferId_createdAt_idx" ON "WorksiteTransferCommand"("transferId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "WorksiteTransferCommand_createdBy_requestId_key" ON "WorksiteTransferCommand"("createdBy", "requestId");

-- AddForeignKey
ALTER TABLE "StockLedger" ADD CONSTRAINT "StockLedger_worksiteTransferId_fkey" FOREIGN KEY ("worksiteTransferId") REFERENCES "WorksiteTransfer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorksiteTransfer" ADD CONSTRAINT "WorksiteTransfer_originSiteId_fkey" FOREIGN KEY ("originSiteId") REFERENCES "CustomerWorksite"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorksiteTransfer" ADD CONSTRAINT "WorksiteTransfer_destinationSiteId_fkey" FOREIGN KEY ("destinationSiteId") REFERENCES "CustomerWorksite"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorksiteTransfer" ADD CONSTRAINT "WorksiteTransfer_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorksiteTransfer" ADD CONSTRAINT "WorksiteTransfer_receivedBy_fkey" FOREIGN KEY ("receivedBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorksiteTransfer" ADD CONSTRAINT "WorksiteTransfer_outboundDocumentId_fkey" FOREIGN KEY ("outboundDocumentId") REFERENCES "Document"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorksiteTransfer" ADD CONSTRAINT "WorksiteTransfer_inboundDocumentId_fkey" FOREIGN KEY ("inboundDocumentId") REFERENCES "Document"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorksiteTransferLine" ADD CONSTRAINT "WorksiteTransferLine_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "WorksiteTransfer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorksiteTransferLine" ADD CONSTRAINT "WorksiteTransferLine_sourceLedgerId_fkey" FOREIGN KEY ("sourceLedgerId") REFERENCES "StockLedger"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorksiteTransferLine" ADD CONSTRAINT "WorksiteTransferLine_sourceDocumentItemId_fkey" FOREIGN KEY ("sourceDocumentItemId") REFERENCES "DocumentItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorksiteTransferLine" ADD CONSTRAINT "WorksiteTransferLine_outboundItemId_fkey" FOREIGN KEY ("outboundItemId") REFERENCES "DocumentItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorksiteTransferLine" ADD CONSTRAINT "WorksiteTransferLine_inboundItemId_fkey" FOREIGN KEY ("inboundItemId") REFERENCES "DocumentItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorksiteTransferLine" ADD CONSTRAINT "WorksiteTransferLine_outboundLedgerId_fkey" FOREIGN KEY ("outboundLedgerId") REFERENCES "StockLedger"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorksiteTransferLine" ADD CONSTRAINT "WorksiteTransferLine_inboundLedgerId_fkey" FOREIGN KEY ("inboundLedgerId") REFERENCES "StockLedger"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorksiteTransferLine" ADD CONSTRAINT "WorksiteTransferLine_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "Sku"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorksiteTransferLine" ADD CONSTRAINT "WorksiteTransferLine_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorksiteTransferLine" ADD CONSTRAINT "WorksiteTransferLine_ownerWarehouseId_fkey" FOREIGN KEY ("ownerWarehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorksiteTransferCommand" ADD CONSTRAINT "WorksiteTransferCommand_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "WorksiteTransfer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorksiteTransferCommand" ADD CONSTRAINT "WorksiteTransferCommand_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


CREATE INDEX "StockLedger_worksiteTransferId_idx" ON "StockLedger"("worksiteTransferId");
