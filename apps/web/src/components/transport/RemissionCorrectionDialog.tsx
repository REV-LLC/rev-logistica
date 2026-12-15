'use client';

import { useMemo, useState } from 'react';
import { Alert, Badge, Button, Checkbox, Divider, Group, Loader, Modal, Paper, ScrollArea, Select, Stack, Text, Textarea } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconDownload, IconHistory, IconPencil, IconRefresh } from '@tabler/icons-react';
import FormGrid from '@/components/FormGrid';
import RemissionCorrectionAssetPicker from './RemissionCorrectionAssetPicker';
import RemissionCorrectionPreview from './RemissionCorrectionPreview';
import { canCorrectRemission, correctionAssetLabel, correctionDate, correctionDocumentItemLabel, correctionSiteLabel } from './remission-correction';
import { useRemissionCorrection } from './use-remission-correction';
import styles from './RemissionCorrectionDialog.module.css';

export default function RemissionCorrectionDialog({ documentId, consecutive, opened, onClose, onApplied }: {
  documentId: string; consecutive?: string | null; opened: boolean; onClose: () => void; onApplied: () => void | Promise<void>;
}) {
  const flow = useRemissionCorrection({ documentId, opened, onApplied });
  const mobile = useMediaQuery('(max-width: 48em)');
  const [pickerItemId, setPickerItemId] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const context = flow.context;
  const document = context?.document;
  const editable = !flow.busy && !flow.uncertain && !flow.result;
  const closingLocked = flow.busy === 'confirm' || flow.busy === 'preview' || flow.busy === 'recover';
  const clients = useMemo(() => Array.from(new Map((context?.sites ?? []).map(site => [site.customer.id, { value: site.customer.id, label: site.customer.name }])).values())
    .sort((a, b) => a.label.localeCompare(b.label, 'es')), [context?.sites]);
  const worksites = useMemo(() => (context?.sites ?? []).filter(site => site.customer.id === flow.customerId)
    .map(site => ({ value: site.id, label: `${correctionSiteLabel(site)}${site.active === false ? ' (inactiva)' : ''}` })), [context?.sites, flow.customerId]);
  const hasChanges = Boolean(document && (flow.siteId !== document.customerWorksiteId || document.items.some(item => flow.selected[item.id] && flow.selected[item.id].assetId !== item.assetId)));
  const canPreview = Boolean(document && canCorrectRemission(document, flow.role) && hasChanges && flow.siteId && flow.reason.trim().length >= 10 && flow.reason.trim().length <= 2000 && editable);
  const confirmedInvoices = flow.envelope?.preview.annexes.filter(annex => annex.invoiceNumber).map(annex => annex.invoiceNumber).join(', ');
  const pickerItem = document?.items.find(item => item.id === pickerItemId);
  const safePreview = flow.envelope?.preview;
  const safePreservation = Boolean(safePreview?.preserved.files && safePreview.preserved.quantities && safePreview.pdf.archivePrevious);

  return <>
    <Modal opened={opened} onClose={() => { if (!closingLocked) onClose(); }} closeOnClickOutside={!closingLocked} closeOnEscape={!closingLocked} withCloseButton={!closingLocked}
      title={`Corregir remisión ${consecutive || document?.consecutive || ''}`} centered size="xl" fullScreen={mobile} scrollAreaComponent={ScrollArea.Autosize}>
      <Stack gap="md">
        {!flow.allowed ? <Alert color="red" role="alert">Esta corrección solo está disponible para usuarios de administración y oficina.</Alert> : null}
        {flow.busy === 'context' ? <Group><Loader size="sm" /><Text role="status">Cargando remisión y correcciones anteriores…</Text></Group> : null}
        {flow.error ? <Alert color="red" role="alert">{flow.error}</Alert> : null}
        {flow.uncertain && !flow.envelope && flow.pendingCorrectionId ? <Alert color="orange" title="Solicitud pendiente de comprobar"><Text size="sm">No se pudo consultar la solicitud anterior. Comprueba su resultado antes de generar otra corrección.</Text><Button mt="xs" variant="light" size="xs" loading={flow.busy === 'recover'} disabled={Boolean(flow.busy)} onClick={() => void flow.recover(flow.pendingCorrectionId!)}>Comprobar solicitud pendiente</Button></Alert> : null}
        {flow.fileError ? <Alert color="red" role="alert">{flow.fileError}</Alert> : null}
        {document && !canCorrectRemission(document, flow.role) ? <Alert color="orange" role="alert">Solo se pueden corregir remisiones confirmadas. Actualiza el documento antes de continuar.</Alert> : null}
        {document && canCorrectRemission(document, flow.role) ? <>
          {flow.result ? <Stack gap="md">
            <Alert color="green" title="Corrección histórica aplicada" role="status"><Text size="sm">Documento, inventario y revisiones de anexos quedaron actualizados. No se enviaron mensajes ni correos automáticamente.</Text><Text size="sm">Aplicada el {correctionDate(flow.result.appliedAt)}.</Text></Alert>
            <Text size="sm">El PDF anterior permanece archivado. Las firmas y fotos originales mantienen su trazabilidad.</Text>
            <Group wrap="wrap"><Button leftSection={<IconDownload size={16} />} loading={flow.downloading === flow.result.pdf.fileId} disabled={Boolean(flow.downloading)} onClick={() => void flow.downloadPdf(flow.result!.pdf.fileId)}>Descargar PDF corregido</Button>
              {flow.result.pdf.archivedFileIds.map((id, index) => <Button key={id} variant="light" disabled={Boolean(flow.downloading)} loading={flow.downloading === id} onClick={() => void flow.downloadPdf(id, true)}>PDF anterior{flow.result!.pdf.archivedFileIds.length > 1 ? ` ${index + 1}` : ''}</Button>)}</Group>
          </Stack> : <>
            <Alert color="blue" title="Corrección histórica"><Text size="sm">Corrige lo registrado de la entrega original. No genera un traslado físico con la fecha de hoy.</Text><Text size="sm">El motivo, los cambios y tu usuario quedarán en el historial.</Text></Alert>
            <Paper withBorder p="sm" radius="md"><Stack gap={4}>
              <Text size="xs" c="dimmed">Fecha y hora original (se conserva)</Text><Text fw={600}>{correctionDate(document.docDate)}</Text>
              <Text size="sm">Cliente: {document.customerWorksite?.customer.name ?? 'Sin cliente registrado'}</Text>
              <Text size="sm">Obra registrada: {correctionSiteLabel(document.customerWorksite)}</Text>
            </Stack></Paper>
            <FormGrid>
              <Select label="Cliente correcto" placeholder="Selecciona el cliente" searchable data={clients} value={flow.customerId || null} disabled={!editable}
                onChange={value => { if (flow.invalidate()) { flow.setCustomerId(value ?? ''); flow.setSiteId(''); } }} />
              <Select label="Obra correcta" placeholder="Selecciona la obra" searchable data={worksites} value={flow.siteId || null} disabled={!editable || !flow.customerId}
                onChange={value => { if (flow.invalidate()) flow.setSiteId(value ?? ''); }} />
            </FormGrid>
            <Stack gap="sm"><Text fw={700}>Equipos y cantidades originales</Text>
              {document.items.map(item => <Paper key={item.id} withBorder p="sm" radius="md" className={styles.item}><Stack gap="xs">
                <Group justify="space-between" wrap="wrap"><Text fw={600} className={styles.itemLabel}>{correctionDocumentItemLabel(item)}</Text><Badge variant="light">Cantidad: {item.assetId ? 1 : item.quantity ?? 1}</Badge></Group>
                {flow.selected[item.id] ? <Text size="sm">Equipo correcto: <strong>{flow.selected[item.id].label}</strong></Text> : null}
                {(item.sourceWarehouseName || item.ownerWarehouseName) ? <Text size="xs" c="dimmed">Procedencia original: {item.sourceWarehouseName || item.ownerWarehouseName}</Text> : null}
                {item.assetId ? <Group justify="flex-end" gap="xs"><Button size="xs" variant="light" disabled={!editable} leftSection={<IconPencil size={14} />} onClick={() => setPickerItemId(item.id)} aria-label={`Cambiar equipo: ${correctionDocumentItemLabel(item)}`}>Cambiar equipo</Button>
                  {flow.selected[item.id] ? <Button size="xs" variant="subtle" disabled={!editable} onClick={() => { if (flow.invalidate()) flow.setSelected(current => { const next = { ...current }; delete next[item.id]; return next; }); }}>Conservar original</Button> : null}</Group> : <Text size="xs" c="dimmed">La cantidad y la referencia se conservan.</Text>}
              </Stack></Paper>)}
            </Stack>
            <Textarea label="Motivo de la corrección" description="Explica el error y la evidencia que respalda cómo fue la entrega original (mínimo 10 caracteres)." placeholder="Describe la obra o el equipo que se registró por error…" minRows={3} autosize maxRows={7} maxLength={2000} value={flow.reason} disabled={!editable} required
              onChange={event => { if (flow.invalidate()) flow.setReason(event.currentTarget.value); }} />
            {flow.envelope ? <>
              <Divider />
              <RemissionCorrectionPreview preview={flow.envelope.preview} sites={context!.sites} />
              <Text size="xs" c="dimmed">Vista previa válida hasta {correctionDate(flow.envelope.expiresAt)}.</Text>
              {flow.expired && !flow.uncertain ? <Alert color="orange" role="alert">La vista previa venció. Calcula una nueva antes de confirmar.</Alert> : null}
              {flow.uncertain ? <Alert color="orange" title="Solicitud pendiente de comprobar"><Text size="sm">Se conserva la misma solicitud para verificar su resultado o reintentar. La propuesta queda bloqueada para evitar una segunda corrección accidental.</Text><Button mt="xs" variant="light" size="xs" loading={flow.busy === 'recover'} disabled={Boolean(flow.busy)} onClick={() => void flow.recover(flow.envelope!.id)}>Comprobar resultado</Button></Alert> : null}
              {flow.envelope.status !== 'BLOCKED' && !flow.envelope.preview.blockers.length && safePreservation ? <Stack gap="sm">
                <Checkbox label="Confirmo que esta corrección describe la entrega original y he revisado sus efectos." checked={flow.acknowledged} disabled={Boolean(flow.busy)} onChange={event => flow.setAcknowledged(event.currentTarget.checked)} />
                {flow.hasInvoices ? <Checkbox label={`Autorizo las nuevas revisiones de anexos con factura (${confirmedInvoices}). Se conserva la referencia; la factura externa no cambia.`} checked={flow.invoicesAcknowledged} disabled={Boolean(flow.busy)} onChange={event => flow.setInvoicesAcknowledged(event.currentTarget.checked)} /> : null}
              </Stack> : null}
            </> : null}
          </>}
          <Divider />
          <Group justify="space-between" wrap="wrap"><Text fw={700}>Historial de correcciones</Text><Button variant="subtle" size="xs" leftSection={<IconHistory size={15} />} onClick={() => setShowHistory(value => !value)}>{showHistory ? 'Ocultar historial' : 'Ver historial'}</Button></Group>
          {showHistory ? <Stack gap="xs">
            {!context!.history.length ? <Text size="sm" c="dimmed">No hay correcciones registradas.</Text> : null}
            {context!.history.map(entry => <Paper withBorder radius="md" p="sm" key={entry.id}><Stack gap={4}>
              <Group justify="space-between" wrap="wrap"><Text size="sm" fw={600}>{entry.actorLabel}</Text><Badge color={entry.status === 'APPLIED' ? 'green' : entry.status === 'BLOCKED' ? 'red' : 'blue'}>{entry.status === 'APPLIED' ? 'Aplicada' : entry.status === 'BLOCKED' ? 'Bloqueada' : 'Vista previa'}</Badge></Group>
              <Text size="sm" className={styles.breakable}>{entry.reason}</Text><Text size="xs" c="dimmed">{correctionDate(entry.appliedAt ?? entry.createdAt)}</Text>
              <Group justify="flex-end"><Button size="xs" variant="light" disabled={Boolean(flow.busy)} onClick={() => void flow.recover(entry.id)}>{entry.status === 'APPLIED' ? 'Consultar corrección y PDF' : 'Retomar solicitud'}</Button></Group>
            </Stack></Paper>)}
          </Stack> : null}
        </> : null}
        <Group justify="flex-end" gap="sm" wrap="wrap" className={styles.footer}>
          <Button variant="default" disabled={closingLocked} onClick={onClose}>{flow.result ? 'Cerrar' : 'Volver al documento'}</Button>
          {!flow.result && document && canCorrectRemission(document, flow.role) ? <>
            {!flow.uncertain ? <Button variant={flow.envelope ? 'light' : 'filled'} leftSection={<IconRefresh size={16} />} disabled={!canPreview} loading={flow.busy === 'preview'} onClick={() => void flow.preview()}>{flow.envelope ? 'Actualizar vista previa' : 'Revisar efectos'}</Button> : null}
            {flow.envelope ? <Button color="orange" disabled={!flow.canConfirm || !safePreservation || Boolean(flow.busy)} loading={flow.busy === 'confirm'} onClick={() => void flow.confirm()}>{flow.uncertain ? 'Reintentar la misma corrección' : 'Confirmar corrección histórica'}</Button> : null}
          </> : null}
        </Group>
      </Stack>
    </Modal>
    <RemissionCorrectionAssetPicker documentId={documentId} opened={Boolean(pickerItemId)} currentAssetId={pickerItem?.assetId ?? null} fullScreen={Boolean(mobile)} onClose={() => setPickerItemId(null)} onSelect={asset => {
      if (pickerItemId && flow.invalidate()) flow.setSelected(current => ({ ...current, [pickerItemId]: { assetId: asset.id, label: correctionAssetLabel(asset) } }));
      setPickerItemId(null);
    }} />
  </>;
}
