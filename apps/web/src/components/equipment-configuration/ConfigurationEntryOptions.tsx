"use client";

import { CatalogSelect } from '@/components/catalog/CatalogSelect';
import { useState } from "react";
import {
  Button,
  Checkbox,
  Divider,
  Group,
  Modal,
  NumberInput,
  Select,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import {
  type ConfigurationEntry,
  configurationError,
  configurationPartAction,
  entryName,
  partRoleLabels,
} from "./types";
type Props = {
  entry: ConfigurationEntry;
  creating: boolean;
  disabled?: boolean;
  accessoryParent: boolean;
  onCancel: () => void;
  onApply: (entry: ConfigurationEntry) => void;
  onRemove: () => void;
  onConfigurePart?: () => void;
};
export default function ConfigurationEntryOptions({
  entry,
  creating,
  disabled,
  accessoryParent,
  onCancel,
  onApply,
  onRemove,
  onConfigurePart,
}: Props) {
  const [draft, setDraft] = useState(entry);
  const [error, setError] = useState("");
  const individual =
    !!draft.assetId ||
    draft.newPart?.kind === "INDIVIDUAL" ||
    draft.accessory?.kind === "INDIVIDUAL";
  const patch = (changes: Partial<ConfigurationEntry>) => {
    setDraft((previous) => ({ ...previous, ...changes }));
    setError("");
  };
  const patchNew = (
    changes: Partial<NonNullable<ConfigurationEntry["newPart"]>>,
  ) => patch({ newPart: { ...draft.newPart!, ...changes } });
  const action = configurationPartAction(draft);
  return (
    <Modal
      opened
      onClose={onCancel}
      title={
        draft.newPart
          ? `Nuevo ${partRoleLabels[draft.role].toLowerCase()}`
          : entryName(entry)
      }
      centered
      size="md"
      closeOnClickOutside={!disabled}
      withCloseButton={!disabled}
      closeOnEscape={!disabled}
    >
      <Stack gap="md">
        <Text size="sm" c="dimmed">{partRoleLabels[draft.role]}</Text>
        {draft.newPart ? (
          <>
            <TextInput
              label="Nombre"
              required
              maxLength={160}
              value={draft.newPart.name}
              disabled={disabled}
              onChange={(event) =>
                patchNew({ name: event.currentTarget.value })
              }
            />
            {draft.role === "ACCESSORY" ? (
              <CatalogSelect
                label="Cómo se controla"
                value={draft.newPart.kind}
                allowDeselect={false}
                disabled={disabled}
                catalogGroup="IMPLEMENT_CONTROL_TYPES"
                onChange={(kind) =>
                  patch({
                    quantity: 1,
                    maximumQuantity: null,
                    newPart: {
                      ...draft.newPart!,
                      kind: kind as NonNullable<
                        ConfigurationEntry["newPart"]
                      >["kind"],
                      initialQuantity: 1,
                    },
                  })
                }
              />
            ) : null}
            {individual ? (
              <Text size="sm" c="dimmed">
                Se creará una pieza en bodega.
              </Text>
            ) : (
              <NumberInput
                label="Cantidad inicial en bodega"
                min={1}
                max={1000000}
                allowDecimal={false}
                value={draft.newPart.initialQuantity}
                disabled={disabled}
                onChange={(value) =>
                  patchNew({ initialQuantity: Number(value) })
                }
              />
            )}
            {draft.role === "COMPONENT" && !accessoryParent ? (
              <Checkbox
                label="Pertenece únicamente a este equipo"
                checked={draft.newPart.exclusive}
                disabled={disabled}
                onChange={(event) =>
                  patchNew({
                    exclusive: event.currentTarget.checked,
                    compatibility: "PARENT",
                  })
                }
              />
            ) : null}
            {!accessoryParent ? (
              <CatalogSelect
                label="Puede usarse con"
                value={draft.newPart.compatibility ?? "PARENT"}
                allowDeselect={false}
                disabled={disabled || draft.newPart.exclusive}
                catalogGroup="IMPLEMENT_COMPATIBILITY_SCOPES"
                onChange={(value) =>
                  patchNew({
                    compatibility: value as "PARENT" | "SUBFAMILY" | "FAMILY",
                  })
                }
              />
            ) : null}
          </>
        ) : null}
        {draft.familyId ? (
          <Text size="sm" c="dimmed">
            Se propondrán unidades de esta familia al preparar el documento.
          </Text>
        ) : (
          <Checkbox
            label="Proponer al preparar el documento"
            checked={draft.defaultIncluded}
            disabled={disabled}
            onChange={(event) =>
              patch({ defaultIncluded: event.currentTarget.checked })
            }
          />
        )}
        {!individual ? (
          <NumberInput
            label="Cantidad recomendada"
            min={1}
            max={1000000}
            allowDecimal={false}
            disabled={disabled}
            value={draft.quantity}
            onChange={(value) => patch({ quantity: Number(value) })}
          />
        ) : null}
        {error ? (
          <Text role="alert" c="red" size="sm">
            {error}
          </Text>
        ) : null}
        {!creating ? (
          <>
            <Divider />
            {action && onConfigurePart ? (
              <Button
                variant="light"
                disabled={disabled}
                onClick={() => {
                  if (
                    JSON.stringify(draft) !== JSON.stringify(entry) &&
                    !window.confirm(
                      "Hay opciones sin aplicar. ¿Descartarlas y abrir la configuración del elemento?",
                    )
                  )
                    return;
                  onConfigurePart();
                }}
              >
                {action}
              </Button>
            ) : null}
            <Button
              variant="subtle"
              color="red"
              disabled={disabled}
              onClick={() => {
                if (
                  window.confirm(
                    "¿Desvincular este elemento? No se elimina del inventario ni se modifica su historial.",
                  )
                )
                  onRemove();
              }}
            >
              Desvincular del equipo
            </Button>
          </>
        ) : null}
        <Group justify="center" gap="sm" wrap="wrap" mt="sm">
          <Button variant="default" disabled={disabled} onClick={onCancel}>
            Cancelar
          </Button>
          <Button
            disabled={disabled}
            onClick={() => {
              const issue = configurationError({
                version: 0,
                entries: [draft],
              });
              if (issue) {
                setError(issue);
                return;
              }
              onApply({ ...draft, required: false, maximumQuantity: null });
            }}
          >
            {creating ? "Agregar al conjunto" : "Aplicar"}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
