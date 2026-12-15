"use client";
import {
  Alert,
  Button,
  Checkbox,
  Divider,
  Group,
  Modal,
  Paper,
  Radio,
  Select,
  Stack,
  Text,
  Textarea,
  TextInput,
} from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { downloadWorksiteTransferPdf } from "./worksite-transfer-pdf";
import { useState } from "react";
import {
  transferQuantity,
  transferSiteName,
  type TransferContext,
  type TransferHistory,
} from "./worksite-transfer";
import { useWorksiteTransfer } from "./use-worksite-transfer";
import styles from "./WorksiteTransferDialog.module.css";
export default function WorksiteTransferDialog({
  siteId,
  opened,
  context,
  receiving,
  onClose,
  onApplied,
}: {
  siteId: string;
  opened: boolean;
  context: TransferContext;
  receiving: TransferHistory | null;
  onClose: () => void;
  onApplied: () => void | Promise<void>;
}) {
  const flow = useWorksiteTransfer({
    siteId,
    opened,
    context,
    receiving,
    onApplied,
  });
  const mobile = useMediaQuery("(max-width: 768px)");
  const [fileError, setFileError] = useState<string | null>(null);
  const readonly = Boolean(flow.proposal) || flow.busy || flow.uncertain;
  const canPreview =
    flow.reason.trim().length >= 10 &&
    (receiving
      ? Boolean(flow.arrival)
      : Boolean(flow.destination) &&
        Object.keys(flow.selected).length > 0 &&
        Object.entries(flow.selected).every(([id, q]) => {
          const lot = context.lots.find((l) => l.sourceLedgerId === id);
          return (
            !!lot &&
            transferQuantity(q, lot.quantity, Boolean(lot.assetId)) &&
            (!lot.openingReviewRequired ||
              (flow.mode === "CORRECTION" &&
                Boolean(flow.openingReviews[id]?.originalDeliveredOn) &&
                Boolean(flow.openingReviews[id]?.billingStartsOn) &&
                flow.openingReviews[id]?.acknowledgeImportedDate === true))
          );
        }) &&
        (flow.mode === "CORRECTION" ||
          (Boolean(flow.departure) &&
            (!flow.arrived || Boolean(flow.arrival)))));
  const preview = flow.proposal?.preview;
  const invoices = preview?.annexes.filter((a) => a.invoiceNumber) ?? [];
  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={
        receiving
          ? `Registrar llegada · ${receiving.code}`
          : "Trasladar entre obras"
      }
      size="xl"
      fullScreen={Boolean(mobile)}
      closeOnClickOutside={!flow.busy && !flow.uncertain}
      closeOnEscape={!flow.busy && !flow.uncertain}
      withCloseButton={!flow.busy && !flow.uncertain}
    >
      <Stack className={styles.content}>
        {flow.error ? (
          <Alert color="red" role="alert">
            {flow.error}
          </Alert>
        ) : null}
        {flow.result ? (
          <>
            <Alert color="green" role="status">
              {flow.result.code}: operación aplicada. Inventario, PDF y anexos
              actualizados. No se enviaron mensajes.
            </Alert>
            {flow.result.documents.map((doc) => (
              <Button
                key={doc.id}
                variant="light"
                onClick={() => {
                  const file = flow.result!.pdfs.find(
                    (p) => p.documentId === doc.id,
                  );
                  setFileError(null);
                  void downloadWorksiteTransferPdf(
                    file?.id,
                    doc.consecutive,
                  ).catch((e) => setFileError(e.message));
                }}
              >
                Descargar PDF {doc.consecutive}
              </Button>
            ))}
            {fileError ? <Alert color="red">{fileError}</Alert> : null}
          </>
        ) : (
          <>
            <Text size="sm">Cliente: {context.site.customer.name}</Text>
            {!receiving ? (
              <>
                <Radio.Group
                  label="Motivo del cambio de obra"
                  value={flow.mode}
                  onChange={(v) => {
                    if (flow.invalidate()) flow.setMode(v);
                  }}
                >
                  <Stack gap="xs">
                    <Radio
                      disabled={readonly}
                      value="CORRECTION"
                      label="Error de oficina: corregir la obra y conservar el inicio de cobro original"
                    />
                    <Radio
                      disabled={readonly}
                      value="PHYSICAL"
                      label="Solicitud del cliente: traslado físico con fecha de salida y llegada"
                    />
                  </Stack>
                </Radio.Group>
                <Select
                  label="Obra de destino"
                  placeholder="Seleccionar obra del mismo cliente"
                  searchable
                  value={flow.destination}
                  disabled={readonly}
                  data={context.destinations.map((site) => ({
                    value: site.id,
                    label: transferSiteName(site),
                    disabled:
                      flow.mode === "PHYSICAL" &&
                      (!site.active || !site.worksite.active),
                  }))}
                  onChange={(v) => {
                    if (flow.invalidate()) flow.setDestination(v ?? "");
                  }}
                  comboboxProps={{
                    withinPortal: true,
                    position: "bottom",
                    middlewares: { flip: true, shift: true },
                  }}
                />
                <Text fw={700}>Equipos o materiales por trasladar</Text>
                <Text size="xs" c="dimmed">
                  Se muestran lotes pendientes de la obra con su remisión y
                  propietario. En una corrección, selecciona renglones de una
                  mismo documento de origen.
                </Text>
                <Stack gap="xs" className={styles.lots}>
                  {context.lots.map((lot) => (
                    <Paper key={lot.sourceLedgerId} p="sm" withBorder>
                      <Stack gap={5}>
                        <Checkbox
                          disabled={
                            readonly ||
                            Boolean(
                              lot.openingReviewRequired &&
                              flow.mode !== "CORRECTION",
                            ) ||
                            (Boolean(lot.issue) &&
                              !(
                                lot.openingReviewRequired &&
                                flow.mode === "CORRECTION"
                              ))
                          }
                          label={`${lot.label} · ${lot.documentNumber}`}
                          checked={lot.sourceLedgerId in flow.selected}
                          onChange={(e) => {
                            const checked = e.currentTarget.checked;
                            if (flow.invalidate())
                              flow.setSelected((current) => {
                                const next = { ...current };
                                if (checked)
                                  next[lot.sourceLedgerId] = lot.assetId
                                    ? "1"
                                    : lot.quantity;
                                else delete next[lot.sourceLedgerId];
                                return next;
                              });
                          }}
                        />
                        <Text size="xs">
                          {lot.owner} ·{" "}
                          {lot.openingReviewRequired
                            ? "Fecha de carga (no acredita entrega)"
                            : "Entrega"}{" "}
                          {lot.deliveredOn} · Disponible {lot.quantity}
                        </Text>
                        {lot.openingReviewRequired?<Text size="xs">Lote del saldo inicial: {lot.sourceLedgerId}</Text>:null}
                        {lot.issue ? (
                          <Text size="xs" c="orange">
                            {lot.issue}
                          </Text>
                        ) : null}
                        {lot.openingReviewRequired &&
                        lot.sourceLedgerId in flow.selected ? (
                          <Stack gap="xs">
                            <Alert color="orange">
                              Saldo inicial importado. La fecha de carga no
                              prueba cuándo se entregó ni desde cuándo se cobra.
                              Confirma los datos originales con el soporte
                              disponible.
                            </Alert>
                            {(
                              [
                                [
                                  "originalDeliveredOn",
                                  "Fecha original de entrega confirmada",
                                ],
                                [
                                  "billingStartsOn",
                                  "Inicio de cobro original confirmado",
                                ],
                              ] as const
                            ).map(([field, label]) => (
                              <TextInput
                                key={field}
                                type="date"
                                label={label}
                                required
                                disabled={readonly}
                                value={
                                  flow.openingReviews[lot.sourceLedgerId]?.[
                                    field
                                  ] ?? ""
                                }
                                max={field==="originalDeliveredOn"?lot.deliveredOn:undefined}
                                onChange={(e) => {
                                  const value = e.currentTarget.value;
                                  if (flow.invalidate())
                                    flow.setOpeningReviews((old) => ({
                                      ...old,
                                      [lot.sourceLedgerId]: {
                                        ...(old[lot.sourceLedgerId] ?? {
                                          originalDeliveredOn: "",
                                          billingStartsOn: "",
                                        }),
                                        [field]: value,
                                        acknowledgeImportedDate: false,
                                      },
                                    }));
                                }}
                              />
                            ))}
                            <Checkbox
                              label="Confirmo la obra de destino, el propietario, la cantidad y estas fechas originales; la fecha de carga no es una entrega comprobada"
                              disabled={readonly}
                              checked={
                                flow.openingReviews[lot.sourceLedgerId]
                                  ?.acknowledgeImportedDate ?? false
                              }
                              onChange={(e) => {
                                const checked = e.currentTarget.checked;
                                if (flow.invalidate())
                                  flow.setOpeningReviews((old) => ({
                                    ...old,
                                    [lot.sourceLedgerId]: {
                                      ...(old[lot.sourceLedgerId] ?? {
                                        originalDeliveredOn: "",
                                        billingStartsOn: "",
                                      }),
                                      acknowledgeImportedDate: checked,
                                    },
                                  }));
                              }}
                            />
                          </Stack>
                        ) : null}
                        {!lot.assetId && lot.sourceLedgerId in flow.selected ? (
                          <TextInput
                            label={`Cantidad de ${lot.label}`}
                            inputMode="decimal"
                            disabled={readonly}
                            value={flow.selected[lot.sourceLedgerId]}
                            onChange={(e) => {
                              const v = e.currentTarget.value;
                              if (flow.invalidate())
                                flow.setSelected((s) => ({
                                  ...s,
                                  [lot.sourceLedgerId]: v,
                                }));
                            }}
                          />
                        ) : null}
                      </Stack>
                    </Paper>
                  ))}
                </Stack>
                {context.issues.map((issue) => (
                  <Alert key={issue.reference} color="orange">
                    {issue.message}
                  </Alert>
                ))}
              </>
            ) : (
              <Alert>
                {transferSiteName(receiving.originSite)} →{" "}
                {transferSiteName(receiving.destinationSite)}.{" "}
                {receiving.lines
                  .map(
                    (line) => `${line.quantity} ${line.sourceMetadata.label}`,
                  )
                  .join(", ")}
              </Alert>
            )}
            {receiving || flow.mode === "PHYSICAL" ? (
              <>
                <Alert color="blue">
                  Origen cobra hasta el día de llegada inclusive, también
                  durante el tránsito. Destino empieza al día siguiente. Las
                  fechas y horas se registran en Colombia.
                </Alert>
                {!receiving ? (
                  <>
                    <TextInput
                      type="datetime-local"
                      label="Fecha y hora reales de salida"
                      value={flow.departure}
                      disabled={readonly}
                      onChange={(e) => {
                        if (flow.invalidate())
                          flow.setDeparture(e.currentTarget.value);
                      }}
                    />
                    <Checkbox
                      label="El equipo ya llegó a destino"
                      checked={flow.arrived}
                      disabled={readonly}
                      onChange={(e) => {
                        if (flow.invalidate())
                          flow.setArrived(e.currentTarget.checked);
                      }}
                    />
                  </>
                ) : null}
                {receiving || flow.arrived ? (
                  <TextInput
                    type="datetime-local"
                    label="Fecha y hora reales de llegada"
                    value={flow.arrival}
                    disabled={readonly}
                    onChange={(e) => {
                      if (flow.invalidate())
                        flow.setArrival(e.currentTarget.value);
                    }}
                  />
                ) : null}
              </>
            ) : (
              <Alert color="orange">
                Rectifica la atribución histórica de los renglones
                seleccionados. Conserva el inicio de cobro original y la
                remisión firmada; genera documentos de rectificación y
                revisiones de anexos.
              </Alert>
            )}
            <Textarea
              label="Motivo detallado"
              required
              minRows={3}
              maxLength={2000}
              value={flow.reason}
              disabled={readonly}
              description="Mínimo 10 caracteres. Quedará en la auditoría y el PDF."
              onChange={(e) => {
                if (flow.invalidate()) flow.setReason(e.currentTarget.value);
              }}
            />
            {preview ? (
              <>
                <Divider />
                <Text fw={700}>Vista previa · {preview.code}</Text>
                <Text>
                  {preview.origin.name} → {preview.destination.name}
                </Text>
                {preview.mode === "PHYSICAL" ? (
                  <Text>
                    Origen cobra hasta:{" "}
                    {preview.originBillsThrough ??
                      "el día de llegada, pendiente de registrar"}
                    . Destino comienza:{" "}
                    {preview.destinationBillsFrom ??
                      "el día siguiente a la llegada"}
                    .
                  </Text>
                ) : null}
                {preview.items.map((item) => (
                  <Paper withBorder p="sm" key={item.sourceLedgerId}>
                    <Text fw={600}>
                      {item.quantity} × {item.label}
                    </Text>
                    <Text size="sm">
                      {item.openingOriginReview ? (
                        <span>
                          Saldo inicial (lote {item.sourceLedgerId}): carga{" "}
                          {item.openingOriginReview.importedAt.slice(0, 10)};
                          entrega confirmada{" "}
                          {item.openingOriginReview.originalDeliveredOn}; cobro
                          confirmado {item.openingOriginReview.billingStartsOn}.
                          Obra anterior: {preview.origin.name}; obra confirmada:{" "}
                          {preview.destination.name}.
                        </span>
                      ) : null}
                      Propietario: {item.owner}. Documento de origen:{" "}
                      {item.originalDocument}.
                    </Text>
                    <Text size="sm">
                      Inicio de cobro en destino:{" "}
                      {preview.arrivedAt
                        ? item.billingStartsOn
                        : "pendiente de llegada"}{" "}
                      · Mínimo conservado: {item.minimumDays} días · Días
                      previos acreditados: {item.priorBillableDays}.
                    </Text>
                  </Paper>
                ))}
                <Text fw={600}>Anexos guardados afectados</Text>
                {!preview.annexes.length ? (
                  <Text size="sm">
                    No hay revisiones guardadas por actualizar. Los anexos en
                    vivo reflejarán el historial del traslado.
                  </Text>
                ) : (
                  preview.annexes.map((annex) => (
                    <Paper key={annex.draftId} withBorder p="sm">
                      <Text size="sm">
                        {annex.annexCode}: r{annex.expectedRevision} → r
                        {annex.newRevision} · {annex.period.from} a{" "}
                        {annex.period.to}
                      </Text>
                      <Text size="sm">
                        Total {annex.beforeTotals.total} →{" "}
                        {annex.afterTotals.total}
                        {annex.invoiceNumber
                          ? ` · Factura ${annex.invoiceNumber}`
                          : ""}
                      </Text>
                    </Paper>
                  ))
                )}
                {preview.warnings.map((w) => (
                  <Text key={w} size="xs" c="dimmed">
                    {w}
                  </Text>
                ))}
                {preview.blockers.map((b) => (
                  <Alert key={b} color="red">
                    {b}
                  </Alert>
                ))}
                <Checkbox
                  label="Revisé obras, equipos, cantidades, fechas de cobro y efectos en anexos"
                  checked={flow.ack}
                  disabled={flow.busy}
                  onChange={(e) => flow.setAck(e.currentTarget.checked)}
                />
                {invoices.length ? (
                  <Checkbox
                    label={`Autorizo nuevas revisiones de anexos con factura (${invoices.map((a) => a.invoiceNumber).join(", ")}). La factura externa conserva su referencia y requiere revisión separada.`}
                    checked={flow.invoiceAck}
                    disabled={flow.busy}
                    onChange={(e) =>
                      flow.setInvoiceAck(e.currentTarget.checked)
                    }
                  />
                ) : null}
              </>
            ) : null}
          </>
        )}
        <Group justify="flex-end" wrap="wrap" className={styles.footer}>
          <Button
            variant="default"
            disabled={flow.busy || flow.uncertain}
            onClick={onClose}
          >
            Cerrar
          </Button>
          {!flow.result ? (
            preview ? (
              <>
                <Button
                  variant="light"
                  disabled={flow.busy || flow.uncertain}
                  onClick={() => flow.invalidate()}
                >
                  Editar propuesta
                </Button>
                <Button
                  color="orange"
                  loading={flow.busy}
                  disabled={
                    flow.busy ||
                    !flow.ack ||
                    Boolean(invoices.length && !flow.invoiceAck) ||
                    Boolean(preview.blockers.length) ||
                    flow.proposal?.status !== "PREVIEW"
                  }
                  onClick={() => void flow.confirm()}
                >
                  {flow.uncertain
                    ? "Reintentar la misma operación"
                    : "Confirmar traslado"}
                </Button>
              </>
            ) : (
              <Button
                loading={flow.busy}
                disabled={flow.busy || !canPreview}
                onClick={() => void flow.preview()}
              >
                Revisar efectos
              </Button>
            )
          ) : null}
        </Group>
      </Stack>
    </Modal>
  );
}
