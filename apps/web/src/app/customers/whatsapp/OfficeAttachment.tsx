"use client";
import WhatsappPhoto from "./WhatsappPhoto";
import WhatsappDocument from "@/components/WhatsappDocument";
import type { OfficeMessage } from "./OfficeComposer";
export default function OfficeAttachment({
  phone,
  message,
}: {
  phone: string;
  message: OfficeMessage;
}) {
  const path = `/whatsapp-customers/${phone}/office-messages/${message.id}/attachment`;
  if (message.type === "document")
    return (
      <WhatsappDocument
        messageId={message.id}
        filename={message.mediaFilename}
        available={!!message.mediaAvailable}
        downloadPath={path}
      />
    );
  return (
    <WhatsappPhoto
      path={path}
      messageId={message.id}
      sent
      available={!!message.mediaAvailable}
    />
  );
}
