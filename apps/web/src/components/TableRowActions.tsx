"use client";

import { forwardRef, type ReactNode } from "react";
import Link from "next/link";
import {
  ActionIcon,
  Group,
  Tooltip,
  createPolymorphicComponent,
  type ActionIconProps,
} from "@mantine/core";
import {
  tableActionIcons,
  tableActionColors,
  type TableActionKind,
} from "./tables/table-actions";
import styles from "./TableRowActions.module.css";

type ActionPresentation = {
  label: string;
  kind?: TableActionKind;
  icon?: ReactNode;
  title?: string;
  expanded?: boolean;
  controls?: string;
  active?: boolean;
};
export type TableRowAction = ActionPresentation & {
  key: string;
  onClick?: () => void;
  href?: string;
  prefetch?: boolean;
  color?: string;
  disabled?: boolean;
  loading?: boolean;
};
type TableActionButtonProps = ActionIconProps &
  ActionPresentation & {
    actionKey?: string;
    density?: "standard" | "compact";
    tooltip?: boolean;
  };

export const TableActionButton = createPolymorphicComponent<
  "button",
  TableActionButtonProps
>(
  forwardRef<HTMLButtonElement, TableActionButtonProps>(
    function TableActionButton(
      {
        label,
        kind,
        icon,
        title,
        expanded,
        controls,
        active,
        actionKey,
        className,
        color,
        density = "standard",
        tooltip = true,
        ...props
      },
      ref,
    ) {
      const Icon = kind ? tableActionIcons[kind] : null;
      const button = (
        <ActionIcon
          {...props}
          ref={ref}
          aria-label={label}
          aria-expanded={expanded}
          aria-controls={controls}
          data-action={kind ?? actionKey}
          data-active={active || undefined}
          data-density={density}
          className={[styles.action, className].filter(Boolean).join(" ")}
          color={color ?? (kind ? tableActionColors[kind] : "gray")}
          size="sm"
          variant="light"
        >
          {Icon ? <Icon size={16} stroke={1.8} aria-hidden="true" /> : icon}
        </ActionIcon>
      );
      return tooltip ? (
        <Tooltip label={title ?? label} withArrow>
          {button}
        </Tooltip>
      ) : (
        button
      );
    },
  ),
);

export default function TableRowActions({
  actions,
  justify = "flex-end",
}: {
  actions: TableRowAction[];
  justify?: "flex-end" | "flex-start" | "center";
}) {
  return (
    <Group gap={6} justify={justify} wrap="nowrap">
      {actions.map(({ key, href, prefetch, ...action }) =>
        href ? (
          <TableActionButton
            key={key}
            {...action}
            actionKey={key}
            component={Link}
            href={href}
            prefetch={prefetch}
          />
        ) : (
          <TableActionButton key={key} {...action} actionKey={key} />
        ),
      )}
    </Group>
  );
}
