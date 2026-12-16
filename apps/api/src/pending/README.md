# Centro de pendientes de REV Logística

`GET /pending` es una consulta autenticada para `OFFICE` y `ADMIN`. Devuelve `asOf`, `timeZone: America/Bogota`, `warningDays: 15`, `sources` e `items`. Cada ítem tiene `id`, `kind`, `severity` (`WARNING`, `OVERDUE`, `REVIEW`), `title`, `href`, `sourceId` y, cuando aplica, `dueOn` (`YYYY-MM-DD`) y `details`. Se actualiza con los registros de origen: no vuelve a crear tareas, notificaciones ni documentos para mostrarlos.

Fuentes incluidas:

- Solicitudes en borrador, tareas activas y recordatorios de mantenimiento u otras notificaciones existentes. Las tareas y vencimientos vehiculares usan su propia fuente para no duplicarse por un recordatorio.
- Archivos con vencimiento registrado, SOAT y revisión tecnomecánica de vehículos activos, última guía de equipos matriculados y última guía por proveedor y referencia. Se incluyen vencidos y vencimientos hasta quince días civiles; un documento sigue vigente el día indicado. Una matrícula sin guía se marca para revisión, sin presumir que existía un documento vencido.
- Dos jornadas completas programadas de empleados activos de la misma lista de Asistencia, incluso si su nómina no está habilitada, sin ingreso registrado en `WorksiteAttendance`, que unifica los canales actuales de registro. Se omiten los descansos, el día en curso, los nuevos empleados en su fecha de alta y las vacaciones, ausencias o incapacidades registradas. La incidencia pide revisión; no deduce abandono de jornada ni modifica nómina.
- Dos jornadas completas sin horómetro del operario cuando hay equipo identificado de forma inequívoca en su bitácora de obra de cada jornada. Se reconoce una lectura del usuario en web o del empleado en WhatsApp para el equipo y día correctos. La falta de asignación fiable por sí sola no genera alerta de horómetro.

Las jornadas usan el horario configurado y el calendario nacional colombiano, con festivos fijos, Semana Santa y fechas trasladadas al lunes según el [artículo 1 de la Ley 51 de 1983](https://www.funcionpublica.gov.co/eva/gestornormativo/norma.php?i=4954). `pending.holiday_calendar` admite descansos adicionales del año, por ejemplo `{ "year": 2026, "dates": ["2026-12-24"] }`. `{ "year": 0, "dates": [] }` limpia los adicionales. Se cruza diciembre y enero usando el calendario nacional de cada año.

### Avisos de movimiento por WhatsApp

Al confirmar una remisión o devolución mediante registro directo, aprobación de solicitud o traslado físico entre obras, se verifica la última guía emitida a la fecha física para cada activo matriculado que participa. Si ya estaba vencida, se crea un único evento agrupado por documento, en la misma transacción del inventario. Los destinatarios son los usuarios activos `OFFICE` y `ADMIN`, más el usuario seleccionado para Héctor en `pending.guide_alert_hector_user_id`. Se deduplica el número de WhatsApp, se conserva el actor autenticado que confirmó, y el aviso contiene documento, equipos, fechas de vencimiento y enlace interno. Si falta un usuario o teléfono configurado, el centro muestra una incidencia. Las guías de proveedor de referencia libre se muestran como vencimientos, pero no se vinculan a un activo por coincidencia de nombre. La retención existente de guías se respeta, por lo que un documento ya depurado aparece como guía faltante y no como vencimiento probado.

El evento utiliza `NotificationTopic`, `NotificationRecipient` y `NotificationDelivery`; no hay migración ni importación de movimientos anteriores. El trabajador consulta únicamente eventos nuevos persistidos después de la confirmación, y reclama de manera atómica un envío por destinatario. Se reintentan rechazos conocidos después del intervalo; una respuesta ambigua o un proceso interrumpido queda como revisión, para evitar duplicar un WhatsApp aceptado por el proveedor. También se respeta `NOTIFICATION_AUTO_DISPATCH=false`. Los otros pendientes no activan envíos automáticos nuevos.

### Extensión y pruebas

Mantener `PendingItem` y sus identificadores deterministas; incorporar nuevas fuentes mediante su tabla canónica en `PendingService`, con su propia categoría, ámbito y enlace. No enviar mensajes al consultar `GET /pending`.

Las pruebas cubren calendario, límite de quince días, ausencia y asignación de horómetro, deduplicación y reintento, y usan PostgreSQL aislado para remisión/devolución directa, aprobación, rollback y persistencia del outbox sin proveedor externo. Las integraciones entran en el job existente `Historical correction PostgreSQL regressions` por el patrón `return-history`.
