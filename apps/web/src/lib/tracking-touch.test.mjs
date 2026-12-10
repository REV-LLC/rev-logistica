import {test,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {JSDOM} from 'jsdom';
import {loadTransportModule} from '../components/transport/test-support.cjs';
const dom=new JSDOM('<!doctype html><html><body></body></html>',{url:'http://localhost'});
Object.assign(globalThis,{window:dom.window,document:dom.window.document,HTMLElement:dom.window.HTMLElement,IS_REACT_ACT_ENVIRONMENT:true});
const h=React.createElement;
const {default:Touch}=loadTransportModule('../tracking/TouchTrackingWorkspace.tsx',{'next/link':({children,...props})=>h('a',props,children)});
const device={id:3,name:'ZNN938 · GPS',position:{reportedAt:new Date().toISOString(),speedKph:12,batteryPercent:100},latestReport:{batteryPercent:null},knownPlaces:[]};
const base={fleet:{devices:[device],places:[]},device,clock:Date.now(),liveView:true,routeFocused:false,routeLabel:'Recorrido 2',fleetError:false,invalidSelection:false,expanded:false,map:h('div',{'data-map':true},'Mapa'),history:null,advanced:null,onSelect(){},onViewChange(){},onExitRoute(){},onFit(){},onExpand(){},onRetry(){}};
const mounts=[];
async function render(props={}){const box=document.createElement('div');document.body.append(box);const root=createRoot(box);mounts.push({root,box});await act(()=>root.render(h(Touch,{...base,...props})));return box;}
afterEach(async()=>{for(const {root,box} of mounts.splice(0)){await act(()=>root.unmount());box.remove();}});
test('touch vehicle controls expose one view selector and use the selected vehicle',async()=>{
 const changes=[];const box=await render({onViewChange:view=>changes.push(view)});
 assert.equal(box.querySelectorAll('[role=tablist]').length,1);
 assert.equal(box.querySelector('[role=tablist]').getAttribute('aria-label'),'Vista de ZNN938 · GPS');
 assert.deepEqual([...box.querySelectorAll('[role=tab]')].map(b=>b.textContent),['En vivo','Recorridos']);
 assert.equal([...box.querySelectorAll('button')].some(b=>/Seguir|Ver recorrido$/.test(b.textContent)),false);
 await act(()=>box.querySelectorAll('[role=tab]')[1].click());assert.deepEqual(changes,['journeys']);
 assert.match(box.textContent,/Batería —/); // Never show an old tablet battery instead of the current report.
});
test('focused journey hides the panel, names the route and provides an exit action',async()=>{
 let exited=0;const box=await render({liveView:false,routeFocused:true,onExitRoute:()=>exited++});
 assert.equal(box.querySelector('aside').hidden,true);
 assert.match(box.querySelector('[role=status]').textContent,/Recorrido 2ZNN938/);
 assert.ok(box.querySelector('[data-map]'));
 assert.equal(document.activeElement,box.querySelector('[aria-label="Salir del modo recorrido"]'));
 await act(()=>box.querySelector('[aria-label="Salir del modo recorrido"]').click());assert.equal(exited,1);
});
