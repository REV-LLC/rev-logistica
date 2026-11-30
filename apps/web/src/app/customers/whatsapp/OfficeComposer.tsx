"use client";
import { useEffect, useRef, useState } from "react";
import { Alert, Button, FileInput, Stack, Text, Textarea } from "@mantine/core";
import { api, ApiError } from "@/lib/api";
export type OfficeMessage = {
  type?: string;
  mediaFilename?: string | null;
  mimeType?: string | null;
  mediaAvailable?: boolean;
  id: string;
  text: string;
  actorName: string;
  status: string;
  error: string | null;
  createdAt: string;
  sentAt: string | null;
  deliveredAt: string | null;
  readAt: string | null;
};
export const officeStatus: Record<string, string> = {
  SENDING: "Envío sin confirmar",
  SENT: "Enviado a WhatsApp",
  DELIVERED: "Entregado",
  READ: "Leído",
  FAILED: "No enviado",
  UNCERTAIN: "Envío sin confirmar",
};
export default function OfficeComposer({
  phone,
  endsAt,
  enabled,
  onSent,
}: {
  phone: string;
  endsAt: string | null;
  enabled: boolean;
  onSent: () => void;
}) {
  const [text, setText] = useState(""),
    [file, setFile] = useState<File | null>(null),
    [preview, setPreview] = useState<string | null>(null),
    [sending, setSending] = useState(false),
    [error, setError] = useState(""),
    [checking, setChecking] = useState(false),
    [now, setNow] = useState(Date.now());
  const attempt = useRef<{
      id: string;
      text: string;
      file: File | null;
    } | null>(null),
    alive = useRef(false),
    busy = useRef(false);
  useEffect(() => {
    alive.current = true;
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => {
      alive.current = false;
      clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    if (!file?.type.startsWith("image/")) {
      setPreview(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const open = enabled && !!endsAt && new Date(endsAt).getTime() > now;
  async function send() {
    if (busy.current || (!open && !checking) || (!text.trim() && !file)) return;
    if (file && file.size > 20 * 1024 * 1024) {
      setError("El adjunto debe pesar hasta 20 MB.");
      return;
    }
    if (text.length > (file ? 1024 : 4000)) {
      setError("La descripción del adjunto admite hasta 1024 caracteres.");
      return;
    }
    busy.current = true;
    setSending(true);
    setError("");
    attempt.current ??= { id: crypto.randomUUID(), text: text.trim(), file };
    try {
      const current = attempt.current;
      let result: OfficeMessage;
      if (current.file) {
        const form = new FormData();
        form.append("id", current.id);
        form.append("text", current.text);
        form.append("file", current.file);
        result = await api<OfficeMessage>(
          `/whatsapp-customers/${phone}/media`,
          { method: "POST", body: form },
        );
      } else
        result = await api<OfficeMessage>(
          `/whatsapp-customers/${phone}/messages`,
          { method: "POST", json: { id: current.id, text: current.text } },
        );
      if (!alive.current) return;
      setText("");
      setFile(null);
      attempt.current = null;
      setChecking(false);
      onSent();
      if (result.status === "FAILED")
        setError(
          "No se pudo enviar. El mensaje quedó guardado como no enviado. Puedes volver a preparar el envío.",
        );
      else if (["UNCERTAIN", "SENDING"].includes(result.status))
        setError(
          "No se confirmó el envío. Verifica WhatsApp antes de escribir el mismo mensaje otra vez.",
        );
    } catch (e) {
      if (!alive.current) return;
      const uncertain = !(e instanceof ApiError) || e.status >= 500;
      setChecking(uncertain);
      if (!uncertain) attempt.current = null;
      setError(
        uncertain
          ? "No se confirmó el resultado. Pulsa Comprobar envío; no se enviará dos veces la misma solicitud."
          : e instanceof Error
            ? e.message
            : "No se pudo enviar.",
      );
    } finally {
      busy.current = false;
      if (alive.current) setSending(false);
    }
  }
  return (
    <Stack gap="xs" p="md">
      <Text fw={600}>Responder por WhatsApp</Text>
      <Text size="xs" c="dimmed">
        Al responder, el bot queda pausado para que oficina continúe la
        conversación. Puedes reanudarlo desde el encabezado.
      </Text>
      {!open && (
        <Alert color="yellow">
          {enabled
            ? "La ventana de 24 horas terminó. El cliente debe escribir de nuevo para poder responder desde aquí."
            : "Las respuestas de oficina no están disponibles en este momento."}
        </Alert>
      )}
      <Textarea
        label="Mensaje para el cliente"
        placeholder="Escribe tu respuesta…"
        value={text}
        onChange={(e) => setText(e.currentTarget.value)}
        disabled={sending || checking || !open}
        maxLength={file ? 1024 : 4000}
        minRows={3}
        autosize
      />
      <FileInput
        label="Adjuntar foto o documento"
        description="Un archivo por mensaje, hasta 20 MB. Las fotos se reducen antes del envío."
        placeholder="Seleccionar archivo"
        clearable
        value={file}
        onChange={setFile}
        accept="image/jpeg,image/png,image/webp,application/pdf,application/msword,application/vnd.ms-excel,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation,text/plain"
        disabled={sending || checking || !open}
      />
      {preview && (
        <img
          alt="Foto seleccionada para enviar"
          src={preview}
          style={{
            maxWidth: "100%",
            maxHeight: 180,
            objectFit: "contain",
            borderRadius: 8,
          }}
        />
      )}
      {file && text.length > 1024 && (
        <Text c="red" size="xs">
          Reduce la descripción a 1024 caracteres para adjuntar el archivo.
        </Text>
      )}
      <Button
        loading={sending}
        disabled={
          (!open && !checking) ||
          (!text.trim() && !file) ||
          text.length > (file ? 1024 : 4000)
        }
        onClick={() => void send()}
      >
        {checking ? "Comprobar envío" : "Enviar por WhatsApp"}
      </Button>
      {error && (
        <Text role="alert" size="sm" c="red">
          {error}
        </Text>
      )}
    </Stack>
  );
}
