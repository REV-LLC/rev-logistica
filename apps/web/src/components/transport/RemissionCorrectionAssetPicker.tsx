'use client';

import { useEffect, useState } from 'react';
import { Alert, Badge, Button, Group, Loader, Modal, Paper, Stack, Text, TextInput } from '@mantine/core';
import { IconSearch } from '@tabler/icons-react';
import { api } from '@/lib/api';
import { correctionAssetLabel, type CorrectionAsset } from './remission-correction';

export default function RemissionCorrectionAssetPicker({ documentId, opened, currentAssetId, fullScreen, onClose, onSelect }: {
  documentId: string; opened: boolean; currentAssetId: string | null; fullScreen: boolean; onClose: () => void; onSelect: (asset: CorrectionAsset) => void;
}) {
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<CorrectionAsset[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (opened) { setSearch(''); setItems([]); setError(null); } }, [opened]);
  useEffect(() => {
    if (!opened || search.trim().length < 2) { setItems([]); setLoading(false); return; }
    const controller = new AbortController();
    setLoading(true); setError(null); setItems([]);
    const timer = window.setTimeout(() => {
      void api<CorrectionAsset[]>(`/documents/${encodeURIComponent(documentId)}/corrections/assets?q=${encodeURIComponent(search.trim())}`, { signal: controller.signal })
        .then(data => { if (!controller.signal.aborted) setItems(data.filter(item => item.id !== currentAssetId)); })
        .catch(cause => { if (!controller.signal.aborted) { setItems([]); setError(cause instanceof Error ? cause.message : 'No se pudieron buscar equipos.'); } })
        .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    }, 300);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [opened, documentId, currentAssetId, search]);
  return <Modal opened={opened} onClose={onClose} title="Elegir el equipo correcto" centered size="lg" fullScreen={fullScreen}>
    <Stack gap="md">
      <Text size="sm" c="dimmed">Busca por referencia, serial o número interno. La vista previa comprobará su historial, procedencia y dependencias en la fecha original.</Text>
      <TextInput data-autofocus label="Buscar equipo correcto" value={search} onChange={event => setSearch(event.currentTarget.value)} leftSection={<IconSearch size={16} />} placeholder="Ej. vibrocompactador, serial o número interno" />
      {loading ? <Loader aria-label="Buscando equipos" size="sm" /> : null}
      {error ? <Alert color="red" role="alert">{error}</Alert> : null}
      {!loading && !error && search.trim().length >= 2 && !items.length ? <Text size="sm" c="dimmed">No se encontraron otros equipos con esa búsqueda.</Text> : null}
      {items.map(item => <Paper key={item.id} withBorder p="sm" radius="md">
        <Stack gap="xs">
          <Group justify="space-between" wrap="wrap"><Text fw={600} style={{ overflowWrap: 'anywhere' }}>{correctionAssetLabel(item)}</Text>{item.active === false ? <Badge color="gray">Inactivo</Badge> : null}</Group>
          {item.warehouseOwner ? <Text size="sm" c="dimmed">Propietario / origen: {item.warehouseOwner.name}</Text> : null}
          <Group justify="flex-end"><Button size="sm" onClick={() => onSelect(item)} aria-label={`Usar ${correctionAssetLabel(item)}`}>Usar este equipo</Button></Group>
        </Stack>
      </Paper>)}
      <Group justify="flex-end"><Button variant="default" onClick={onClose}>Volver</Button></Group>
    </Stack>
  </Modal>;
}
