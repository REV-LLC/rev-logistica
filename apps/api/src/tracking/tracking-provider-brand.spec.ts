import { providerBrand } from './tracking-provider-brand';
import { groupAddresses, customerMapPlaces, mergeCustomerPlaces } from './tracking-addresses';
const provider={id:'provider',name:'AAA CONSTRUEQUIPOS SAS',nitOrId:'900.123.456-7',logoUrl:'https://assets.example/logo.png'};
describe('Provider logos on saved map points',()=>{
 it('matches an existing provider by tax identifier despite commercial-name differences',()=>expect(providerBrand({name:'AAA S.A.S.',nitOrId:'9001234567'},[provider])?.id).toBe('provider'));
 it('uses exact normalized names only when no conflicting identifier exists',()=>{
  expect(providerBrand({name:'AAA CONSTRUEQUIPOS S.A.S.'},[provider])?.id).toBe('provider');
  expect(providerBrand({name:provider.name,nitOrId:'123'},[provider])).toBeNull();
  expect(providerBrand({name:'AAA'},[provider])).toBeNull();
 });
 it('omits logos without an unambiguous provider or a secure image URL',()=>{
  expect(providerBrand({name:provider.name},[provider,{...provider,id:'other'}])).toBeNull();
  expect(providerBrand({name:provider.name},[{...provider,logoUrl:'javascript:alert(1)'}])).toBeNull();
 });
 it('keeps a shared marker generic when different providers share a location',()=>{
  const groups=groupAddresses([{name:'A',address:'Calle 1 #2-3, Cali',provider},{name:'B',address:'Calle 2 #3-4, Cali',provider:{...provider,id:'other'}}]);
  const places=customerMapPlaces(groups,groups.map(g=>({key:g.key,status:'located',latitude:3.44,longitude:-76.53})));
  expect(places[0].logoUrl).toBe(provider.logoUrl);
  expect(mergeCustomerPlaces(places)[0].logoUrl).toBeNull();
 });
});
