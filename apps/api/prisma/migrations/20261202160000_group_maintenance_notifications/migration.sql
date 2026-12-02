-- One WhatsApp message can cover several item deliveries. Preserve each
-- topic/user/occurrence identity; webhook updateMany applies its receipt to all.
DROP INDEX "NotificationDelivery_providerMessageId_key";
CREATE INDEX "NotificationDelivery_providerMessageId_idx" ON "NotificationDelivery"("providerMessageId");
