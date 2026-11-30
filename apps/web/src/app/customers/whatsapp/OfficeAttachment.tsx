"use client";
import { useEffect, useRef, useState } from "react";
import { Button, Stack, Text } from "@mantine/core";
import { apiBlob } from "@/lib/api";
import WhatsappDocument from "@/components/WhatsappDocument";
import type { OfficeMessage } from "./OfficeComposer";
export default function OfficeAttachment({
  phone,
  message,
}: {
  phone: string;
  message: OfficeMessage;
}) {
  const [source, setSource] = useState<string | null>(null),
    [loading, setLoading] = useState(false),
    [error, setError] = useState("");
  const alive = useRef(false),
    url = useRef<string | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (url.current) URL.revokeObjectURL(url.current);
    };
  }, []);
  const path = `/whatsapp-customers/${phone}/office-messages/${message.id}/attachment`;
  async function load() {
    setLoading(true);
    setError("");
    try {
      const blob = await apiBlob(path);
      if (!alive.current) return;
      if (url.current) URL.revokeObjectURL(url.current);
      url.current = URL.createObjectURL(blob);
      setSource(url.current);
    } catch {
      if (alive.current)
        setError("No se pudo abrir la foto. Intenta de nuevo.");
    } finally {
      if (alive.current) setLoading(false);
    }
  }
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
    <Stack gap="xs" mt="xs">
      {!message.mediaAvailable ? (
        <Text size="sm">El archivo de la foto no está disponible.</Text>
      ) : !source ? (
        <Button
          size="xs"
          variant="light"
          loading={loading}
          onClick={() => void load()}
        >
          Ver foto enviada
        </Button>
      ) : (
        <>
          <img
            src={source}
            alt="Foto adjunta de oficina"
            style={{ maxWidth: "100%", width: 300, borderRadius: 8 }}
          />
          <Button
            component="a"
            href={source}
            download="foto.jpg"
            variant="subtle"
            size="xs"
          >
            Descargar foto
          </Button>
        </>
      )}
      {error && (
        <Text size="sm" c="red" role="alert">
          {error}
        </Text>
      )}
    </Stack>
  );
}
