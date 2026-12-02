export type CatalogOption = {
  groupKey: string;
  value: string;
  label: string;
  active: boolean;
  sortOrder: number;
};
export type CatalogGroup = {
  key: string;
  title: string;
  allowCustom: boolean;
  values?: string[];
};

export function selectCatalogOptions(
  options: CatalogOption[],
  groupKey: string,
  selected?: string | null,
) {
  const rows = options.filter((option) => option.groupKey === groupKey);
  const active = rows
    .filter((option) => option.active)
    .sort((a, b) => a.sortOrder - b.sortOrder);
  const result = active.map(({ value, label }) => ({ value, label }));
  if (selected && !result.some((option) => option.value === selected)) {
    const saved = rows.find((option) => option.value === selected);
    result.push({ value: selected, label: saved?.label ?? selected });
  }
  return result;
}
