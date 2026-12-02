"use client";

import { useEffect, useState } from "react";
import {
  ActionIcon,
  Alert,
  Button,
  Checkbox,
  Group,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { IconArrowDown, IconArrowUp, IconTrash } from "@tabler/icons-react";
import { api } from "@/lib/api";
import { useCatalog } from "./CatalogOptionsProvider";
import type { CatalogGroup, CatalogOption } from "@/lib/catalog-options";

type Row = Pick<CatalogOption, "value" | "label" | "active">;
export default function CatalogGroupEditor({ group }: { group: CatalogGroup }) {
  const { options, loading, refresh } = useCatalog();
  const [rows, setRows] = useState<Row[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    const configured = options
      .filter((option) => option.groupKey === group.key)
      .sort((a, b) => a.sortOrder - b.sortOrder);
    const absent = (group.values ?? [])
      .filter((value) => !configured.some((option) => option.value === value))
      .map((value) => ({ value, label: value, active: false }));
    setRows([...configured, ...absent]);
  }, [group, options]);
  const update = (index: number, patch: Partial<Row>) => {
    setSaved(false);
    setRows((current) =>
      current.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    );
  };
  const move = (index: number, delta: number) => {
    setSaved(false);
    setRows((current) => {
      const next = [...current];
      [next[index], next[index + delta]] = [next[index + delta], next[index]];
      return next;
    });
  };
  const save = async () => {
    setError(null);
    setSaved(false);
    setSaving(true);
    try {
      await api(`/catalog/options/${encodeURIComponent(group.key)}`, {
        method: "PUT",
        json: {
          options: rows.map(({ value, label, active }) => ({
            value,
            label,
            active,
          })),
        },
      });
      setSaved(true);
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo guardar.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <Stack gap="sm">
      <Text size="sm" c="dimmed">
        {group.allowCustom
          ? "Puedes agregar valores y cambiar sus etiquetas."
          : "Los códigos corresponden a procesos de la aplicación. Puedes cambiar sus etiquetas, orden y disponibilidad."}
      </Text>
      {rows.map((row, index) => (
        <Group key={index} wrap="wrap" align="center" gap="xs">
          <TextInput
            aria-label={`Código ${index + 1}`}
            value={row.value}
            readOnly={!group.allowCustom}
            disabled={loading || saving}
            onChange={(event) =>
              update(index, { value: event.currentTarget.value })
            }
            style={{ flex: "1 1 140px" }}
          />
          <TextInput
            aria-label={`Etiqueta ${index + 1}`}
            value={row.label}
            disabled={loading || saving}
            onChange={(event) =>
              update(index, { label: event.currentTarget.value })
            }
            style={{ flex: "2 1 180px" }}
          />
          <Checkbox
            label="Activa"
            checked={row.active}
            disabled={loading || saving}
            onChange={(event) =>
              update(index, { active: event.currentTarget.checked })
            }
          />
          <ActionIcon
            variant="subtle"
            aria-label={`Subir opción ${index + 1}`}
            disabled={index === 0 || saving}
            onClick={() => move(index, -1)}
          >
            <IconArrowUp size={16} />
          </ActionIcon>
          <ActionIcon
            variant="subtle"
            aria-label={`Bajar opción ${index + 1}`}
            disabled={index === rows.length - 1 || saving}
            onClick={() => move(index, 1)}
          >
            <IconArrowDown size={16} />
          </ActionIcon>
          {group.allowCustom ? (
            <ActionIcon
              color="red"
              variant="subtle"
              aria-label={`Eliminar opción ${index + 1}`}
              disabled={saving}
              onClick={() =>
                setRows((current) => current.filter((_, i) => i !== index))
              }
            >
              <IconTrash size={16} />
            </ActionIcon>
          ) : null}
        </Group>
      ))}
      {error ? <Alert color="red">{error}</Alert> : null}
      {saved ? <Alert color="green">Catálogo actualizado.</Alert> : null}
      <Group justify="space-between">
        {group.allowCustom ? (
          <Button
            variant="default"
            disabled={loading || saving}
            onClick={() =>
              setRows((current) => [
                ...current,
                { value: "", label: "", active: true },
              ])
            }
          >
            Agregar opción
          </Button>
        ) : (
          <span />
        )}
        <Button loading={saving} disabled={loading} onClick={save}>
          Guardar opciones
        </Button>
      </Group>
    </Stack>
  );
}
