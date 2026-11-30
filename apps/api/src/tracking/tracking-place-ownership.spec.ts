import { placeOwnership } from './tracking-place-ownership';
describe('Warehouse map ownership',()=>{
 const directory={owners:[{id:'our-company',name:'Company registered in REV',category:'INTERNAL',logoUrl:'https://assets.example/current.png'},{id:'external',name:'Provider',category:'PROVIDER',logoUrl:null}],warehouses:[{id:'warehouse',name:'Any warehouse name',ownerCompanyId:'our-company'}]};
 it('uses the warehouse relationship rather than matching a site name',()=>{
  expect(placeOwnership({revWarehouseId:'warehouse',revOwnerCompanyId:'external'},directory)).toMatchObject({ownerCompanyId:'our-company',ownedByCompany:true,logoUrl:'https://assets.example/current.png'});
 });
 it('supports a company-owned physical site without creating an inventory warehouse',()=>{
  expect(placeOwnership({revOwnerCompanyId:'our-company'},directory)).toMatchObject({warehouseId:null,ownedByCompany:true});
 });
 it('reads a replacement company logo without changing the saved map point',()=>{
  expect(placeOwnership({revWarehouseId:'warehouse'},{...directory,owners:[{...directory.owners[0],logoUrl:'https://assets.example/replaced.png'}]}).logoUrl).toBe('https://assets.example/replaced.png');
 });
 it('does not brand an unknown or inactive relationship from names or site type',()=>{
  expect(placeOwnership({name:'Sede principal REV',revSiteType:'primary'},directory)).toBeNull();
  expect(placeOwnership({revWarehouseId:'inactive',revOwnerCompanyId:'our-company'},directory)).toBeNull();
  expect(placeOwnership({revOwnerCompanyId:'unknown'},directory)).toBeNull();
 });
});
