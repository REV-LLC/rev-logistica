'use client';

import { useEffect, useMemo, useState } from 'react';
import { Accordion, Alert, Anchor, Button, Container, Group, Stack, Text, TextInput } from '@mantine/core';
import { IconListDetails, IconSearch } from '@tabler/icons-react';
import PageHeaderCard from '@/components/dashboard/PageHeaderCard';
import CatalogGroupEditor from '@/components/catalog/CatalogGroupEditor';
import { useCatalog } from '@/components/catalog/CatalogOptionsProvider';
import { api } from '@/lib/api';
import { getCurrentUserRole } from '@/lib/auth';
import type { CatalogGroup } from '@/lib/catalog-options';

export default function CatalogOptionsPage() {
  const catalog = useCatalog();
  const [groups, setGroups] = useState<CatalogGroup[]>([]);
  const [search, setSearch] = useState('');
  const [openedGroup, setOpenedGroup] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const isAdmin = getCurrentUserRole() === 'ADMIN';
  useEffect(() => {
    if (!isAdmin) return;
    const controller = new AbortController();
    api<CatalogGroup[]>('/catalog/groups', { signal: controller.signal }).then(setGroups).catch(() => { if (!controller.signal.aborted) setError('No se pudieron cargar los grupos.'); });
    return () => controller.abort();
  }, [isAdmin]);
  const filtered = useMemo(() => {
    const normalize = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    return groups.filter(group => normalize(`${group.title} ${group.key}`).includes(normalize(search)));
  }, [groups, search]);
  if (!isAdmin) return <Container py="xl"><Alert color="red">Solo admin puede editar este catálogo.</Alert></Container>;
  return <Container size="xl" py="xl"><Stack gap="lg">
    <PageHeaderCard title="Catálogo de ítems" description="Configura las opciones de los selectores de inventario, mantenimiento, transporte, empleados y gestión." icon={<IconListDetails size={20} />} iconColor="green" accentColor="rgba(22,163,74,0.12)" />
    <Text size="sm" c="dimmed">Edita etiquetas, orden y disponibilidad. Los códigos de procesos conservan su valor. Los equipos, clientes, proveedores, obras y empleados se obtienen de sus directorios.</Text>
    <Group gap="md"><Anchor href="/inventory/bulk-adjustments">Familias y referencias bulk</Anchor><Anchor href="/inventory/serialized-assets">Familias y referencias seriales</Anchor><Anchor href="/employees/affiliations">Entidades EPS y ARL</Anchor></Group>
    {error || catalog.error ? <Alert color="red">{error ?? catalog.error}<Button ml="sm" variant="subtle" onClick={catalog.refresh}>Reintentar</Button></Alert> : null}
    <TextInput label="Buscar configuración" placeholder="Ej. combustible, vehículos, mantenimiento" leftSection={<IconSearch size={16} />} value={search} onChange={event => setSearch(event.currentTarget.value)} />
    <Text size="sm" c="dimmed">{filtered.length} {filtered.length === 1 ? 'grupo' : 'grupos'}</Text>
    <Accordion variant="separated" value={openedGroup} onChange={setOpenedGroup}>
      {filtered.map(group => <Accordion.Item key={group.key} value={group.key}>
        <Accordion.Control>{group.title}</Accordion.Control>
        <Accordion.Panel>{openedGroup === group.key ? <CatalogGroupEditor group={group} /> : null}</Accordion.Panel>
      </Accordion.Item>)}
    </Accordion>
  </Stack></Container>;
}
