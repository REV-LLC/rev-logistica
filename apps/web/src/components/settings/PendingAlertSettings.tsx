'use client';

import { useState } from 'react';
import { Alert, Badge, Button, Group, Paper, Select, Stack, Text, TextInput } from '@mantine/core';
import { IconDeviceFloppy, IconPlus } from '@tabler/icons-react';

export type PendingAlertConfig = { hectorUserId: string; restDays: { year: number; dates: string[] } };
export type AlertRecipient = { id: string; name: string; email: string; phone: string | null };

export default function PendingAlertSettings({ config, recipients, onSave }: {
  config: PendingAlertConfig;
  recipients: AlertRecipient[];
  onSave: (next: PendingAlertConfig) => Promise<void>;
}) {
  const [recipient, setRecipient] = useState<string | null>(config.hectorUserId || null);
  const [dates, setDates] = useState(config.restDays.dates);
  const [date, setDate] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const year = dates.length ? Number(dates[0].slice(0, 4)) : null;
  const options = recipients.map(user => ({
    value: user.id,
    label: `${user.name}${user.name === user.email ? '' : ` · ${user.email}`}${user.phone ? '' : ' · Sin teléfono'}`,
    disabled: !user.phone,
  }));
  if (recipient && !options.some(option => option.value === recipient)) {
    options.push({ value: recipient, label: 'Cuenta guardada no disponible', disabled: true });
  }

  const addDate = () => {
    setError(null); setMessage(null);
    if (year && !date.startsWith(`${year}-`)) {
      setError(`La lista actual es de ${year}. Quita esas fechas antes de configurar otro año.`);
      return;
    }
    setDates(current => [...new Set([...current, date])].sort());
    setDate('');
  };

  const save = async () => {
    setError(null); setMessage(null); setSaving(true);
    try {
      await onSave({ hectorUserId: recipient ?? '', restDays: { year: year ?? 0, dates } });
      setMessage('Configuración de pendientes guardada. Los avisos se aplican a los movimientos nuevos.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar la configuración de pendientes.');
    } finally { setSaving(false); }
  };

  return <Paper withBorder radius="lg" p="lg">
    <Stack gap="md">
      <div>
        <Text component="h2" size="lg" fw={700}>Guías vencidas y jornadas</Text>
        <Text size="sm" c="dimmed">Define el destinatario adicional de WhatsApp y los días de descanso de REV.</Text>
      </div>
      <Select
        label="Cuenta de Héctor"
        description="Oficina y Administración reciben el aviso de guía vencida. Esta cuenta también lo recibe al confirmar una remisión o devolución."
        placeholder="Seleccionar cuenta activa"
        data={options}
        value={recipient}
        onChange={(value) => { setRecipient(value); setMessage(null); }}
        clearable searchable disabled={saving}
        nothingFoundMessage="No se encontró una cuenta activa"
      />
      {!recipient && <Text size="sm" c="dimmed">Héctor queda pendiente hasta seleccionar su cuenta.</Text>}
      <div>
        <Text size="sm" fw={600}>Descansos adicionales</Text>
        <Text size="sm" c="dimmed">Los festivos nacionales de Colombia ya se excluyen. Agrega aquí los días adicionales en que REV no trabaja.</Text>
      </div>
      <Group align="end" wrap="wrap">
        <TextInput type="date" label="Fecha de descanso" value={date} onChange={event => setDate(event.currentTarget.value)} disabled={saving} />
        <Button variant="light" leftSection={<IconPlus size={16} />} onClick={addDate} disabled={!date || saving}>Agregar fecha</Button>
      </Group>
      {dates.length ? <Group gap="xs">
        {dates.map(day => <Group key={day} gap={2} wrap="nowrap">
          <Badge variant="light">{day}</Badge>
          <Button size="compact-xs" variant="subtle" aria-label={`Quitar ${day}`} disabled={saving} onClick={() => { setDates(current => current.filter(value => value !== day)); setMessage(null); }}>×</Button>
        </Group>)}
      </Group> : <Text size="sm" c="dimmed">Sin descansos adicionales.</Text>}
      {error && <Alert color="red">{error}</Alert>}
      {message && <Alert color="green">{message}</Alert>}
      <Button leftSection={<IconDeviceFloppy size={16} />} onClick={save} loading={saving}>Guardar reglas de pendientes</Button>
    </Stack>
  </Paper>;
}
