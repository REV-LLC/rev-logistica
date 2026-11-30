import type { ProviderBrand } from './tracking-addresses';
type Identity = { name:string; nitOrId?:string|null };
type Provider = Identity & { id:string; logoUrl:string|null };
const taxId=(value?:string|null)=>value?.replace(/[^0-9]/g,'') || '';
const companyName=(value:string)=>value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase()
 .replace(/\b(S\.?\s*A\.?\s*S\.?|S\.?\s*A\.?|LTDA\.?)\b/g,'').replace(/[^A-Z0-9]/g,'');
export function providerBrand(customer:Identity, providers:Provider[]):ProviderBrand|null {
 const matches=providers.filter(p=>{
  if (!p.logoUrl || !/^https:\/\//i.test(p.logoUrl)) return false;
  const a=taxId(customer.nitOrId),b=taxId(p.nitOrId);
  return a && b ? a===b : companyName(customer.name)===companyName(p.name);
 });
 return matches.length===1 ? {id:matches[0].id,name:matches[0].name,logoUrl:matches[0].logoUrl!} : null;
}
