import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { inflateSync } from 'node:zlib';
const require = createRequire(import.meta.url);
const ts = require('typescript');
const previousLoader = require.extensions['.ts'];
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, filename);
const { createAnnexPdf } = require('./annex-pdf.ts');
if (previousLoader) require.extensions['.ts'] = previousLoader;
else delete require.extensions['.ts'];
const logoUrl = `data:image/png;base64,${fs.readFileSync(new URL('../../public/branding/rev-logo.png', import.meta.url)).toString('base64')}`;
function fixture(count = 1, vatPercent = 19) {
  const rentals = Array.from({length: count}, (_, i) => ({
    id:`lot-${i}`, skuId:`sku-${i}`, label:`Equipo ${i}`, quantity:'1', deliveredOn:'2026-10-05',
    source:{origin:'INVENTORY', reference:`ledger-${i}`, documentId:`document-${i}`,documentNumber:`RM-${i}`},
    pricing:{basePrice:'100'}, returns:[], waivedDays:[],
  }));
  const lines = rentals.map(r => ({key:`${r.id}:2026-10-16`,kind:'DAY',date:'2026-10-16',label:r.label,quantity:'1',net:'100.00',discountPercent:'0',effectivePrice:'100',waived:false,reason:null}));
  return {input:{period:{from:'2026-10-16',to:'2026-10-31',through:'2026-10-16'},policy:{vatPercent},rentals,machineDays:[]},
    result:{lines,totals:{rentalGross:`${100*count}.00`,rentalDiscount:'0.00',rentalNet:`${100*count}.00`},issues:[]},
    customer:'Cliente de prueba',worksite:'Obra de prueba',revision:1,issues:[],branding:{companyName:'Empresa de prueba',logoUrl}};
}
async function inspect(blob) {
  const raw=Buffer.from(await blob.arrayBuffer()).toString('latin1');
  const contents=[...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map(match=>{
    try{return inflateSync(Buffer.from(match[1],'latin1')).toString('latin1')}catch{return match[1]}
  });
  return {raw,contents,text:contents.join('\n'),pages:(raw.match(/\/Type \/Page\b/g)||[]).length};
}
test('download contains company logo, FINGE, opening balance and exact VAT breakdown', async()=>{
  const pdf=await inspect(await createAnnexPdf(fixture()));
  assert.equal(pdf.pages,1);assert.match(pdf.raw,/\/Subtype \/Image/);
  assert.ok(pdf.text.includes('16/10/2026 al 16/10/2026'));
  assert.ok(!pdf.text.includes('Registros hasta'));
  assert.ok(!pdf.text.includes('31/10/2026'));
  for(const text of ['Empresa de prueba','FINGE','Saldo inicial','Saldo en','obra','$ 100,00','$ 19,00','$ 119,00']) assert.ok(pdf.text.includes(text),text);
  assert.doesNotMatch(pdf.raw,/\/N \/Print/);
});
test('print uses the same document with zero VAT and requests print action',async()=>{
  const pdf=await inspect(await createAnnexPdf(fixture(1,0),{print:true}));
  assert.match(pdf.raw,/\/N \/Print/);assert.ok(pdf.text.includes('$ 0,00'));assert.ok(pdf.text.includes('$ 100,00'));
});
test('long annexes repeat company identity, FINGE and column headings on table pages',async()=>{
  const pdf=await inspect(await createAnnexPdf(fixture(80)));
  assert.ok(pdf.pages>1);
  const pages=pdf.contents.filter(content=>content.includes('FINGE'));
  assert.equal(pages.length,pdf.pages);
  for(const page of pages) { assert.ok(page.includes('Empresa de prueba'));assert.ok(page.includes('Cliente de prueba')); }
  for(const page of pages.filter(page=>page.includes('Equipo 1')||page.includes('Equipo 7'))) {
    assert.ok(page.includes('Documento'));
    assert.ok(page.includes('Saldo en'));
  }
  assert.ok(pdf.text.includes('Equipo 79'));assert.ok(pdf.text.includes('$ 9.520,00'));
});
test('current-period deliveries show document number instead of opening balance',async()=>{
  const data=fixture();data.input.rentals[0].deliveredOn='2026-10-16';
  const pdf=await inspect(await createAnnexPdf(data));assert.ok(pdf.text.includes('RM-0'));assert.ok(!pdf.text.includes('Saldo inicial'));
});
test('print and download show each movement only in the interval it starts',async()=>{
  const data=fixture();
  const lot=data.input.rentals[0];
  lot.quantity='2';
  lot.returns=[{date:'2026-10-18',billingCutoffDate:'2026-10-16',quantity:'1',
    source:{reference:'return',documentId:'return',documentNumber:'DV-current'}}];
  data.input.period.through='2026-10-17';
  const first={...data.result.lines[0],quantity:'2',net:'200.00'};
  data.result.lines=[first,{...first,key:`${lot.id}:2026-10-17`,date:'2026-10-17',quantity:'1',net:'100.00'}];
  data.result.totals={rentalGross:'300.00',rentalDiscount:'0.00',rentalNet:'300.00'};
  for(const options of [{},{print:true}]) {
    const pdf=await inspect(await createAnnexPdf(data,options));
    assert.equal((pdf.text.match(/Saldo inicial/g)||[]).length,1);
    assert.equal((pdf.text.match(/DV-current/g)||[]).length,1);
    assert.ok(pdf.text.indexOf('Saldo inicial') < pdf.text.indexOf('DV-current'));
    assert.ok(!pdf.text.includes('RM-0'));
    assert.ok(pdf.text.includes('$ 357,00'));
  }
});
test('PDF prints manual observations, both transport charges and combined taxable total',async()=>{
  const data=fixture();
  data.input.observations='Coordinar el regreso con el residente.';
  data.input.transport={outbound:{quantity:'2',unitPrice:'60000'},return:{quantity:'1',unitPrice:'45000'}};
  data.issues=[{code:'INTERNAL',reference:'private-id',message:'INTERNAL REVIEW DO NOT PRINT'}];
  const pdf=await inspect(await createAnnexPdf(data));
  for(const text of ['Coordinar el regreso con el residente.','Ida','Regreso','$ 120.000,00','$ 45.000,00','$ 165.100,00','$ 31.369,00','$ 196.469,00']) assert.ok(pdf.text.includes(text),text);
  assert.ok(!pdf.text.includes('INTERNAL REVIEW DO NOT PRINT'));
});
test('totals appear only on the final page, after transport and long manual observations',async()=>{
  const data=fixture(80);
  data.input.observations=Array.from({length:100},(_,i)=>`Nota manual ${i} para el cliente.`).join('\n');
  data.input.transport={outbound:{quantity:'1',unitPrice:'100'},return:{quantity:'2',unitPrice:'50'}};
  const pdf=await inspect(await createAnnexPdf(data));
  const pages=pdf.contents.filter(content=>content.includes('FINGE'));
  assert.ok(pages.length>2);
  assert.ok(pages.at(-1).includes('TOTAL A PAGAR'));
  assert.ok(pages.slice(0,-1).every(page=>!page.includes('TOTAL A PAGAR')));
  assert.ok(pdf.text.indexOf('Transporte')>pdf.text.indexOf('Equipo 79'));
  assert.ok(pdf.text.includes('Nota manual 99 para el cliente.'));
  assert.equal((pdf.text.match(/Total transporte/g)||[]).length,1);
});

test('manual repairs and replacements print in the item table and contribute to VAT', async()=>{
  const data=fixture();
  data.input.additionalCharges=[{id:'r',type:'REPAIR',description:'Soldadura marco',quantity:'2',unitPrice:'12.34'},{id:'p',type:'REPLACEMENT',description:'Pieza perdida',quantity:'1',unitPrice:'0.01'}];
  const pdf=await inspect(await createAnnexPdf(data));
  for(const text of ['Soldadura marco','Pieza perdida','$ 24,68','$ 124,69','$ 23,69','$ 148,38']) assert.ok(pdf.text.includes(text),text);
  assert.ok(pdf.text.indexOf('Pieza perdida')<pdf.text.indexOf('Transporte'));
});

test('area billing prints physical pieces and square metres in separate columns',async()=>{
 const data=fixture(1,0);
 data.input.rentals[0].billingAreaM2='0.72';data.input.rentals[0].quantity='3';
 Object.assign(data.result.lines[0],{quantity:'3',billableAreaM2:'2.16',billableUnits:'1'});
 const pdf=await inspect(await createAnnexPdf(data));
 for(const value of ['Cant.','m²','2.16','M²/D']) assert.ok(pdf.text.includes(value),value);
});

test('print and download identify the numeric consultation before saving', async () => {
  const data = {...fixture(), revision: 0, annexCode: '001111'};
  for (const options of [{}, {print:true}]) {
    const pdf = await inspect(await createAnnexPdf(data, options));
    assert.ok(pdf.text.includes('ANEXO DE ALQUILER 001111'));
  }
});

test('incomplete inventory prints partial watermark and reconciliation documents instead of a payable total', async()=>{
 const data=fixture();data.issues=[{code:'RETURN_ALLOCATION_REVIEW',reference:'sku:owner',message:'DV019171 corte 2026-07-30 incompatible con entrega RM019257 2026-08-04; revisar DV019258.'}];
 const pdf=await inspect(await createAnnexPdf(data));
 assert.ok(pdf.text.includes('BORRADOR PARCIAL'));
 assert.ok(pdf.text.includes('CONCILIACION PENDIENTE'));
 assert.ok(pdf.text.includes('DV019171'));
 assert.ok(pdf.text.includes('DV019258'));
 assert.ok(pdf.text.includes('PARCIAL - NO COBRAR'));
 assert.ok(!pdf.text.includes('TOTAL A PAGAR'));
});
