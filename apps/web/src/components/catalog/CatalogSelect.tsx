"use client";

import { forwardRef } from "react";
import {
  NativeSelect,
  Select,
  type NativeSelectProps,
  type SelectProps,
} from "@mantine/core";
import { useCatalog, useCatalogOptions } from "./CatalogOptionsProvider";

type Props = Omit<SelectProps, "data"> & { catalogGroup: string };
export const CatalogSelect = forwardRef<HTMLInputElement, Props>(
  function CatalogSelect(
    { catalogGroup, value, disabled, error, ...props },
    ref,
  ) {
    const catalog = useCatalog();
    const options = useCatalogOptions(catalogGroup, value);
    return (
      <Select
        {...props}
        ref={ref}
        value={value}
        data={options}
        disabled={disabled || catalog.loading || Boolean(catalog.error)}
        error={error ?? catalog.error}
        nothingFoundMessage="No hay opciones activas en Catálogo de ítems"
      />
    );
  },
);

type NativeProps = Omit<NativeSelectProps, "data"> & { catalogGroup: string };
export const CatalogNativeSelect = forwardRef<HTMLSelectElement, NativeProps>(
  function CatalogNativeSelect(
    { catalogGroup, value, disabled, error, ...props },
    ref,
  ) {
    const catalog = useCatalog();
    const options = useCatalogOptions(
      catalogGroup,
      value == null ? null : String(value),
    );
    return (
      <NativeSelect
        {...props}
        ref={ref}
        value={value}
        data={options}
        disabled={disabled || catalog.loading || Boolean(catalog.error)}
        error={error ?? catalog.error}
      />
    );
  },
);
