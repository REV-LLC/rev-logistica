# Correcciones históricas de remisiones

Usuarios activos ADMIN y OFFICE pueden abrir **Corregir remisión** en el detalle de una remisión CONFIRMED. El flujo permite cambiar cliente/obra y reemplazar equipos seriales independientes, conservando cantidades, identidades de renglones/movimientos, fotos, firma, fecha documental y `effectiveAt` exacto. Requiere motivo, vista previa y confirmación. Revisar anexos facturados exige otra aceptación; conserva `invoiceNumber` y no modifica facturas externas.

## Contrato y atomicidad

- `GET /documents/:id/corrections/context`: documento, obras e historial autorizado.
- `GET .../assets?q=`: búsqueda global de equipos con propietario e identidad.
- `POST .../preview`: `{requestId, reason, customerWorksiteId?, replacements:[{itemId,assetId}]}`. No acepta cantidades, fechas ni actor. `requestId` UUID es idempotente para el mismo usuario/documento/contenido.
- `GET .../:correctionId`: recuperar una propuesta propia o una corrección aplicada. La interfaz conserva solo ese ID para recuperarse de respuestas perdidas.
- `POST .../:correctionId/confirm`: `{fingerprint, acknowledgeInvoicedAnnexes}`. La misma confirmación devuelve el resultado persistido. Propuestas pendientes vencen a los 30 minutos; una ya confirmada admite reintentos con los mismos datos.

La vista previa ejecuta el plan real y revierte su transacción. Al confirmar se vuelve a calcular y comparar la huella completa, incluidas identidades, condiciones comerciales y entradas/resultados/advertencias de anexos. El PDF se prepara fuera de la transacción con clave inmutable y escritura condicional. Un fallo de almacenamiento conserva el original y permite reintentar el mismo ID. Un candidato incompatible devuelve conflicto y exige otra propuesta.

Una transacción SERIALIZABLE publica documento, movimientos originales corregidos, ubicaciones, revisiones de anexos, puntero al PDF, versiones de caché y auditoría. Revalida el usuario activo y su rol bajo bloqueo antes de aplicar. Bloquea documento, obras, referencias bulk y equipos en orden estable. Reintenta conflictos de serialización hasta tres veces; datos distintos exigen otra vista previa.

Los procesos existentes READ COMMITTED requieren protección adicional: triggers diferidos avanzan una barrera de historial una vez al confirmar su transacción. La corrección escribe esa barrera dentro de su transacción SERIALIZABLE, detectando escritores que terminaron mientras esperaba otro bloqueo. Los escritores SERIALIZABLE participan directamente en SSI. No se mantienen transacciones abiertas durante llamadas a almacenamiento. Una carga concurrente alta puede agotar los reintentos y requerir repetir la vista previa.

## Inventario, anexos y evidencia

La corrección no genera traslados actuales. Conserva IDs, cantidades, orden y timestamps originales; comprueba su igualdad antes de publicar. El equipo correcto debe tener disponibilidad histórica compatible con el origen físico. El origen proveedor exige su comprobante. Se resuelven modalidades comerciales a la fecha original: sin modalidad, conserva REVIEW y no reutiliza la tarifa del equipo anterior.

El motor real reconstruye anexos sin guardar desde el historial corregido. Para guardados afectados en origen y destino crea revisiones nuevas, sin sobrescribir anteriores. Conserva renglones ajenos, reglas manuales compatibles, transporte y otros cargos. Las facturas permanecen congeladas en `/annexes/live` hasta que existe una nueva revisión. Una versión de corrección por obra viaja en el input de consulta y se comprueba al guardar; una pantalla abierta antes de la corrección debe actualizarse, incluso al crear un corte nuevo. Las respuestas de guardados exponen esa versión por separado. El token se comprueba y se retira antes de persistir el input; no modifica el esquema del JSON comercial histórico.

Se bloquean, con motivo concreto, devoluciones y composiciones dependientes, saldos de accesorios independientes, orígenes ambiguos, recepciones proveedor, cortes/cierres de cobro, modalidades históricas HOUR/METER, cargos ligados a una identidad sustituida o cambios inevitables en renglones ajenos. El límite interactivo es 60 anexos y 50.000 movimientos seriales. Estos casos requieren conciliación de sus dependencias antes de corregir.

`DocumentCorrection` conserva actor real, etiqueta, motivo, solicitud, huella, aceptación, fechas de aplicación, vista previa, resultado e instantáneas completas antes/después, incluidas condiciones comerciales y archivos. Los PDF anteriores permanecen archivados. Los originales y evidencias históricas no pueden borrarse por API ni retención. La eliminación de otra evidencia reclama el documento antes de tocar almacenamiento; una eliminación interrumpida bloquea correcciones y admite reintento. El PDF oficial actual puede renovarse al adjuntar nueva evidencia; los enlaces del documento buscan el PDF activo y el resultado de cada corrección conserva su PDF histórico.

No hay envíos automáticos de correo ni WhatsApp.

## Migraciones y validación

Aplicar ambas migraciones `20261215000000_document_historical_corrections` y `20261215000001_correction_history_fence` antes de servir la nueva API. Son aditivas; no corrigen casos de negocio existentes. La segunda instala triggers en tablas físicas, incluido `Project` (modelo Prisma Worksite).

Las pruebas PostgreSQL requieren `CORRECTION_TEST_DATABASE_URL` explícita, local y con base `corrections_*`; nunca utilizan `DATABASE_URL` de producción como alternativa. CI crea PostgreSQL 17, sincroniza el esquema, instala el SQL real de la barrera y ejecuta las regresiones de correcciones. Los fixtures se crean con IDs nuevos y se limpian. La historia de migraciones antigua contiene conversiones que exigen catálogo empresarial; no se usa como generador de fixtures.

Se validan rollback, concurrencia/idempotencia, JWT/permisos, revocación durante preparación del PDF, fallos de almacenamiento/publicación, fechas originales, disponibilidad/origen, devoluciones vinculadas y FIFO, revisiones guardadas/facturadas en ambos destinos, reglas ajenas, revisión comercial pendiente y caché entre instancias. El recorrido de interfaz usa datos aislados en escritorio y Safari móvil. Los casos ya corregidos manualmente en producción no son fixtures y no deben volverse a aplicar.
