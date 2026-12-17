'use client';

import { IconChevronLeft, IconChevronRight, IconRoute, IconTruck } from '@tabler/icons-react';
import { assetColor } from './tracking-colors';
import { localTime, type FleetDevice, type Journey } from './tracking-types';
import classes from './TrackingMapControls.module.css';

export function TrackingVehicleSelector({ devices, selectedId, onSelect }: {
  devices?: FleetDevice[];
  selectedId: number | null;
  onSelect: (id: number) => void;
}) {
  return (
    <div className={classes.vehicles} role="group" aria-label="Seleccionar camión">
      {!devices?.length && <span role="status">{devices ? 'No hay camiones registrados.' : 'Cargando camiones…'}</span>}
      {devices?.map(device => (
        <button className={classes.button} key={device.id} type="button" aria-pressed={device.id === selectedId}
          onClick={() => onSelect(device.id)}>
          <IconTruck size={19} color={assetColor(device.id)} aria-hidden="true" />
          {device.name}
        </button>
      ))}
    </div>
  );
}

export function TrackingJourneyControls({ open, available, journeys, selectedIndex, status, onToggle, onSelect }: {
  open: boolean;
  available: boolean;
  journeys?: Journey[];
  selectedIndex: number;
  status: string;
  onToggle: () => void;
  onSelect: (id: string) => void;
}) {
  const count = journeys?.length ?? 0;
  const current = journeys?.[selectedIndex];
  const previous = journeys?.[selectedIndex < 0 ? count - 1 : selectedIndex - 1];
  const next = journeys?.[selectedIndex + 1];

  return (
    <div className={classes.journeys} role="group" aria-label="Recorridos en el mapa">
      <button className={classes.button} type="button" aria-expanded={open} aria-controls={open ? 'map-journey-position' : undefined}
        disabled={!available && !open} onClick={onToggle}>
        <IconRoute size={19} aria-hidden="true" />
        {open ? 'Ocultar recorridos' : 'Ver recorridos'}
      </button>
      {open && (
        <div className={classes.navigation} id="map-journey-position">
          <button className={classes.arrow} type="button" aria-label="Recorrido anterior" disabled={!previous}
            onClick={() => previous && onSelect(previous.id)}>
            <IconChevronLeft size={20} aria-hidden="true" />
          </button>
          <div className={classes.position} role="status" aria-live="polite">
            <strong>{current ? `Recorrido ${selectedIndex + 1} de ${count}` : count ? `Todos los recorridos (${count})` : status}</strong>
            {current && <span>Inicio {localTime(current.startedAt)}{current.status === 'active' ? ' · En curso' : ''}</span>}
          </div>
          <button className={classes.arrow} type="button" aria-label="Recorrido siguiente" disabled={!next}
            onClick={() => next && onSelect(next.id)}>
            <IconChevronRight size={20} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
