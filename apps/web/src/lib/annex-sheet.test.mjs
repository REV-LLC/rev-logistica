import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sheetRows, applySheetChanges, groupMachineRows, sheetDocuments, sheetWorksiteBalances, manualSheetRows } from './annex-sheet.ts';
const input = {
 period:{from:'2026-09-16',to:'2026-09-30',through:'2026-09-20'},
 rentals:[{id:'lot',label:'Plataforma',quantity:'3',deliveredOn:'2026-09-16',source:{reference:'REM-1'},pricing:{basePrice:'100'},returns:[],waivedDays:[]}],
 machineDays:[{assetId:'machine',label:'CASE',date:'2026-09-16',status:'PENDING',reports:[],pricing:{basePrice:'80000'}}],
};
const line = (date, quantity, net='0.10')=>({key:`lot:${date}`,kind:'DAY',date,label:'Plataforma',quantity,net,discountPercent:'0',effectivePrice:'100',waived:false,reason:null});
const result = {lines:[line('2026-09-16','3'),line('2026-09-17','3'),line('2026-09-18','2'),line('2026-09-20','2')]};
test('v2 conserva accesorios con tarifa cero como filas visibles del anexo',()=>{
 const zeroInput={...input,machineDays:[],rentals:[{...input.rentals[0],accessoryId:'part',pricing:{basePrice:'0'},
  commercial:{schemaVersion:2,status:'RESOLVED',contextualZero:true,parentDocumentItemId:'parent',parts:[]}}]};
 const rows=sheetRows(zeroInput,{lines:[{...line('2026-09-16','3','0.00'),basePrice:'0',effectivePrice:'0'}]});
 assert.equal(rows.length,1);assert.equal(rows[0].accessoryId,'part');
 assert.equal(rows[0].net,'0.00');assert.equal(rows[0].status,'Tarifa $0 en este conjunto');
});
test('consecutive days group, partial returns and excluded gaps split; exact cents',()=>{
 const rows=sheetRows(input,result);assert.equal(rows.length,4);
 assert.deepEqual(rows.slice(0,3).map(r=>[r.from,r.to,r.days,r.quantity,r.net]),[
 ['2026-09-16','2026-09-17','2','3','0.20'],['2026-09-18','2026-09-18','1','2','0.10'],['2026-09-20','2026-09-20','1','2','0.10']]);
 assert.equal(rows[3].status,'Falta reporte');assert.equal(rows[3].net,'');
});
test('source mapping works in filtered order, does not edit other sources',()=>{
 const row=sheetRows(input,result)[3];
 const next=applySheetChanges(input,[{row,key:'discountPercent',value:'10,5'}],'Acuerdo');
 assert.equal(next.machineDays[0].pricing.discountPercent,'10.5');assert.equal(next.rentals[0].pricing.discountPercent,undefined);
 assert.equal(input.machineDays[0].pricing.discountPercent,undefined);
});
test('price replaces percent, keeps base and preserves report and inventory sources',()=>{
 const row=sheetRows(input,result)[0];
 const discounted=applySheetChanges(input,[{row,key:'discountPercent',value:'10'}],'Acuerdo');
 const next=applySheetChanges(discounted,[{row,key:'effectivePrice',value:'80'}],'');
 assert.deepEqual(next.rentals[0].pricing,{basePrice:'100',adjustmentSource:'MANUAL',effectivePrice:'80',adjustmentReason:'Acuerdo'});
 assert.deepEqual(next.rentals[0].source,input.rentals[0].source);
});
test('a higher final price raises only this annex base and keeps its override for later discounts',()=>{
 const source=structuredClone(input), before=JSON.stringify(source);
 const row=sheetRows(source,result)[0];
 const raised=applySheetChanges(source,[{row,key:'effectivePrice',value:'150,25'}]);
 assert.deepEqual(raised.rentals[0].pricing,{basePrice:'150.25',basePriceOverride:'150.25',effectivePrice:'150.25',adjustmentSource:'MANUAL'});
 assert.equal(JSON.stringify(source),before);
 assert.deepEqual(raised.machineDays,source.machineDays);
 const discounted=applySheetChanges(raised,[{row,key:'discountPercent',value:'10'}]);
 assert.deepEqual(discounted.rentals[0].pricing,{basePrice:'150.25',basePriceOverride:'150.25',discountPercent:'10',adjustmentSource:'MANUAL'});
 const lower=applySheetChanges(raised,[{row,key:'effectivePrice',value:'120'}]);
 assert.equal(lower.rentals[0].pricing.basePrice,'150.25');
 assert.equal(lower.rentals[0].pricing.basePriceOverride,'150.25');
 const higher=applySheetChanges(lower,[{row,key:'effectivePrice',value:'200'}]);
 assert.equal(higher.rentals[0].pricing.basePrice,'200');
 assert.equal(higher.rentals[0].pricing.basePriceOverride,'200');
 source.rentals[0].pricing.basePrice='0';
 const fromZero=applySheetChanges(source,[{row,key:'effectivePrice',value:'0.01'}]);
 assert.equal(fromZero.rentals[0].pricing.basePrice,'0.01');
});
test('protected cells, invalid numbers and conflicting segments reject whole batch',()=>{
 const rows=sheetRows(input,result), before=JSON.stringify(input);
 for (const [key,value] of [['basePrice','99'],['discountPercent','101'],['effectivePrice','-1'],['effectivePrice','=1+2'],['discountPercent','-1']]) {
   assert.throws(()=>applySheetChanges(input,[{row:rows[0],key:'discountPercent',value:'10'},{row:rows[1],key,value}],'Acuerdo'));
 }
 assert.equal(JSON.stringify(input),before);
 assert.throws(()=>applySheetChanges(input,[{row:rows[0],key:'discountPercent',value:'10'},{row:rows[1],key:'discountPercent',value:'20'}],'Acuerdo'));

});

