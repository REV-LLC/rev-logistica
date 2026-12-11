'use client';

import { useRef, useState } from 'react';
import { Alert, Button, Group, Modal, Stack, Text } from '@mantine/core';
import { IconFileTypePdf } from '@tabler/icons-react';
import { TableActionButton } from '@/components/TableRowActions';
import { exportProviderBalancePdf } from '@/lib/provider-balance-export';
import type { ProviderBalanceIdentity } from '@/lib/provider-balance-pdf';

export default function ProviderBalancePdfButton({ providerId, providerName, compact = false }: ProviderBalanceIdentity & { compact?: boolean }) {
  const active = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function download() {
    if (active.current) return;
    active.current = true; setBusy(true); setError(null);
    try { await exportProviderBalancePdf({ providerId, providerName }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'No se pudo generar el PDF. Intenta nuevamente.'); }
    finally { active.current = false; setBusy(false); }
  }
  const label = `Descargar PDF de saldos de ${providerName}`;
  return <>
    {compact ? <TableActionButton kind="download" label={label} loading={busy} onClick={() => void download()} />
      : <Button variant="light" color="red" aria-label={label} loading={busy} leftSection={<IconFileTypePdf size={17} />} onClick={() => void download()}>PDF de saldos</Button>}
    <Modal opened={Boolean(error)} onClose={() => setError(null)} title="No se pudo generar el PDF" centered>
      <Stack>
        <Text size="sm">{providerName}</Text>
        <Alert color="red" role="alert">{error}</Alert>
        <Group justify="flex-end">
          <Button variant="default" onClick={() => setError(null)}>Cerrar</Button>
          <Button onClick={() => void download()} loading={busy}>Reintentar</Button>
        </Group>
      </Stack>
    </Modal>
  </>;
}
