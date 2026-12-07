"use client";

import { forwardRef, type ComponentPropsWithoutRef } from "react";
import { Table, Paper, type PaperProps, type TableProps } from "@mantine/core";
import styles from "./EntityTable.module.css";

type EntityTableProps = TableProps &
  Omit<ComponentPropsWithoutRef<"table">, keyof TableProps>;

// The same table surface under data-driven lists and editable/compound rows.
// Keep Mantine's row components, scrolling, refs and event handlers intact.
const EntityTableRoot = forwardRef<HTMLTableElement, EntityTableProps>(
  function EntityTable({ className, ...props }, ref) {
    return (
      <Table
        {...props}
        ref={ref}
        className={[styles.table, className].filter(Boolean).join(" ")}
        striped={false}
        highlightOnHover
        withRowBorders
        withColumnBorders={false}
        withTableBorder={false}
        verticalSpacing="md"
        horizontalSpacing="md"
      />
    );
  },
);

const EntityTableMobileRow = forwardRef<
  HTMLDivElement,
  PaperProps & Omit<ComponentPropsWithoutRef<"div">, keyof PaperProps>
>(function EntityTableMobileRow({ className, ...props }, ref) {
  return (
    <Paper
      {...props}
      ref={ref}
      p="md"
      className={[styles.mobileRow, className].filter(Boolean).join(" ")}
    />
  );
});

export const EntityTable = Object.assign(EntityTableRoot, {
  Thead: Table.Thead,
  Tbody: Table.Tbody,
  Tfoot: Table.Tfoot,
  Tr: Table.Tr,
  Th: Table.Th,
  Td: Table.Td,
  Caption: Table.Caption,
  ScrollContainer: Table.ScrollContainer,
  MobileRow: EntityTableMobileRow,
});