test('editing and pasting discounts needs no reason; effective price works too',()=>{
 const rows=sheetRows(input,result);
 const next=applySheetChanges(input,[{row:rows[0],key:'discountPercent',value:'10'},{row:rows[3],key:'discountPercent',value:'20'}]);
 assert.deepEqual(next.rentals[0].pricing,{basePrice:'100',adjustmentSource:'MANUAL',discountPercent:'10'});
 assert.deepEqual(next.machineDays[0].pricing,{basePrice:'80000',adjustmentSource:'MANUAL',discountPercent:'20'});
 const priced=applySheetChanges(next,[{row:rows[0],key:'effectivePrice',value:'80'}]);
 assert.deepEqual(priced.rentals[0].pricing,{basePrice:'100',adjustmentSource:'MANUAL',effectivePrice:'80'});
});

test('clearing a discount restores zero and removes a previous effective price',()=>{
 const row=sheetRows(input,result)[0];
 const discounted=applySheetChanges(input,[{row,key:'discountPercent',value:'15'}]);
 for(const value of ['', '   ']) {
  const cleared=applySheetChanges(discounted,[{row,key:'discountPercent',value}]);
  assert.deepEqual(cleared.rentals[0].pricing,{basePrice:'100',adjustmentSource:'MANUAL',discountPercent:'0'});
 }
 const priced=applySheetChanges(input,[{row,key:'effectivePrice',value:'85'}]);
 assert.deepEqual(applySheetChanges(priced,[{row,key:'discountPercent',value:''}]).rentals[0].pricing,{basePrice:'100',adjustmentSource:'MANUAL',discountPercent:'0'});
 assert.deepEqual(applySheetChanges(input,[{row,key:'effectivePrice',value:''}]).rentals[0].pricing,{basePrice:'100',adjustmentSource:'MANUAL',effectivePrice:'0'});
});

