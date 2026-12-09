"use client";

import AppImage from '@/components/AppImage';
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { AppShell, Burger, Group, Text } from "@mantine/core";
import { useDisclosure } from "@mantine/hooks";
import { useEffect, useState } from "react";
import Nav from "@/components/Nav";
import styles from './ResponsiveShell.module.css';

const routeTitles: Array<{ prefix: string; title: string; subtitle: string }> =
  [
    { prefix: '/profile', title: 'Mi perfil', subtitle: 'Préstamos y bitácora' },
    { prefix: "/inventory/maintenance", title: "Mantenimientos", subtitle: "Historial y próximos cambios" },
    { prefix: "/inventory/hour-meter", title: "Horómetros", subtitle: "Lecturas de equipos" },
    { prefix: "/attendance", title: "Mi asistencia", subtitle: "Entrada y salida de obra" },
    { prefix: "/employees/attendance", title: "Asistencia", subtitle: "Marcaciones y referencias" },
    { prefix: "/employees/whatsapp-reports", title: "Reportes WhatsApp", subtitle: "Reportes y asistencia" },
    { prefix: "/employees/activities", title: "Bitácora de empleados", subtitle: "Actividades del equipo" },
    { prefix: "/employees/payroll", title: "Nómina", subtitle: "Salarios y comprobantes" },
    {
      prefix: "/office-assistant",
      title: "Asistente Office",
      subtitle: "Consultas de solo lectura",
    },
    {
      prefix: "/fuel",
      title: "Combustible",
      subtitle: "Consumo operativo",
    },
    {
      prefix: "/transport/requests",
      title: "Solicitudes",
      subtitle: "Operacion diaria",
    },
    {
      prefix: "/transport/generate",
      title: "Generar documentos",
      subtitle: "Nuevo documento",
    },
    {
      prefix: "/transport/driver-worksites",
      title: "Obras",
      subtitle: "Ubicaciones y contactos",
    },
    {
      prefix: "/mobility-guides",
      title: "Guias de movilidad",
      subtitle: "Documentos por activo",
    },
    {
      prefix: "/transport/cost",
      title: "Transporte",
      subtitle: "Costos y despacho",
    },
    {
      prefix: "/transport/tracking",
      title: "Seguimiento de camiones",
      subtitle: "Mapa y recorridos",
    },
    {
      prefix: "/transport/vehicles",
      title: "Vehiculos",
      subtitle: "Flota y documentos",
    },
    {
      prefix: "/transport/worksites",
      title: "Obras",
      subtitle: "Frentes activos",
    },
    {
      prefix: "/tasks",
      title: "Pendientes",
      subtitle: "Seguimiento operativo",
    },
    {
      prefix: "/notifications/deliveries",
      title: "Notificaciones",
      subtitle: "Historial de envíos",
    },
    {
      prefix: "/inventory/warehouse",
      title: "Bodegas",
      subtitle: "Control de inventario",
    },
    {
      prefix: "/inventory/ledger",
      title: "Movimientos",
      subtitle: "Trazabilidad",
    },
    {
      prefix: "/inventory/provider-pickups",
      title: "Recogidas en proveedor",
      subtitle: "Traslados a bodega REV",
    },
    {
      prefix: "/inventory/provider-returns",
      title: "Entregas a proveedor",
      subtitle: "Devoluciones a bodega aliada",
    },
    {
      prefix: "/inventory/bulk-adjustments",
      title: "Agregar inventario",
      subtitle: "Ingreso masivo",
    },
    {
      prefix: "/inventory/serialized-assets",
      title: "Agregar inventario",
      subtitle: "Equipos unicos",
    },
    {
      prefix: "/inventory/accessories",
      title: "Accesorios",
      subtitle: "Compatibilidad y existencias",
    },
    {
      prefix: "/settings/catalog-options",
      title: "Catalogo items",
      subtitle: "Ajustes",
    },
    {
      prefix: "/providers",
      title: "Proveedores",
      subtitle: "Datos y bodegas",
    },
    { prefix: "/billing/annexes", title: "Anexos", subtitle: "Cobro por obra" },
    { prefix: "/customers/whatsapp", title: "Chats de clientes", subtitle: "Solicitudes por WhatsApp" },
    { prefix: "/customers", title: "Clientes", subtitle: "Relacion comercial" },
    { prefix: "/employees/affiliations", title: "EPS y ARL", subtitle: "Afiliaciones de empleados" },
    { prefix: "/employees", title: "Empleados", subtitle: "Equipo interno" },
    { prefix: "/data", title: "Exportar datos", subtitle: "Saldos de inventario en Excel" },
  ];

