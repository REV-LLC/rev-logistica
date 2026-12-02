'use client';

import { CatalogSelect } from '@/components/catalog/CatalogSelect';

import { Select, type SelectProps } from '@mantine/core';

export type ChargeType = 'DAY' | 'HOUR';


type Props = Omit<SelectProps, 'data' | 'value' | 'onChange'> & {
  value: ChargeType;
  onChange: (value: ChargeType) => void;
};

export default function ChargeTypeSelect({
  label = 'Cobro',
  value,
  onChange,
  ...props
}: Props) {
  return (
    <CatalogSelect
      label={label}
      catalogGroup="CHARGE_TYPES"
      value={value}
      onChange={(nextValue) => onChange((nextValue as ChargeType | null) ?? 'DAY')}
      {...props}
    />
  );
}