test('the last edited lot of a reference sets its future rate across paste and discount edits',()=>{
 const source=structuredClone(input);
 source.rentals[0].skuId='sku';
 source.rentals.push({...structuredClone(source.rentals[0]),id:'second'});
 const rows=sheetRows(source,null).filter(row=>row.kind==='rentals');
 const edit=(data,row,key,value)=>applySheetChanges(data,[{row,key,value}],'',true);
 const next=applySheetChanges(source,[
   {row:rows[1],key:'effectivePrice',value:'80'},
   {row:rows[0],key:'effectivePrice',value:'75'},
 ],'',true);
 assert.equal(next.worksiteRates.length,1);
 assert.equal(next.worksiteRates[0].tablePrice.effectivePrice,'75');
 const discounted=edit(next,rows[1],'discountPercent','12.5');
 assert.equal(discounted.worksiteRates[0].tablePrice.discountPercent,'12.5');
 assert.equal(edit(discounted,rows[0],'effectivePrice','').worksiteRates[0].tablePrice.effectivePrice,'0');
 discounted.worksiteRates=[{skuId:'sku',quantityBasis:'UNIT',unitPrice:null,thisCutOnly:true}];
 assert.deepEqual(edit(discounted,rows[0],'effectivePrice','65').worksiteRates,discounted.worksiteRates);
 assert.equal(source.worksiteRates,undefined);
 const inherited=structuredClone(source);
 inherited.rentals[0].pricing={basePrice:'150',effectivePrice:'150',adjustmentSource:'WORKSITE'};
 const followup=edit(inherited,rows[0],'discountPercent','10');
 assert.equal(followup.rentals[0].pricing.basePriceOverride,'150');
 assert.equal(followup.worksiteRates[0].tablePrice.basePrice,'150');
});

test('all editable numeric columns normalize blanks in multirow paste',()=>{
 const rows=sheetRows(input,result);
 for (const key of ['discountPercent','effectivePrice']) {
  const updated=applySheetChanges(input,[{row:rows[0],key,value:''},{row:rows[1],key,value:'0'},{row:rows[3],key,value:'  '}]);
  assert.equal(updated.rentals[0].pricing[key],'0');
  assert.equal(updated.machineDays[0].pricing[key],'0');
 }
});

test('machine groups use asset identity, chronological days and protected titles',()=>{
 const source=structuredClone(input);
 source.machineDays.push({...source.machineDays[0],date:'2026-09-18'});
 source.machineDays.push({...source.machineDays[0],assetId:'another'});
 const rows=sheetRows(source,null).reverse();
 const grouped=groupMachineRows(source,rows);
 const headers=grouped.filter(row=>row.group);
 assert.equal(headers.length,2);
 assert.equal(headers[0].label,headers[1].label);
 const first=grouped.findIndex(row=>row.id==='machine-group:machine');
 assert.deepEqual(grouped.slice(first+1,first+3).map(r=>r.from),['2026-09-16','2026-09-18']);
 assert.throws(()=>applySheetChanges(source,[{row:headers[0],key:'discountPercent',value:'5'}]),/título/);
});

test('day adjustments preserve dates, pricing and movements and can return to automatic days',()=>{
 const row=sheetRows(input,result)[0];
 const next=applySheetChanges(input,[{row,key:'days',value:'3'}]);
 assert.deepEqual(next.rentals[0].dayAdjustments,[{from:'2026-09-16',to:'2026-09-17',quantity:'3',days:3}]);
 assert.deepEqual(next.rentals[0].returns,input.rentals[0].returns);
 assert.deepEqual(next.rentals[0].pricing,input.rentals[0].pricing);
 assert.equal(next.rentals[0].deliveredOn,input.rentals[0].deliveredOn);
 assert.deepEqual(applySheetChanges(next,[{row,key:'days',value:'2'}]).rentals[0].dayAdjustments,[]);
 assert.equal(applySheetChanges(next,[{row,key:'days',value:''}]).rentals[0].dayAdjustments[0].days,0);
 for(const value of ['-1','1.5','1000','=2']) assert.throws(()=>applySheetChanges(input,[{row,key:'days',value}]));
 assert.throws(()=>applySheetChanges(input,[{row:sheetRows(input,result)[3],key:'days',value:'2'}]));
});
test('adjusted days stay in one span despite zero or extra billable units; new days remain automatic',()=>{
 const row=sheetRows(input,result)[0];
 for(const days of [0,1,3]) {
  const next=applySheetChanges(input,[{row,key:'days',value:String(days)}]);
  const lines=[{...line('2026-09-16','3',days?'100.00':'0.00'),billableUnits:String(Math.min(1,days))},
    {...line('2026-09-17','3',days>1?'200.00':'0.00'),billableUnits:String(Math.max(0,days-1))},
    {...line('2026-09-18','3','100.00'),billableUnits:'1'}];
  const rows=sheetRows(next,{lines});
  assert.equal(rows[0].from,'2026-09-16');assert.equal(rows[0].to,'2026-09-17');assert.equal(rows[0].days,String(days));
  assert.equal(rows[1].from,'2026-09-18');assert.equal(rows[1].days,'1');
 }
});