function getHeaderCopy(
  pathname: string | null,
  inventoryScope: string | null,
  inventoryView: string | null,
) {
  if (
    pathname?.startsWith("/inventory/serialized-assets/")
  ) {
    return inventoryScope === "allied"
      ? { title: "Equipos", subtitle: "Bodega proveedora" }
      : { title: "Equipos", subtitle: "Bodega propia" };
  }

  if (
    pathname?.startsWith("/inventory/warehouse") &&
    inventoryScope === "own"
  ) {
    return { title: "Inventario", subtitle: inventoryView === "serial" ? "Equipos seriales" : "Materiales y consumibles" };
  }

  return (
    routeTitles.find((item) => pathname?.startsWith(item.prefix)) ?? {
      title: "Rev Logistica",
      subtitle: "Panel operativo",
    }
  );
}

export default function ResponsiveShell({
  children,
  hideNavigation = false,
}: {
  children: React.ReactNode;
  hideNavigation?: boolean;
}) {
  const [opened, { toggle, close }] = useDisclosure(false);
  const [isEmbedded, setIsEmbedded] = useState(false);
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const trackingTouch=pathname==='/transport/tracking';
  const headerCopy = getHeaderCopy(
    pathname,
    searchParams.get("scope"),
    searchParams.get("view"),
  );

  useEffect(() => {
    setIsEmbedded(
      new URLSearchParams(window.location.search).get("embed") === "1",
    );
  }, []);

  if (hideNavigation || isEmbedded) {
    return <>{children}</>;
  }

  return (
    <AppShell
      className={`${styles.shell} ${trackingTouch?styles.trackingShell:''}`}
      header={{ height: trackingTouch ? {base:56,lg:0} : {base:56,sm:0} }}
      navbar={{ width: 284, breakpoint: trackingTouch ? "lg" : "sm", collapsed: { mobile: !opened } }}
      padding={trackingTouch?{base:0,lg:'md'}:{base:'xs',sm:'md'}}
    >
      <AppShell.Header
        hiddenFrom={trackingTouch?"lg":"sm"}
        px="sm"
        withBorder={false}
        style={{
          background: "#031426",
          borderBottom: "1px solid rgba(255, 255, 255, 0.08)",
          boxShadow: "0 8px 24px rgba(3, 20, 38, 0.16)",
          color: "#ffffff",
          overflow: "hidden",
        }}
      >
        <Group h="100%" justify="space-between" wrap="nowrap">
          <Group gap="xs" wrap="nowrap">
            <Burger
              opened={opened}
              onClick={toggle}
              size="sm"
              color="#ffffff"
              aria-label={opened ? "Cerrar menu" : "Abrir menu"}
            />
            <div>
              <Text fw={700} size="sm" lh={1.1} c="#ffffff">
                {headerCopy.title}
              </Text>
              <Text size="xs" c="#aebdcd" lh={1.1}>
                {headerCopy.subtitle}
              </Text>
            </div>
          </Group>
          <Link
            href="/"
            onClick={close}
            aria-hidden={opened}
            tabIndex={opened ? -1 : undefined}
            style={{
              display: "block",
              flexShrink: 0,
              opacity: opened ? 0 : 1,
              pointerEvents: opened ? "none" : "auto",
              transform: opened ? "translateX(32px)" : "translateX(0)",
              transition:
                "opacity 170ms ease, transform 240ms cubic-bezier(0.4, 0, 0.2, 1)",
            }}
          >
            <AppImage
              width={60}
              height={30}
              sizes="60px"
              src="/fiesta.svg?v=silver"
              alt="Rev Logistica"
              style={{
                height: 30,
                width: "auto",
                display: "block",
              }}
            />
          </Link>
        </Group>
      </AppShell.Header>

      <AppShell.Navbar
        className={styles.navbar}
        aria-label="Menú principal"
        data-mobile-opened={opened ? 'true' : 'false'}
        withBorder={false}
      >
        <Nav onNavigate={close} />
      </AppShell.Navbar>
      <AppShell.Main>{children}</AppShell.Main>
    </AppShell>
  );
}
