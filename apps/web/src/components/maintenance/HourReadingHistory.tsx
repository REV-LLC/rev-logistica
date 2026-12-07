'use client';

import TableRowActions from '@/components/TableRowActions';
import AppImage from '@/components/AppImage';
import { useEffect, useState } from 'react';
import { Alert, Badge, Group, Modal, Paper, Stack, Text } from '@mantine/core';
import { EntityTable as Table } from '@/components/tables/EntityTable';

import { apiBlob, ApiError } from '@/lib/api';
import type { MaintenanceReading } from '@/lib/maintenance-types';

function formatDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('es-CO', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}
function formatHours(value: number | string) {
  const parsed = Number(value);
  return Number.isFinite(parsed)
    ? `${new Intl.NumberFormat('es-CO', { maximumFractionDigits: 2 }).format(parsed)} h`
    : `${value} h`;
}

function meterReportedHours(reading: MaintenanceReading) {
  return reading.previousHours == null
    ? 'Sin lectura anterior'
    : formatHours(Number(reading.hours) - Number(reading.previousHours));
}

function recordedByLabel(reading: MaintenanceReading) {
  const employeeName = [
    reading.recordedBy?.employee?.name,
    reading.recordedBy?.employee?.lastName,
  ]
    .filter(Boolean)
    .join(' ')
    .trim();

  return employeeName || reading.recordedBy?.email || 'Usuario no disponible';
}

function EvidenceAction({
  reading,
  loading,
  onOpen,
}: {
  reading: MaintenanceReading;
  loading: boolean;
  onOpen: (reading: MaintenanceReading) => void;
}) {
  if (!reading.evidenceFileObjectId) {
    return <Text size="sm" c="dimmed">Sin evidencia</Text>;
  }

  return (
    <TableRowActions actions={[{
      key: 'view', kind: 'view', label: `Ver evidencia de ${formatDate(reading.recordedAt)}`,
      loading, onClick: () => onOpen(reading),
    }]} />
  );
}

export default function HourReadingHistory({ readings, showReportedHours = false }: { readings: MaintenanceReading[]; showReportedHours?: boolean }) {
  const [evidence, setEvidence] = useState<{ reading: MaintenanceReading; url: string } | null>(null);
  const [loadingEvidenceId, setLoadingEvidenceId] = useState<string | null>(null);
  const [evidenceError, setEvidenceError] = useState<string | null>(null);

  useEffect(() => {
    const evidenceUrl = evidence?.url;
    return () => {
      if (evidenceUrl) URL.revokeObjectURL(evidenceUrl);
    };
  }, [evidence?.url]);

  const openEvidence = async (reading: MaintenanceReading) => {
    if (!reading.evidenceFileObjectId) return;
    setLoadingEvidenceId(reading.id);
    setEvidenceError(null);
    try {
      const blob = await apiBlob(`/files/${reading.evidenceFileObjectId}/download`, {
        redirectOnAuthError: false,
      });
      setEvidence({ reading, url: URL.createObjectURL(blob) });
    } catch (error) {
      setEvidenceError(
        error instanceof ApiError
          ? `${error.status}: ${error.message}`
          : 'No se pudo abrir la evidencia',
      );
    } finally {
      setLoadingEvidenceId(null);
    }
  };

  if (!readings.length) {
    return (
      <Paper withBorder radius="lg" p="lg" bg="gray.0">
        <Stack gap={4} align="center">
          <Text fw={700}>Sin reportes de horas</Text>
          <Text size="sm" c="dimmed" ta="center">
            La primera lectura aparecerá aquí después de registrarla.
          </Text>
        </Stack>
      </Paper>
    );
  }

  return (
    <Stack gap="sm">
      {evidenceError ? <Alert color="red">{evidenceError}</Alert> : null}
      <Paper withBorder radius="lg" visibleFrom="sm" style={{ overflowX: 'auto' }}>
        <Table verticalSpacing="sm" miw={720}>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Fecha</Table.Th>
              <Table.Th>Lectura</Table.Th>
              {showReportedHours ? <>
                <Table.Th>Horas reportadas horómetro</Table.Th>
                <Table.Th>Horas reportadas operario</Table.Th>
              </> : null}
              <Table.Th>Nota</Table.Th>
              <Table.Th>Registrado por</Table.Th>
              <Table.Th>Evidencia</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {readings.map((reading) => (
              <Table.Tr key={reading.id}>
                <Table.Td><Text size="sm">{formatDate(reading.recordedAt)}</Text></Table.Td>
                <Table.Td>
                  <Badge color="blue" variant="light">{formatHours(reading.hours)}</Badge>
                </Table.Td>
                {showReportedHours ? <>
                  <Table.Td>{meterReportedHours(reading)}</Table.Td>
                  <Table.Td>{reading.operatorReportedHours == null ? 'Sin reportar' : formatHours(reading.operatorReportedHours)}</Table.Td>
                </> : null}
                <Table.Td>
                  <Text size="sm" c={reading.note ? undefined : 'dimmed'}>
                    {reading.note || 'Sin nota'}
                  </Text>
                </Table.Td>
                <Table.Td>
                  <Text size="sm" fw={600}>{recordedByLabel(reading)}</Text>
                </Table.Td>
                <Table.Td>
                  <EvidenceAction
                    reading={reading}
                    loading={loadingEvidenceId === reading.id}
                    onOpen={openEvidence}
                  />
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Paper>

      <Stack hiddenFrom="sm" gap="xs">
        {readings.map((reading) => (
          <Table.MobileRow key={reading.id} withBorder radius="md" p="sm">
            <Stack gap="xs">
              <Group justify="space-between" align="center" gap="xs">
                <Text size="sm" fw={600}>{formatDate(reading.recordedAt)}</Text>
                <Badge color="blue" variant="light">{formatHours(reading.hours)}</Badge>
              </Group>
              {showReportedHours ? <>
                <Text size="sm">Horas reportadas horómetro: {meterReportedHours(reading)}</Text>
                <Text size="sm">Horas reportadas operario: {reading.operatorReportedHours == null ? 'Sin reportar' : formatHours(reading.operatorReportedHours)}</Text>
              </> : null}
              <Text size="sm" c={reading.note ? undefined : 'dimmed'}>
                {reading.note || 'Sin nota'}
              </Text>
              <Group justify="space-between" align="center" gap="xs">
                <div style={{ minWidth: 0 }}>
                  <Text size="xs" c="dimmed">Registrado por</Text>
                  <Text size="sm" fw={600} style={{ overflowWrap: 'anywhere' }}>
                    {recordedByLabel(reading)}
                  </Text>
                </div>
                <EvidenceAction
                  reading={reading}
                  loading={loadingEvidenceId === reading.id}
                  onOpen={openEvidence}
                />
              </Group>
            </Stack>
          </Table.MobileRow>
        ))}
      </Stack>

      <Modal
        opened={!!evidence}
        onClose={() => setEvidence(null)}
        title={evidence ? `Evidencia · ${formatHours(evidence.reading.hours)}` : 'Evidencia'}
        size="lg"
        centered
      >
        {evidence ? (
          <AppImage
            width={800}
            height={600}
            sizes="(max-width: 800px) 90vw, 720px"
            src={evidence.url}
            alt={`Evidencia del horómetro en ${formatHours(evidence.reading.hours)}`}
            style={{
              display: 'block',
              width: '100%',
              maxHeight: '75vh',
              objectFit: 'contain',
            }}
          />
        ) : null}
      </Modal>
    </Stack>
  );
}