test('daily minimum supplement stays separate and cannot be edited as physical days',()=>{
 const daily=structuredClone(input);daily.policy={minimumDaysBySku:{sku:10}};daily.rentals[0].skuId='sku';
 const calculated={lines:[line('2026-09-16','3','300.00'),{...line('2026-09-16','1','900.00'),key:'lot:minimum:2026-09-16',billableUnits:'9',reason:'Completa el mínimo de días del alquiler'}]};
 const rows=sheetRows(daily,calculated);
 assert.equal(rows[1].supplement,true);assert.notEqual(rows[0].id,rows[1].id);
 assert.throws(()=>applySheetChanges(daily,[{row:rows[1],key:'days',value:'8'}]));
 assert.equal(groupMachineRows(daily,rows)[0].group,true);
 assert.equal(groupMachineRows(daily,rows)[0].skuId,'sku');
});
test('meter rows use their own base price and discount; cannot edit days',()=>{
 const cutting=structuredClone(input);cutting.rentals[0].cutting={minimumMeters:'40',pricing:{basePrice:'2000'},reports:[]};
 const rows=sheetRows(cutting,{lines:[{...line('2026-09-16','1','80000.00'),kind:'METER',billableUnits:'40',reportedHours:'12',effectivePrice:'2000'}]});
 assert.equal(rows[0].mode,'M');assert.equal(rows[0].units,'40');assert.equal(rows[0].days,'—');assert.equal(rows[0].basePrice,'2000');
 const next=applySheetChanges(cutting,[{row:rows[0],key:'effectivePrice',value:'1800'}]);
 assert.equal(next.rentals[0].cutting.pricing.effectivePrice,'1800');assert.equal(next.rentals[0].pricing.basePrice,'100');
 assert.throws(()=>applySheetChanges(cutting,[{row:rows[0],key:'days',value:'1'}]));
});
test('configured modes are offered by ID and physical compositions distinguish the two intervals', async()=>{
 const {sheetModeOptions}=await import('./annex-sheet.ts');
 const profile={id:'p',version:1,groups:[{id:'g',name:'Implemento',selectors:[]}],modes:[{id:'day',name:'Alquiler diario',unit:'DAY',pricing:{source:'FIXED',amount:'100'}},{id:'meter',name:'Servicio medido',unit:'METER',pricing:{source:'FIXED',amount:'10'}}]};
 const data={...input,machineDays:[],rentals:[{...input.rentals[0],commercial:{status:'RESOLVED',frozenProfile:profile,mode:profile.modes[0],parts:[]}},
 {...input.rentals[0],id:'other',commercial:{status:'REVIEW',frozenProfile:profile,mode:profile.modes[1],parts:[{label:'Implemento libre',quantity:1}]}}]};
 const rows=sheetRows(data,null);assert.equal(rows[0].label,'Plataforma · sin accesorios');assert.equal(rows[1].label,'Plataforma · con 1 × Implemento libre');
 assert.equal(rows[1].mode,'M');assert.deepEqual(sheetModeOptions(data,rows[1]).map(o=>[o.value,o.label]),[['day','D'],['meter','M']]);
});

