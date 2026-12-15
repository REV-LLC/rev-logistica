'use client';

import { Alert, Badge, Group, Paper, SimpleGrid, Stack, Text, Title } from '@mantine/core';
import { correctionDate, correctionMoney, correctionSiteLabel, type CorrectionPreview, type CorrectionSite } from './remission-correction';
import styles from './RemissionCorrectionDialog.module.css';

const totals = [
  ['rentalGross', 'Alquiler bruto'], ['rentalDiscount', 'Descuentos'], ['rentalNet', 'Alquiler neto'],
  ['gross', 'Bruto'], ['discount', 'Descuento'], ['net', 'Neto'], ['subtotal', 'Subtotal'], ['total', 'Total'],
] as const;
function amount(value: string | number | undefined) {
  return value !== undefined && Number.isFinite(Number(value)) ? correctionMoney.format(Number(value)) : 'Pendiente de revisión';
}
function Comparison({ before, after }: { before: string; after: string }) {
  return <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
    <Paper withBorder p="sm" radius="md"><Text size="xs" c="dimmed">Antes</Text><Text size="sm" className={styles.breakable}>{before}</Text></Paper>
    <Paper withBorder p="sm" radius="md"><Text size="xs" c="dimmed">Después</Text><Text size="sm" fw={600} className={styles.breakable}>{after}</Text></Paper>
  </SimpleGrid>;
}

export default function RemissionCorrectionPreview({ preview, sites }: { preview: CorrectionPreview; sites: CorrectionSite[] }) {
  const siteName = (id: string) => { const site = sites.find(item => item.id === id); return site ? `${site.customer.name} / ${correctionSiteLabel(site)}` : 'Obra afectada'; };
  return <Stack gap="md" data-correction-preview>
    <Title order={3} size="h4">Vista previa de la corrección</Title>
    {preview.blockers.length ? <Alert color="red" title="No se puede aplicar esta propuesta" role="alert"><Stack gap={5}>{preview.blockers.map((message, index) => <Text size="sm" key={index}>{message}</Text>)}</Stack></Alert> : null}
    {preview.warnings.length ? <Alert color="orange" title="Revisa estos efectos"><Stack gap={5}>{preview.warnings.map((message, index) => <Text size="sm" key={index}>{message}</Text>)}</Stack></Alert> : null}
    <Alert color="blue" title="Se conserva la entrega original">
      <Text size="sm">Fecha y hora: {correctionDate(preview.preserved.docDate)}. Las cantidades se conservan.</Text>
      <Text size="sm">El PDF anterior quedará archivado. La firma y las fotos corresponden a la entrega original; esta corrección no registra otra entrega.</Text>
    </Alert>
    {(!preview.preserved.files || !preview.preserved.quantities || !preview.pdf.archivePrevious) ? <Alert color="red" role="alert">No se confirmó la conservación de documentos o cantidades. Genera una nueva vista previa antes de continuar.</Alert> : null}
    {preview.siteChange ? <Stack gap="xs"><Text fw={700}>Cliente y obra</Text><Comparison before={`${preview.siteChange.before.customer} / ${preview.siteChange.before.label}`} after={`${preview.siteChange.after.customer} / ${preview.siteChange.after.label}`} /></Stack> : null}
    {preview.itemChanges.map(change => <Paper withBorder p="md" radius="md" key={change.itemId}>
      <Stack gap="sm">
        <Group justify="space-between"><Text fw={700}>Equipo corregido</Text><Badge variant="light">Cantidad: {change.quantity}</Badge></Group>
        <Comparison before={change.before.label} after={change.after.label} />
        {(change.before.ownerWarehouseName || change.after.ownerWarehouseName) ? <><Text size="sm" fw={600}>Propietario / procedencia</Text><Comparison before={change.before.ownerWarehouseName || 'Según el registro original'} after={change.after.ownerWarehouseName || 'Según la revisión histórica'} /></> : null}
        {(change.before.sourceWarehouseName || change.after.sourceWarehouseName) ? <><Text size="sm" fw={600}>Salida física</Text><Comparison before={change.before.sourceWarehouseName || 'Según el registro original'} after={change.after.sourceWarehouseName || 'Según la revisión histórica'} /></> : null}
      </Stack>
    </Paper>)}
    {preview.inventoryEffects.length ? <Stack gap="sm"><Text fw={700}>Efectos en inventario</Text>{preview.inventoryEffects.map((effect, index) => <Paper withBorder p="sm" radius="md" key={index}><Stack gap="xs"><Text size="sm" fw={600}>{effect.label}</Text><Comparison before={effect.before} after={effect.after} /><Text size="xs" c="dimmed">Movimiento original: {correctionDate(effect.effectiveAt)}</Text></Stack></Paper>)}</Stack> : null}
    <Stack gap="sm">
      <Text fw={700}>Anexos guardados afectados</Text>
      {!preview.annexes.length ? <Text size="sm" c="dimmed">No hay anexos guardados que deban revisarse. El historial corregido se reflejará al consultar los anexos en vivo, desde su fecha original.</Text> : null}
      {preview.annexes.map(annex => <Paper withBorder p="sm" radius="md" key={annex.draftId}><Stack gap="xs">
        <Group justify="space-between" wrap="wrap"><Text fw={600}>Anexo {annex.annexCode}</Text><Badge variant="light">Revisión {annex.expectedRevision} → {annex.newRevision}</Badge></Group>
        <Text size="sm" c="dimmed">{annex.siteName || annex.siteLabel || siteName(annex.siteId)}</Text>
        {annex.invoiceNumber ? <Alert color="orange"><Text size="sm">Factura asociada: {annex.invoiceNumber}. Se conserva esta referencia; la factura externa no se modifica.</Text></Alert> : null}
        {totals.filter(([key]) => annex.beforeTotals[key] !== undefined || annex.afterTotals[key] !== undefined).map(([key, label]) => <Group key={key} justify="space-between" wrap="wrap"><Text size="sm">{label}</Text><Text size="sm" className={styles.mono}>{amount(annex.beforeTotals[key])} → {amount(annex.afterTotals[key])}</Text></Group>)}
      </Stack></Paper>)}
      {preview.annexes.length ? <Text size="xs" c="dimmed">Se conservan las revisiones anteriores. El cálculo mantiene las decisiones manuales y cargos ajenos a esta corrección.</Text> : null}
    </Stack>
    {preview.liveSites.length ? <Stack gap={5}><Text fw={700}>Anexos en vivo</Text><Text size="sm" c="dimmed">Las consultas sin guardar reflejarán el historial corregido desde la fecha original, sin crear cortes adicionales.</Text>{preview.liveSites.map((value, index) => <Text size="sm" key={index}>{sites.some(site => site.id === value) ? siteName(value) : /^[0-9a-f-]{36}$/i.test(value) ? 'Obra afectada' : value}</Text>)}</Stack> : null}
  </Stack>;
}
