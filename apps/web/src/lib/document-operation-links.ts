import { IconArrowsShuffle, IconBuildingWarehouse, IconFileCertificate, IconFilePlus } from '@tabler/icons-react';
import type { AppRole } from './auth';

export const documentOperationRoles: AppRole[] = ['ADMIN', 'OFFICE', 'DRIVER'];

export const documentOperationLinks = [
  {
    href: '/transport/generate',
    label: 'Generar documento',
    shortLabel: 'Generar documento',
    icon: IconFilePlus,
    roles: [...documentOperationRoles, 'WAREHOUSE_TABLET'] satisfies AppRole[],
  },
  {
    href: '/mobility-guides',
    label: 'Guías de movilidad',
    shortLabel: 'Guías',
    icon: IconFileCertificate,
    roles: documentOperationRoles,
  },
  {
    href: '/inventory/provider-returns',
    label: 'Entregas a proveedor',
    shortLabel: 'Entregas',
    icon: IconBuildingWarehouse,
    roles: documentOperationRoles,
  },
  {
    href: '/inventory/provider-pickups',
    label: 'Recogidas en proveedor',
    shortLabel: 'Recogidas',
    icon: IconArrowsShuffle,
    roles: documentOperationRoles,
  },
];