test('daily-only presentation keeps rental rows and minimum supplements without group headers',()=>{
 const daily=structuredClone(input);daily.machineDays=[];daily.policy={minimumDaysBySku:{sku:10}};daily.rentals[0].skuId='sku';
 const calculated={lines:[line('2026-09-16','3','300.00'),{...line('2026-09-16','1','900.00'),key:'lot:minimum:2026-09-16',billableUnits:'9',reason:'Completa el mínimo'}]};
 const rows=sheetRows(daily,calculated), flat=groupMachineRows(daily,rows,false);
 assert.deepEqual(flat,rows);assert.equal(flat.some(row=>row.group),false);
 assert.equal(flat[1].supplement,true);assert.equal(flat[0].label,'Plataforma');
 assert.equal(flat.reduce((total,row)=>total+Number(row.net),0),1200);
});

test('daily bulk rows consolidate matching charges, retain sources and edit all original lots',()=>{
 const source=structuredClone(input);source.machineDays=[];
 source.rentals=[{...source.rentals[0],id:'b',deliveredOn:'2026-09-05',skuId:'baranda',label:'Baranda',quantity:'1'},
 {...source.rentals[0],id:'a',deliveredOn:'2026-09-07',skuId:'baranda',label:'Baranda',quantity:'2',source:{reference:'REM-2'}}];
 const result={lines:source.rentals.map(r=>({...line('2026-09-16',r.quantity,String(Number(r.quantity)*100)+'.00'),key:`${r.id}:2026-09-16`,label:r.label}))};
 const before=JSON.stringify(source);
 const rows=groupMachineRows(source,sheetRows(source,result),false);
 assert.equal(rows.length,1);assert.equal(rows[0].quantity,'3');assert.equal(rows[0].days,'1');assert.equal(rows[0].net,'300.00');
 assert.equal(rows[0].members.length,2);assert.match(rows[0].reference,/REM-1/);assert.match(rows[0].reference,/REM-2/);
 const edited=applySheetChanges(source,[{row:rows[0],key:'discountPercent',value:'15'},{row:rows[0],key:'days',value:'2'}]);
 assert.deepEqual(edited.rentals.map(r=>r.pricing.discountPercent),['15','15']);
 assert.deepEqual(edited.rentals.map(r=>r.dayAdjustments[0].quantity),['1','2']);
 const raised=applySheetChanges(source,[{row:rows[0],key:'effectivePrice',value:'125.50'}]);
 assert.deepEqual(raised.rentals.map(r=>r.pricing.basePriceOverride),['125.50','125.50']);
 assert.deepEqual(raised.rentals.map(r=>r.pricing.effectivePrice),['125.50','125.50']);
 assert.equal(JSON.stringify(source),before);
 const different=sheetRows(source,result);different[1].effectivePrice='90';
 assert.equal(groupMachineRows(source,different,false).length,2);
 different[1].effectivePrice='100';different[1].to='2026-09-17';
 assert.equal(groupMachineRows(source,different,false).length,2);
});

 test('prior-cut deliveries become one opening balance; current deliveries keep their documents', () => {
   const source = {...input, machineDays:[],period:{from:'2026-10-16',to:'2026-10-31',through:'2026-10-27'},rentals:[]};
   source.rentals = [['05','5'],['07','2'],['10','1'],['16','4'],['16','3']].map(([day,quantity],index) => ({
     ...input.rentals[0],id:`lot-${index}`,skuId:'gato',label:'Gato',quantity,deliveredOn:`2026-10-${day}`,
     source:{reference:`movement-${index}`,documentId:`doc-${index}`,documentNumber:`RM-${index}`}
   }));
   const calculated = {lines:source.rentals.flatMap(r => Array.from({length:12},(_,i)=>({
     ...line(`2026-10-${16+i}`,r.quantity,`${Number(r.quantity)*100}.00`),key:`${r.id}:2026-10-${16+i}`
   })))};
   const before = JSON.stringify(source);
   const rows = groupMachineRows(source,sheetRows(source,calculated),false);
   assert.equal(rows.length,3);
   const opening = rows.find(r=>r.movementSources === null);
   assert.equal(opening.quantity,'8');assert.equal(opening.days,'12');assert.equal(opening.from,'2026-10-16');
   assert.equal(opening.net,'9600.00');assert.deepEqual(sheetDocuments(source,opening),[]);
   assert.equal(rows.filter(r=>r.movementSources !== null).length,2);
   assert.equal(JSON.stringify(source),before);
   const firstCut={...source,period:{from:'2026-10-01',to:'2026-10-15',through:'2026-10-15'},rentals:source.rentals.slice(0,3)};
   const firstLines={lines:firstCut.rentals.flatMap(r=>Array.from({length:16-Number(r.deliveredOn.slice(-2))},(_,i)=>{
     const date=`2026-10-${String(Number(r.deliveredOn.slice(-2))+i).padStart(2,'0')}`;
     return {...line(date,r.quantity,`${Number(r.quantity)*100}.00`),key:`${r.id}:${date}`};
   }))};
   const firstRows=groupMachineRows(firstCut,sheetRows(firstCut,firstLines),false);
   assert.equal(firstRows.length,3);assert.deepEqual(firstRows.map(r=>r.days),['2','3','6']);
   assert.deepEqual(firstRows.map(r=>r.quantity),['5','7','8']);
   assert.deepEqual(firstRows.map(r=>sheetDocuments(firstCut,r)[0].label),['RM-0','RM-1','RM-2']);
 });

