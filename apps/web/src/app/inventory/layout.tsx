'use client';

import AuthGuard from '@/components/AuthGuard';
import ResponsiveShell from '@/components/ResponsiveShell';
import { documentOperationRoles } from '@/lib/document-operation-links';

export default function InventoryLayout({ children }: { children: React.ReactNode }) {
  return (
    <AuthGuard
      allowedRoles={['ADMIN', 'OFFICE']}
      routeRoleRules={[
        { prefix: '/inventory/hour-meter', roles: ['ADMIN', 'OFFICE', 'OPERATOR'] },
        { prefix: '/inventory/ledger/document', roles: ['ADMIN', 'OFFICE', 'DRIVER', 'WAREHOUSE_TABLET'] },
        { prefix: '/inventory/provider-returns', roles: documentOperationRoles },
        { prefix: '/inventory/provider-pickups', roles: documentOperationRoles },
      ]}
    >
      <ResponsiveShell>{children}</ResponsiveShell>
    </AuthGuard>
  );
}
