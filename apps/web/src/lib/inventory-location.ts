type InventoryLocationUpdate = {
  view?: 'bulk' | 'serial';
  q?: string | null;
  providerView?: 'available' | null;
};

/** Inventory views and filters are client state, shared with Next's URL subscribers. */
export function replaceInventoryLocation(update: InventoryLocationUpdate) {
  // Read the live URL so successive view/search updates cannot overwrite each other.
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(update)) {
    if (value === null) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  const href = `${url.pathname}${url.search}${url.hash}`;
  if (href === `${window.location.pathname}${window.location.search}${window.location.hash}`) return;
  // Next patches native history to publish useSearchParams updates without an RSC
  // navigation. Reusing history.state would bypass that patch's synchronization.
  window.history.replaceState(null, '', href);
}