function movementCase() {
 const doc = label => ({reference:label, documentId:`id-${label}`, documentNumber:label});
 const lot = {id:'old',skuId:'sku',label:'Nave',deliveredOn:'2026-08-25',quantity:'4',source:doc('RM-old'),
   returns:[{date:'2026-10-28',billingCutoffDate:'2026-10-27',quantity:'4',source:doc('DV-8')}],pricing:{basePrice:'1500'},waivedDays:[]};
 const source = {period:{from:'2026-10-01',to:'2026-10-31',through:'2026-10-31'},policy:{includeReturnDay:true},
   machineDays:[],rentals:[lot,{...structuredClone(lot),id:'new',deliveredOn:'2026-10-22',billingStartsOn:'2026-10-23',source:doc('RM-8'),quantity:'8'}]};
 const lines = [];
 for (let d=1; d<=31; d++) {
   const date = `2026-10-${String(d).padStart(2,'0')}`;
   for (const [id,qty] of [['old',d<=27?4:0],['new',d<23?0:d<=27?8:4]]) {
     if (qty) lines.push({...line(date,String(qty),(qty*1500).toFixed(2)),key:`${id}:${date}`,effectivePrice:'1500'});
   }
 }
 return {source,lines};
}
test('balance intervals follow the effective delivery and return across FIFO lots, with exact money and editable member quantities',()=>{
 const {source,lines} = movementCase();
 const rows=groupMachineRows(source,sheetRows(source,{lines}),false);
 assert.deepEqual(rows.map(r=>[r.from.slice(-2),r.to.slice(-2),r.quantity,r.days,r.net,
   r.movementSources === null ? 'Saldo inicial' : sheetDocuments(source,r)]),[
   ['01','22','4','22','132000.00','Saldo inicial'],
   ['23','27','12','5','90000.00',[{id:'id-RM-8',label:'RM-8'}]],
   ['28','31','4','4','24000.00',[{id:'id-DV-8',label:'DV-8'}]],
 ]);
 const edited=applySheetChanges(source,[{row:rows[1],key:'days',value:'4'}]);
 assert.deepEqual(edited.rentals.map(lot=>lot.dayAdjustments),['4','8'].map(quantity=>[
   {from:'2026-10-23',to:'2026-10-27',days:4,quantity}
 ]));
});
test('worksite units follow opening stock, delivery and partial return without counting lots twice',()=>{
 const {source,lines}=movementCase();
 const result={lines};
 const rows=groupMachineRows(source,sheetRows(source,result),false);
 const balance=sheetWorksiteBalances(source,result);
 assert.deepEqual(rows.map(balance),['4','12','4']);
 const before=JSON.stringify({source,result});
 rows.forEach(balance);
 assert.equal(JSON.stringify({source,result}),before);
});
test('worksite units sum different tariffs by reference, preserve decimals and never use billable square metres',()=>{
 const source={...structuredClone(input),machineDays:[]};
 source.rentals=[
   {...source.rentals[0],id:'panel-a',skuId:'panel',quantity:'0.1',billingAreaM2:'0.72'},
   {...source.rentals[0],id:'panel-b',skuId:'panel',quantity:'0.2',billingAreaM2:'0.72',pricing:{basePrice:'150'}},
   {...source.rentals[0],id:'unrelated',skuId:'other',quantity:'20'},
 ];
 const result={lines:source.rentals.map(r=>({...line('2026-09-16',r.quantity,'0.00'),
   key:`${r.id}:2026-09-16`,billableAreaM2:'99.99',waived:true}))};
 const rows=groupMachineRows(source,sheetRows(source,result),false);
 const balance=sheetWorksiteBalances(source,result);
 assert.deepEqual(rows.filter(r=>r.skuId==='panel').map(r=>[r.quantity,balance(r)]),[['0.1','0.3'],['0.2','0.3']]);
 assert.equal(balance(rows.find(r=>r.skuId==='other')),'20');
});
test('worksite balance keeps serialized assets separate and excludes minimum and manual charges',()=>{
 const source={...structuredClone(input),machineDays:[],additionalCharges:[{id:'repair',type:'REPAIR',description:'Reparación',quantity:'9',unitPrice:'100'}]};
 source.rentals=['one','two'].map(id=>({...source.rentals[0],id,skuId:'same-sku',assetId:id,quantity:'1'}));
 const lines=source.rentals.map(r=>({...line('2026-09-16','1','100.00'),key:`${r.id}:2026-09-16`}));
 lines.push({...lines[0],key:'one:minimum:2026-09-16',quantity:'1',billableUnits:'9'});
 const result={lines};
 const balance=sheetWorksiteBalances(source,result);
 const rows=groupMachineRows(source,sheetRows(source,result),false);
 assert.deepEqual(rows.map(balance),['1','—','1']);
 assert.equal(balance(manualSheetRows(source)[0]),'—');
 assert.equal(sheetWorksiteBalances(source,{lines:[]})(rows[0]),'—');
});
test('an exclusive return applies on its date and survives excluded days; a later return never labels earlier rows',()=>{
 const {source,lines}=movementCase();
 source.policy.includeReturnDay=false;
 for(const r of source.rentals) delete r.returns[0].billingCutoffDate;
 const rows=groupMachineRows(source,sheetRows(source,{lines:lines.filter(l=>l.date!=='2026-10-28')}),false);
 assert.deepEqual(rows.map(r=>[r.from.slice(-2),sheetDocuments(source,r).map(d=>d.label)]),
   [['01',[]],['23',['RM-8']],['29',['DV-8']]]);
});
test('distinct documents effective on the same date are linked once each, only on the resulting balance',()=>{
 const {source,lines}=movementCase();
 const extra={reference:'second return',documentId:'second-DV',documentNumber:'DV-2'};
 source.rentals[1].returns[0]={...source.rentals[1].returns[0],source:extra};
 const rows=groupMachineRows(source,sheetRows(source,{lines}),false);
 assert.deepEqual(rows.map(r=>sheetDocuments(source,r).map(d=>d.label)),[[],['RM-8'],['DV-8','DV-2']]);
});
test('a later movement preserves an existing adjustment spanning that date and its original editable range',()=>{
 const {source,lines}=movementCase();
 source.rentals[0].dayAdjustments=[{from:'2026-10-01',to:'2026-10-27',days:26,quantity:'4'}];
 const last=lines.find(l=>l.key==='old:2026-10-27');
 Object.assign(last,{billableUnits:'0',net:'0.00'});
 const [row]=groupMachineRows(source,sheetRows(source,{lines}),false);
 assert.deepEqual([row.from,row.to,row.days,row.net],['2026-10-01','2026-10-27','26','156000.00']);
 const edited=applySheetChanges(source,[{row,key:'days',value:'25'}]);
 assert.equal(edited.rentals[0].dayAdjustments[0].days,25);
});
test('a first-day return with an earlier billing cutoff is already reflected in opening stock',()=>{
 const {source,lines}=movementCase();
 source.rentals[0].returns.push({date:'2026-10-01',billingCutoffDate:'2026-09-30',quantity:'1',source:{reference:'older',documentId:'prior'}});
 const [row]=sheetRows(source,{lines});
 assert.equal(row.movementSources,null);
});
test('a minimum supplement links the triggering return even when the ordinary balance goes to zero',()=>{
 const {source,lines}=movementCase();
 const minimum={...lines.find(l=>l.key==='old:2026-10-27'),key:'old:minimum:2026-10-27',reason:'Completa el mínimo',billableUnits:'2'};
 const rows=groupMachineRows(source,sheetRows(source,{lines:[...lines,minimum]}),false);
 assert.deepEqual(sheetDocuments(source,rows.find(r=>r.supplement)),[{id:'id-DV-8',label:'DV-8'}]);
});
test('manual rows never allow a paste to mutate an inventory rental', async()=>{
 const {manualSheetRows}=await import('./annex-sheet.ts');
 const source={rentals:[],machineDays:[],additionalCharges:[{id:'r',type:'REPAIR',description:'Soldadura',quantity:'2',unitPrice:'12.34'}]};
 const [row]=manualSheetRows(source);
 assert.equal(row.reference,'Reparación');assert.equal(row.net,'24.68');
 assert.throws(()=>applySheetChanges(source,[{row,key:'effectivePrice',value:'9'}]),/Usa Editar/);
 assert.equal(source.additionalCharges[0].unitPrice,'12.34');
});

