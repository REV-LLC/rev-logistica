"use client";

import { useEffect, useRef, useState } from "react";
import { Button, Group, Stack, Text } from "@mantine/core";
import { IconDownload } from "@tabler/icons-react";
import { apiBlob } from "@/lib/api";
import { downloadBlob } from "@/lib/file-download";
import styles from "./WhatsappPhoto.module.css";

type Props = {
  path: string;
  downloadPath?: string;
  messageId: string;
  sent?: boolean;
  available?: boolean;
};

export default function WhatsappPhoto({
  path,
  downloadPath = path,
  messageId,
  sent = false,
  available = true,
}: Props) {
  const [preview, setPreview] = useState<string | null>(null);
  const [pending, setPending] = useState<"preview" | "download" | null>(null);
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  const previewUrl = useRef<string | null>(null);

  useEffect(() => {
    const lifetime = new AbortController();
    controller.current = lifetime;
    return () => {
      lifetime.abort();
      if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    };
  }, []);

  async function load(action: "preview" | "download") {
    const signal = controller.current?.signal;
    if (!signal || pending) return;
    setPending(action);
    setError("");
    try {
      const blob = await apiBlob(action === "download" ? downloadPath : path, {
        signal,
      });
      if (signal.aborted) return;
      if (action === "download") {
        downloadBlob(blob, `whatsapp-${messageId}.jpg`);
      } else {
        if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
        previewUrl.current = URL.createObjectURL(blob);
        setPreview(previewUrl.current);
      }
    } catch {
      if (!signal.aborted) {
        const verb = action === "download" ? "descargar" : "abrir";
        setError(`No se pudo ${verb} la foto. Intenta de nuevo o pide que la reenvíen.`);
      }
    } finally {
      if (!signal.aborted) setPending(null);
    }
  }

  if (!available) {
    return <Text size="sm" mt="xs">El archivo de la foto no está disponible.</Text>;
  }

  return (
    <Stack gap="xs" mt="xs">
      {preview && (
        <img
          src={preview}
          alt={sent ? "Foto adjunta de oficina" : "Foto enviada por el cliente"}
          className={styles.photo}
        />
      )}
      <Group gap="xs">
        {!preview && (
          <Button
            size="xs"
            variant="light"
            className={styles.action}
            disabled={pending === "download"}
            loading={pending === "preview"}
            onClick={() => void load("preview")}
          >
            {sent ? "Ver foto enviada" : "Ver foto"}
          </Button>
        )}
        <Button
          size="xs"
          variant="light"
          className={styles.action}
          leftSection={<IconDownload size={14} aria-hidden="true" />}
          disabled={pending === "preview"}
          loading={pending === "download"}
          onClick={() => void load("download")}
        >
          Descargar foto
        </Button>
      </Group>
      {error && <Text size="xs" c="red" role="alert">{error}</Text>}
    </Stack>
  );
}
