# Traslados entre obras del mismo cliente

## Reglas aprobadas

- Error de oficina: reasignación histórica de los equipos/cantidades seleccionados, con la fecha de entrega e inicio de cobro originales. Se conserva la remisión y evidencia original, vinculando documentos de rectificación. No cambia los demás renglones. Una remisión de origen por rectificación permite revisar sus fechas sin agrupar entregas distintas.
- Solicitud del cliente: salida física y recepción separadas, o registro completo cuando ya llegó. Origen cobra hasta el día de llegada incluido, también durante el tránsito; destino empieza al día siguiente. Esta regla fue elegida expresamente por Samuel en este chat.
- Solo obras del mismo cliente. ADMIN/OFFICE activos; motivo, vista previa, confirmación, huella, idempotencia y auditoría persistente. No hay envíos automáticos.

## Inventario y documentos

Un agregado WorksiteTransfer conserva origen/destino, modo, fechas reales, actores, líneas y comandos confirmados. Cada línea identifica el lote y propietario original. Se usan movimientos existentes TRANSIT (salida de obra) y OUT negativo sin warehouseId (entrada a otra obra); nunca se inventa una entrada en bodega. Un enlace explícito en StockLedger distingue el tránsito entre obras del retorno pendiente a un proveedor. Los cálculos de disponibilidad del propietario excluyen esos retornos internos, manteniendo reservado el equipo durante toda la operación.

Las líneas documentales de salida/entrada se vinculan al traslado. No se pueden aprobar, anular, corregir ni cambiar cortes por endpoints genéricos de documentos. Se guardan las referencias de la entrega original, su propietario, condiciones y fotos/firma, sin reutilizar una firma antigua como nueva recepción.

La selección usa lotes documentales pendientes (serial y bulk). Se comprueba disponibilidad histórica y futura bajo locks de obras, referencias y activos. Se bloquean composiciones/accesorios inseparables, referencias ambiguas, devoluciones que impidan reasignar unidades y cierres financieros incompatibles, explicando el motivo.

## Cobro

La proyección de anexos separa presencia física y responsabilidad de cobro. Mientras no se confirma llegada, la salida física no cierra el cobro de origen. Al recibir, su corte explícito es la llegada; destino arranca al día siguiente. En rectificación, se reduce la porción atribuida a origen y se reconstruye en destino desde su inicio original. No se cambia la fecha de movimientos anteriores.

El traslado continúa el alquiler y sus condiciones: no liquida mínimos como una devolución final ni vuelve a cobrar el mismo mínimo en destino. El motor conserva créditos de días anteriores y reglas manuales compatibles. Si falta evidencia comercial suficiente, se indica revisión pendiente.

Anexos guardados afectados requieren nuevas revisiones con el motor existente, conservando facturas, revisiones anteriores, renglones ajenos, transporte y otros cargos. Los facturados exigen aceptación expresa. No se crean cortes guardados artificiales; los no guardados se reconstruyen en vivo. Las pantallas abiertas antes del cambio deben recargar su versión de historial antes de guardar.

## Publicación y pruebas

Cada comando prepara PDFs inmutables fuera de la transacción y publica documentos, movimientos, ubicaciones, revisiones, versiones y auditoría en una transacción serializable con la barrera RC existente. Fallos o concurrencia revierten toda la operación; reintentar el mismo comando no duplica movimientos ni PDFs. La llegada archiva el PDF de salida previo y registra la versión final de cobro.

Se requieren pruebas con PostgreSQL aislado para ambos modos, traslados parciales, tránsito, fechas, cortes, mínimos, revisiones facturadas, permisos, idempotencia, concurrencia y rollback, más recorrido de escritorio/móvil. Producción no se usa como fixture. Las migraciones son aditivas. Una versión anterior de la API no interpreta traslados nuevos: una recuperación posterior a su uso debe conservar estas reglas.

## Validación de esta implementación

Pruebas PostgreSQL: corrección parcial, traslado completo y en dos etapas, mismo día, seriales, cruce del corte comercial, mínimos, revisiones facturadas y reglas manuales, permisos HTTP con JWT real, idempotencia, confirmaciones simultáneas y rollback ante fallos de almacenamiento. La suite requiere `WORKSITE_TRANSFER_TEST_DATABASE_URL` local y explícita; CI la ejecuta junto con las correcciones históricas.

Pruebas React: contrato JSON, zona horaria de Colombia, autorizaciones explícitas, recuperación de respuesta perdida, reintento del mismo comando y rechazo de vistas previas obsoletas. Recorridos de Chromium y Safari móvil con datos aislados para ambos modos y recepción. PDFs del generador real inspeccionados visualmente. Las dos migraciones se verificaron sobre el esquema del commit base en una base desechable separada.

Límites explícitos: solo modalidades diarias; composiciones, implementos y accesorios vinculados requieren conciliación. Se rechazan historiales ambiguos, movimientos posteriores que impedirían una salida retroactiva segura y rectificaciones de lotes ya provenientes de otro traslado. Las remisiones originales que participan en traslados se protegen frente al editor de correcciones general; los documentos administrados se exportan con su PDF oficial.
