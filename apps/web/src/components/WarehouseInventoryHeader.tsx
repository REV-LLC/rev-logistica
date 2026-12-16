import type { ReactNode } from 'react';
import classes from './WarehouseInventoryHeader.module.css';

export default function WarehouseInventoryHeader({ control, warehouseName, count }: {
  control: ReactNode;
  warehouseName?: string;
  count?: string;
}) {
  return <header className={classes.header}>
    <h1 className={classes.title}>Inventario</h1>
    <div className={classes.details}>
      <div className={classes.control}>{control}</div>
      {warehouseName && <span className={classes.warehouse}>{warehouseName}</span>}
      {count && <span className={classes.count}>{count}</span>}
    </div>
  </header>;
}
