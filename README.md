# REV Logística

REV reúne la operación de alquiler de equipos, inventario, transporte, empleados y facturación. Este índice describe qué se gestiona desde la aplicación y dónde se encuentra cada función. El acceso a cada pantalla depende del rol del usuario.

| Área | Funciones | Acceso principal |
| --- | --- | --- |
| Acceso | Iniciar sesión y operar con permisos de Administración, Oficina, personal de campo o bodega. | [Iniciar sesión](https://app.revcontractorsllc.com/login) |
| Inicio | Accesos rápidos, vencimientos y tareas asignadas. | [Inicio](https://app.revcontractorsllc.com/) · [Pendientes](https://app.revcontractorsllc.com/pending) · [Mis tareas](https://app.revcontractorsllc.com/tasks) |
| Documentos | Preparar y guardar borradores; generar remisiones y devoluciones; registrar movimientos directos; adjuntar fotos y firmas; aprobar, consultar historial y descargar PDF. Los documentos soportados se pueden enviar por los canales configurados. | [Solicitudes](https://app.revcontractorsllc.com/transport/requests) · [Generar documento](https://app.revcontractorsllc.com/transport/generate) · [Registro directo](https://app.revcontractorsllc.com/inventory/dispatch-return) |
| Guías y proveedores | Consultar vigencias de guías de movilidad, soportes y equipos; registrar entregas y recogidas de proveedores; revisar inventario y custodia de terceros. | [Guías](https://app.revcontractorsllc.com/mobility-guides) · [Entregas](https://app.revcontractorsllc.com/inventory/provider-returns) · [Recogidas](https://app.revcontractorsllc.com/inventory/provider-pickups) · [Proveedores](https://app.revcontractorsllc.com/providers) |
| Inventario | Consultar materiales por cantidad y equipos por serial, bodega, propietario y ubicación; buscar referencias, revisar movimientos, registrar ajustes autorizados y consultar accesorios, implementos, kits y configuración de equipos. | [Inventario](https://app.revcontractorsllc.com/inventory/warehouse) · [Movimientos](https://app.revcontractorsllc.com/inventory/ledger) · [Ajustes](https://app.revcontractorsllc.com/inventory/bulk-adjustments) |
| Clientes y obras | Administrar clientes, contactos y obras; consultar saldos en obra; corregir atribuciones históricas y trasladar equipos entre obras del mismo cliente; consultar conversaciones de atención cuando están habilitadas. | [Clientes](https://app.revcontractorsllc.com/customers) · [Obras](https://app.revcontractorsllc.com/worksites) · [Chats](https://app.revcontractorsllc.com/customers/whatsapp) |
| Mantenimiento | Revisar condición de equipos, mantenimiento y horómetros registrados; consultar la historia vinculada a cada activo. | [Mantenimientos](https://app.revcontractorsllc.com/inventory/maintenance) · [Horómetros](https://app.revcontractorsllc.com/inventory/hour-meter) |
| Transporte | Administrar vehículos, consultar seguimiento y recorridos, revisar costos y coordinar la operación de obras. Registrar y consultar combustible de vehículos y equipos. | [Vehículos](https://app.revcontractorsllc.com/transport/vehicles) · [Mapa](https://app.revcontractorsllc.com/transport/tracking) · [Costos](https://app.revcontractorsllc.com/transport/cost) · [Combustible](https://app.revcontractorsllc.com/fuel) |
| Facturación | Consultar anexos en vivo de alquiler y cortes guardados; revisar precios, mínimos, descuentos, impuestos, transporte, reparaciones y reposiciones; generar PDF y registrar referencia de factura. Las revisiones facturadas conservan su historial. | [Anexos](https://app.revcontractorsllc.com/billing/annexes) · [Consolidado](https://app.revcontractorsllc.com/billing/annexes/consolidado) · [Precios](https://app.revcontractorsllc.com/billing/price-list) |
| Cotizaciones | Preparar cotizaciones de equipos y servicios según el flujo disponible para el rol. | [Cotizador](https://app.revcontractorsllc.com/tools/quotation) |
| Empleados | Administrar fichas, documentos, afiliaciones, nómina, préstamos, horarios, asistencia e historial de actividades. Revisar los registros recibidos desde los canales habilitados. | [Empleados](https://app.revcontractorsllc.com/employees) · [Asistencia](https://app.revcontractorsllc.com/employees/attendance) · [Bitácora](https://app.revcontractorsllc.com/employees/activities) · [Nómina](https://app.revcontractorsllc.com/employees/payroll) |
| Mi perfil | Consultar los datos y documentos propios, bitácora y préstamos según el rol. Los canales de asistencia disponibles dependen de la configuración del trabajador. | [Mi perfil](https://app.revcontractorsllc.com/profile) |
| Operación interna | Gestionar tareas, entregas de notificaciones y consultas del asistente de oficina. | [Tareas](https://app.revcontractorsllc.com/tasks) · [Notificaciones](https://app.revcontractorsllc.com/notifications/deliveries) · [Asistente de oficina](https://app.revcontractorsllc.com/office-assistant) |
| Exportaciones | Consultar opciones de exportación y generar reportes operativos con los permisos asignados. | [Exportar datos](https://app.revcontractorsllc.com/data) |
| Administración | Configurar catálogo de opciones, componentes de activos, tabletas de bodega, reglas de préstamos y alertas de tareas. | [Catálogo de opciones](https://app.revcontractorsllc.com/settings/catalog-options) · [Componentes](https://app.revcontractorsllc.com/settings/asset-components) · [Tabletas](https://app.revcontractorsllc.com/settings/warehouse-tablets) · [Alertas](https://app.revcontractorsllc.com/settings/task-notifications) |

## Pendientes operativos

El backend centraliza solicitudes, tareas y alertas de las fuentes de REV en una sola consulta para Oficina y Administración. La revisión de vencimiento incluye registros vencidos y próximos a vencer en 15 días. Las ausencias y los horómetros se evalúan con evidencia de horario, registros y asignación, en la zona horaria de Bogotá.

Al confirmar una remisión o devolución de un equipo con guía vencida, REV programa un aviso interno por WhatsApp para Oficina, Administración y el destinatario de Héctor configurado. La entrega del aviso se procesa después de guardar el movimiento, con registro de intentos y controles contra duplicados. Los demás pendientes se muestran para revisión y no disparan este aviso de guía. No se reenvían movimientos históricos al activar la función. Administración elige la cuenta de Héctor y configura descansos adicionales en [Alertas de tareas](https://app.revcontractorsllc.com/settings/task-notifications), debajo de las reglas de tareas. Para fuentes, umbrales y comportamiento del envío, consulta el [contrato de pendientes](apps/api/src/pending/README.md).

## Guías de operación

- [Traslados entre obras y conciliación de saldos iniciales](docs/worksite-transfers.md)
- [Devoluciones retroactivas y conciliación de anexos](docs/retroactive-return-validation.md)
- [Motor y operaciones de anexos](apps/api/src/annexes/README.md)
- [Accesorios e implementos](apps/api/src/accessories/README.md)
- [Flujos de documentos y transporte](apps/web/src/components/transport/README.md)
- [Estilo de fichas y controles móviles](docs/16-estilo-perfiles-empleados.md)

## Desarrollo

Este monorepo contiene `apps/api` (NestJS y Prisma) y `apps/web` (Next.js App Router). Usa Node.js 20 o posterior y npm.

```bash
npm ci
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env.local
npm --workspace apps/api exec prisma generate
npm --workspace apps/api run start:dev
```

En otra terminal:

```bash
npm --workspace apps/web run dev
```

El API requiere una `DATABASE_URL` de desarrollo. Configura R2 y los canales externos solo cuando la prueba los necesite; utiliza destinatarios y datos de prueba. La web toma la dirección del API desde `NEXT_PUBLIC_API_BASE_URL`.

```bash
npm --workspace apps/api test -- --runInBand
npm --workspace apps/web test
npm --workspace apps/api run build
npm --workspace apps/web run build
```

Para publicar cambios consulta [ramas y despliegue](docs/07-ramas-despliegue.md) y [producción](docs/08-despliegue-produccion.md).