test('area quantity is displayed while day adjustments retain physical pieces',()=>{
 const areaInput={...input,machineDays:[],rentals:[{...input.rentals[0],billingAreaM2:'0.72'}]};
 const rows=sheetRows(areaInput,{lines:[{...line('2026-09-16','3'),billableAreaM2:'2.16',billableUnits:'1'}]});
 assert.equal(rows[0].mode,'M²/D');assert.equal(rows[0].quantity,'3');assert.equal(rows[0].areaM2,'2.16');
 const next=applySheetChanges(areaInput,[{row:rows[0],key:'days',value:'2'}],'');
 assert.equal(next.rentals[0].dayAdjustments[0].quantity,'3');
});

test('tag replacement and repair charges follow every rental row with their own document label',async()=>{
 const {manualSheetRows}=await import('./annex-sheet.ts');
 const source={...input,machineDays:[],additionalCharges:[
  {id:'replacement',type:'REPLACEMENT',assetId:'asset',skuId:'sku',description:'FM-002 · Formaleta',quantity:'1',unitPrice:'150000'},
  {id:'repair',type:'REPAIR',skuId:'sku',description:'Formaleta',quantity:'2',unitPrice:'25000'},
 ]};
 const rentalRows=groupMachineRows(source,sheetRows(source,result),false);
 const all=[...rentalRows,...manualSheetRows(source)];
 assert.ok(rentalRows.length>0);
 assert.equal(all.at(-2).reference,'Reposición');assert.equal(all.at(-2).label,'FM-002 · Formaleta');
 assert.equal(all.at(-2).net,'150000.00');assert.equal(all.at(-1).reference,'Reparación');
 assert.equal(all.at(-1).net,'50000.00');assert.ok(all.slice(0,-2).every(row=>!row.manualType));
});
