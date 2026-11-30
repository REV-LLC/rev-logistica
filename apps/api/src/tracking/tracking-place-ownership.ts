export type OwnershipDirectory = {
 owners: {id:string;name:string;category:string;logoUrl:string|null}[];
 warehouses: {id:string;name:string;ownerCompanyId:string}[];
};
export function placeOwnership(attributes:Record<string,unknown>, directory:OwnershipDirectory) {
 const warehouseId=typeof attributes.revWarehouseId==='string' ? attributes.revWarehouseId : null;
 const warehouse=warehouseId ? directory.warehouses.find(w=>w.id===warehouseId) : undefined;
 if (warehouseId && !warehouse) return null;
 const ownerId=warehouse?.ownerCompanyId ?? (typeof attributes.revOwnerCompanyId==='string' ? attributes.revOwnerCompanyId : null);
 const owner=directory.owners.find(o=>o.id===ownerId);
 if (!owner) return null;
 return {warehouseId:warehouse?.id ?? null,ownerCompanyId:owner.id,ownerCompanyName:owner.name,
  ownedByCompany:owner.category==='INTERNAL',logoUrl:owner.logoUrl && /^https:\/\//i.test(owner.logoUrl) ? owner.logoUrl : null};
}
