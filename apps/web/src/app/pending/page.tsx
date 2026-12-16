'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Alert, Badge, Button, Container, Paper, Stack, Text } from '@mantine/core';
import { IconArrowLeft, IconBell, IconExternalLink } from '@tabler/icons-react';
import AuthGuard from '@/components/AuthGuard';
import ResponsiveShell from '@/components/ResponsiveShell';
import PageHeaderCard from '@/components/dashboard/PageHeaderCard';
import EntityDataTable from '@/components/tables/EntityDataTable';
import type { DataTableColumn } from '@/components/tables/table.types';
import { api } from '@/lib/api';
import { getCurrentUserRole } from '@/lib/auth';
import { pendingDetails, pendingSeverity, type PendingAlert, type PendingOverview } from '@/lib/pending-alerts';

const columns: DataTableColumn<PendingAlert>[] = [
  { id: 'title', header: 'Pendiente', mobile: { priority: 'primary' }, cell: row => <div><Text fw={600}>{row.title}</Text>{pendingDetails(row) && <Text size="sm" c="dimmed">{pendingDetails(row)}</Text>}</div> },
  { id: 'severity', header: 'Estado', mobile: { priority: 'detail' }, cell: row => <Badge variant="light" color={pendingSeverity[row.severity].color}>{pendingSeverity[row.severity].label}</Badge> },
  { id: 'dueOn', header: 'Vence', mobile: { priority: 'detail' }, cell: row => row.dueOn || '—' },
  { id: 'source', header: 'Origen', mobile: { priority: 'detail' }, cell: row => row.kind === 'CONFIGURATION' && getCurrentUserRole() !== 'ADMIN' ? <Text size="sm" c="dimmed">Administración</Text> : <Button component={Link} href={row.href} variant="subtle" size="compact-sm" rightSection={<IconExternalLink size={14} />} aria-label={`Abrir origen: ${row.title}`}>Abrir</Button> },
];

function PendingWorkspace() {
  const [overview, setOverview] = useState<PendingOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const pageSize = 20;
  useEffect(() => {
    const controller = new AbortController();
    api<PendingOverview>('/pending', { signal: controller.signal, cache: 'no-store' })
      .then(setOverview)
      .catch(err => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'No se pudieron cargar los pendientes.'); });
    return () => controller.abort();
  }, []);
  const items = overview?.items ?? [];
  return <Container size="xl" py="xl">
    <Stack gap="lg">
      <PageHeaderCard title="Pendientes" description="Vencimientos, solicitudes y registros que necesitan revisión." icon={<IconBell size={22} />} iconColor="blue" accentColor="rgba(59,130,246,.12)" aside={<Button component={Link} href="/" variant="light" leftSection={<IconArrowLeft size={16} />}>Inicio</Button>} />
      {error ? <Alert color="red">{error}</Alert> : <Paper withBorder radius="lg" p={{ base: 'sm', md: 'lg' }}>
        <EntityDataTable
          rows={items.slice((page - 1) * pageSize, page * pageSize)} columns={columns} getRowId={row => row.id} loading={!overview}
          pagination={{ total: items.length, page, pageSize, onPageChange: setPage }}
          emptyState={{ title: 'No hay pendientes para revisar' }}
        />
      </Paper>}
    </Stack>
  </Container>;
}

export default function PendingPage() {
  return <AuthGuard allowedRoles={['ADMIN', 'OFFICE']}><ResponsiveShell><PendingWorkspace /></ResponsiveShell></AuthGuard>;
}
