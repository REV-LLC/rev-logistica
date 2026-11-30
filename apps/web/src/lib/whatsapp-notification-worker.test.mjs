import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../../public/sw.js',import.meta.url),'utf8');
function worker(windows=[]){const handlers={},calls=[];const self={location:{origin:'https://app.revcontractorsllc.com'},addEventListener:(name,fn)=>handlers[name]=fn,clients:{matchAll:async()=>windows,openWindow:async url=>calls.push(url)}};vm.runInNewContext(source,{self,URL});return {handler:handlers.notificationclick,calls};}
async function click(handler,data){let pending;const event={notification:{data,close(){}},waitUntil(p){pending=p;}};handler(event);if(pending)await pending;}
test('opens the protected customer chat for a WhatsApp notification',async()=>{const {handler,calls}=worker();await click(handler,{kind:'whatsapp-chat',phone:'573001234567'});assert.deepEqual(calls,['https://app.revcontractorsllc.com/customers/whatsapp?chat=573001234567']);});
test('focuses an existing chat on this origin',async()=>{const calls=[],client={url:'https://app.revcontractorsllc.com/customers/whatsapp',navigate:async url=>calls.push(url),focus:async()=>calls.push('focus')};const {handler}=worker([client]);await click(handler,{kind:'whatsapp-chat',phone:'573001234567'});assert.equal(calls[0],'https://app.revcontractorsllc.com/customers/whatsapp?chat=573001234567');assert.equal(calls[1],'focus');});
test('does not navigate for malformed or unrelated notification data',async()=>{const {handler,calls}=worker();for(const data of [undefined,{kind:'other',phone:'573001234567'},{kind:'whatsapp-chat',phone:'https://attacker.example/'},{kind:'whatsapp-chat',phone:'123'}])await click(handler,data);assert.deepEqual(calls,[]);});
test('never focuses a chat on a foreign origin',async()=>{const {handler,calls}=worker([{url:'https://attacker.example/customers/whatsapp',navigate:()=>assert.fail('foreign navigation'),focus:()=>assert.fail('foreign focus')}]);await click(handler,{kind:'whatsapp-chat',phone:'573001234567'});assert.equal(calls[0],'https://app.revcontractorsllc.com/customers/whatsapp?chat=573001234567');});
