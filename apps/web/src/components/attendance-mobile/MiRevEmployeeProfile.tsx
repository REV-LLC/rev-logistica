'use client';

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { IconLoader2, IconRefresh, IconUserCircle } from '@tabler/icons-react';
import EmployeeAvatar from '@/components/EmployeeAvatar';
import { getToken } from '@/lib/auth';
import { api, ApiError } from '@/lib/api';
import { employeeProfileName, type EmployeeProfileIdentity } from '@/lib/employee-profile';
import MiRevPortalWorkspace from './MiRevPortalWorkspace';
import styles from './mobile-attendance.module.css';

type ProfileState = { status: 'loading' } | { status: 'ready'; employee: EmployeeProfileIdentity } | { status: 'error'; missing: boolean };
const ProfileContext = createContext<{ state: ProfileState; retry: () => void } | null>(null);
const EmployeeProfile = dynamic(() => import('@/components/EmployeeProfile'), { loading: () => <p role="status">Cargando tu perfil…</p> });

export function MiRevEmployeeProvider({ enabled, onExpired, children }: { enabled: boolean; onExpired: () => void; children: ReactNode }) {
  const [state, setState] = useState<ProfileState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt(value => value + 1), []);
  useEffect(() => {
    if (!enabled) { setState({ status: 'loading' }); return; }
    let controller: AbortController | null = null;
    let disposed = false;
    const token = getToken();
    setState({ status: 'loading' });
    const refresh = () => {
      if (document.hidden || disposed) return;
      controller?.abort();
      const current = new AbortController();
      controller = current;
      // Resolve only the signed-in employee, including after resuming the PWA.
      api<EmployeeProfileIdentity>('/employee-portal/profile', { signal: current.signal, cache: 'no-store', redirectOnAuthError: false })
        .then(employee => {
          if (current.signal.aborted || disposed) return;
          if (getToken() !== token) { onExpired(); return; }
          setState({ status: 'ready', employee });
        })
        .catch(error => {
          if (current.signal.aborted || disposed) return;
          if (error instanceof ApiError && error.status === 401) { onExpired(); return; }
          if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
            setState({ status: 'error', missing: error.status === 404 });
            return;
          }
          // Keep the visible profile during a temporary background network failure.
          setState(previous => previous.status === 'ready' ? previous : { status: 'error', missing: false });
        });
    };
    refresh();
    window.addEventListener('focus', refresh);
    window.addEventListener('pageshow', refresh);
    document.addEventListener('visibilitychange', refresh);
    const interval = window.setInterval(refresh, 60000);
    return () => {
      disposed = true; controller?.abort(); window.clearInterval(interval);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('pageshow', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [enabled, attempt, onExpired]);
  return <ProfileContext.Provider value={{ state, retry }}>{children}</ProfileContext.Provider>;
}

export function MiRevProfileButton({ active }: { active: boolean }) {
  const context = useContext(ProfileContext);
  const employee = context?.state.status === 'ready' ? context.state.employee : null;
  return <Link href="/attendance/mobile/profile" className={styles.profileButton} aria-label={employee ? `Mi perfil: ${employeeProfileName(employee)}` : 'Mi perfil'} aria-current={active ? 'page' : undefined} title="Mi perfil">
    {employee ? <EmployeeAvatar employee={employee} size={40} /> : <IconUserCircle size={32} stroke={1.5} aria-hidden="true" />}
  </Link>;
}

export default function MiRevEmployeeProfile() {
  const context = useContext(ProfileContext);
  if (!context || context.state.status === 'loading') return <div className={styles.profileLoading} role="status"><IconLoader2 className={styles.spinner} size={28} aria-hidden="true" />Cargando tu perfil…</div>;
  if (context.state.status === 'error') return <section className={styles.stack}>
    <Link href="/attendance/mobile" className={styles.link}>Volver a mi asistencia</Link>
    <h1>Mi perfil</h1>
    <p className={styles.error} role="alert">{context.state.missing ? 'No tienes un empleado activo vinculado a esta cuenta. Contacta a oficina.' : 'No pudimos cargar tu perfil. Revisa la conexión y vuelve a intentar.'}</p>
    <button className={styles.secondary} onClick={context.retry}>Reintentar</button>
  </section>;
  return <div className={styles.profileView}><button className={styles.link} onClick={context.retry}><IconRefresh size={16} aria-hidden="true" />Actualizar perfil</button><EmployeeProfile selfService portalBasePath="/attendance/mobile" initialEmployee={context.state.employee} portalDetails={<div className={styles.affiliations}><span><strong>EPS</strong> {context.state.employee.eps || 'Sin registrar'}</span><span><strong>ARL</strong> {context.state.employee.arl || 'Sin registrar'}</span></div>} portalWorkspace={<MiRevPortalWorkspace employeeId={context.state.employee.id} />} /></div>;
}
