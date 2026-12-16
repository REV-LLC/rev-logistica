'use client';

import Link from '@/components/PageTransitionLink';
import type { AppRole } from '@/lib/auth';
import { documentOperationLinks } from '@/lib/document-operation-links';
import styles from './DocumentOperationsBar.module.css';

export default function DocumentOperationsBar({ role }: { role: AppRole | null }) {
  const links = role ? documentOperationLinks.filter((link) => link.roles.includes(role)) : [];
  if (!links.length) return null;

  return (
    <nav aria-label="Operaciones de documentos" className={styles.bar}>
      {links.map(({ href, label, shortLabel, icon: Icon }) => (
        <Link key={href} href={href} className={styles.action} aria-label={label}>
          <Icon size={18} stroke={1.8} aria-hidden="true" />
          <span>{shortLabel}</span>
        </Link>
      ))}
    </nav>
  );
}
