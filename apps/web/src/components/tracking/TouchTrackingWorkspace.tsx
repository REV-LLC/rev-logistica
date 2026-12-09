'use client';

import Link from 'next/link';
import { useRef, type ReactNode, type CSSProperties } from 'react';
import { IconBattery, IconChevronDown, IconChevronUp, IconFocus2, IconMap2, IconMapPin, IconRoute, IconTruck } from '@tabler/icons-react';
import { assetColor } from './tracking-colors';
import { deviceBattery, gpsAge } from './tracking-types';
import type { FleetDevice, FleetState } from './tracking-types';
import classes from './TouchTrackingWorkspace.module.css';

type Props = {
 fleet:FleetState|null; device:FleetDevice|undefined; clock:number; liveView:boolean; follow:boolean;
 fleetError:boolean; invalidSelection:boolean; expanded:boolean; map:ReactNode; history:ReactNode; advanced:ReactNode;
 onSelect:(id:number)=>void; onViewChange:(view:string)=>void; onToggleFollow:()=>void; onFit:()=>void;
 onExpand:(value:boolean)=>void; onRetry:()=>void;
};
export default function TouchTrackingWorkspace(p:Props) {
 const gesture=useRef<{y:number;swiped:boolean}|null>(null);
 const report=gpsAge(p.device?.position??null,p.clock);
 const battery=p.device ? deviceBattery(p.device) : null;
 return <section className={classes.workspace} aria-label="Mapa para celular y tablet">
  <header className={classes.toolbar}>
   <div className={classes.tabs} role="tablist" aria-label="Vista del mapa">
    <button role="tab" aria-selected={p.liveView} onClick={()=>p.onViewChange('live')}><IconMapPin size={18}/>En vivo</button>
    <button role="tab" aria-selected={!p.liveView} onClick={()=>p.onViewChange('journeys')}><IconRoute size={18}/>Recorridos</button>
   </div>
   <span className={classes.connection} role="status"><i data-online={Boolean(p.fleet&&!p.fleetError)}/>{p.fleetError?'Reconectando':p.fleet?'En línea':'Conectando'}</span>
  </header>
  <div className={classes.stage}>
   <div className={classes.map} aria-label="Área del mapa">{p.map}
    <button className={classes.fit} aria-label="Ver toda la flota" onClick={p.onFit}><IconFocus2 size={23}/></button>
    <div className={classes.mapHint}>Acerca el mapa para ver clientes y sedes</div>
   </div>
   <aside className={`${classes.panel} ${p.expanded?classes.expanded:''}`} aria-label={p.liveView?'Vehículos de la flota':'Vehículo y recorridos'}>
    <button className={classes.handle} aria-label={p.expanded?'Reducir panel':'Abrir panel de vehículos y recorridos'} aria-expanded={p.expanded}
     onPointerDown={e=>{gesture.current={y:e.clientY,swiped:false};e.currentTarget.setPointerCapture(e.pointerId);}}
     onPointerUp={e=>{const g=gesture.current;if(g&&Math.abs(e.clientY-g.y)>35){g.swiped=true;p.onExpand(e.clientY<g.y);}}}
     onPointerCancel={()=>{gesture.current=null;}}
     onClick={()=>{if(gesture.current?.swiped){gesture.current=null;return;}p.onExpand(!p.expanded);}}><span/>{p.expanded?<IconChevronDown size={16}/>:<IconChevronUp size={16}/>}</button>
    <div className={classes.panelBody}>
     <h2 className={classes.heading}><IconTruck size={21}/>Vehículos</h2>
     <div className={classes.vehicles} aria-label="Seleccionar vehículo">
      {!p.fleet?<p className={classes.empty} role="status">Cargando vehículos…</p>:p.fleet.devices.length===0?<p className={classes.empty}>No hay vehículos registrados.</p>:null}
      {p.fleet?.devices.map(d=><button key={d.id} aria-pressed={d.id===p.device?.id} onClick={()=>p.onSelect(d.id)} style={{'--vehicle-color':assetColor(d.id)} as CSSProperties}>
       <IconTruck size={21}/><span>{d.name}</span>
      </button>)}
     </div>
     {p.fleetError?<div className={classes.notice} role="alert">No se pudo actualizar la flota. <button onClick={p.onRetry}>Reintentar</button></div>:null}
     {p.invalidSelection?<p className={classes.notice} role="alert">El vehículo seleccionado ya no está disponible.</p>:null}
     {p.device?<div className={classes.summary}>
      <div className={classes.identity}><span className={classes.truckIcon} style={{color:assetColor(p.device.id)}}><IconTruck size={25}/></span><div><h3>{p.device.name}</h3><p title={report.text} data-stale={report.seconds>90}>{report.text}</p></div></div>
      <div className={classes.metrics}><span>{p.device.position?.speedKph!=null?`${p.device.position.historical||report.seconds>90?'Última velocidad: ':''}${p.device.position.speedKph} km/h`:'Velocidad —'}</span><span><IconBattery size={17}/>{battery!=null?`${Math.round(battery)}%`:'Batería —'}</span></div>
      {p.device.knownPlaces.length>0?<p className={classes.location} title={p.device.knownPlaces.map(place=>place.name).join(' · ')}><IconMapPin size={16}/><span>{p.device.knownPlaces.map(place=>place.name).join(' · ')}</span></p>:null}
     </div>:p.fleet?.devices.length?<p className={classes.empty}>Selecciona un vehículo para ver su estado o consultar sus recorridos.</p>:null}
     <div className={classes.actions}>
      <button className={p.follow?classes.activeAction:''} disabled={!p.device?.position} aria-pressed={p.follow} onClick={p.onToggleFollow}><IconFocus2 size={19}/>{p.follow?'Siguiendo':'Seguir'}</button>
      <button disabled={!p.device} onClick={()=>{if(p.liveView)p.onViewChange('journeys');p.onExpand(true);}}><IconRoute size={19}/>{p.liveView?'Ver recorrido':'Recorridos'}</button>
     </div>
     <div className={classes.details}>
      {!p.liveView?p.history:<div className={classes.liveHelp}><IconMap2 size={22}/><div><h3>Tu flota, en el mapa</h3><p>Selecciona un vehículo o toca su marcador. Los logos e iniciales identifican clientes y sedes al acercarte.</p></div></div>}
     {p.advanced}
      <footer className={classes.links}><Link href="/map-terms">Condiciones del mapa</Link><Link href="/privacy">Privacidad</Link></footer>
     </div>
    </div>
   </aside>
  </div>
 </section>;
}
