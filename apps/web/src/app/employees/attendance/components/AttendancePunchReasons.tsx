import { Alert, Text } from "@mantine/core";
import { reasonLabels } from "@/lib/attendance";

export default function AttendancePunchReasons({
  status,
  reasons = [],
}: {
  status: string;
  reasons?: string[];
}) {
  if (status !== "PENDING" && !reasons.length) return null;
  return (
    <Alert
      color={status === "PENDING" ? "orange" : "gray"}
      title={
        status === "PENDING"
          ? "Por qué está pendiente"
          : "Validaciones del registro original"
      }
    >
      {reasons.length ? (
        reasons.map((reason) => (
          <Text key={reason} size="sm">
            {reasonLabels[reason] ?? "Otra validación pendiente de revisión"}
          </Text>
        ))
      ) : (
        <Text size="sm">
          No hay un motivo registrado disponible. Revisa la foto y la ubicación
          antes de decidir.
        </Text>
      )}
    </Alert>
  );
}
