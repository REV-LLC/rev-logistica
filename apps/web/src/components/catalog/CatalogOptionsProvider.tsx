"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { usePathname } from "next/navigation";
import { api } from "@/lib/api";
import { getCurrentUserRole, getToken, isAuthBypassEnabled } from "@/lib/auth";
import {
  selectCatalogOptions,
  type CatalogOption,
} from "@/lib/catalog-options";

const CatalogContext = createContext<{
  options: CatalogOption[];
  loading: boolean;
  error: string | null;
  refresh: () => void;
}>({ options: [], loading: true, error: null, refresh: () => {} });

export default function CatalogOptionsProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const token = getToken();
  const isPublic = pathname.startsWith("/actualizar-datos");
  const enabled =
    isPublic ||
    (getCurrentUserRole() !== "EMPLOYEE" &&
      (Boolean(token) || isAuthBypassEnabled()));
  const [options, setOptions] = useState<CatalogOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((value) => value + 1), []);
  useEffect(() => {
    if (!enabled) {
      setOptions([]);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    api<CatalogOption[]>(
      isPublic ? "/catalog/public/options" : "/catalog/options",
      { signal: controller.signal, auth: !isPublic },
    )
      .then((rows) => {
        if (!controller.signal.aborted) setOptions(rows);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError(
            "No se pudo cargar el catálogo. Recarga la página para reintentar.",
          );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [enabled, isPublic, token, version]);
  const context = useMemo(
    () => ({ options, loading, error, refresh }),
    [options, loading, error, refresh],
  );
  return (
    <CatalogContext.Provider value={context}>
      {children}
    </CatalogContext.Provider>
  );
}

export function useCatalog() {
  return useContext(CatalogContext);
}
export function useCatalogOptions(group: string, selected?: string | null) {
  const { options } = useCatalog();
  return useMemo(
    () => selectCatalogOptions(options, group, selected),
    [options, group, selected],
  );
}
