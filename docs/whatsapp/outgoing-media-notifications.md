# Adjuntos de oficina y avisos de chats de clientes

En Chats de clientes, admin y office pueden adjuntar un archivo por mensaje: foto JPG/PNG/WebP o PDF, Word, Excel, PowerPoint o texto de hasta 20 MB, con descripción opcional de hasta 1024 caracteres. Las fotos se orientan, se reducen a 1600 píxeles y se convierten a JPEG sin metadatos antes de enviarlas. Se comprueba el contenido del archivo, no solo su extensión.

La carga se hace a Meta y después se envía mediante su identificador, sin URL pública ni copia a R2. El historial conserva autor, fecha, tipo, nombre, formato, tamaño, huella y estado; los identificadores de Meta y la huella no se muestran en el navegador. Los adjuntos del historial se descargan bajo demanda por un endpoint autenticado. Su disponibilidad posterior depende de Meta, igual que los adjuntos entrantes.

Se conserva la ventana de respuesta de 24 horas, la pausa del bot al responder y el bloqueo por conversación. La identidad de solicitud incluye el adjunto: reintentar una solicitud o perder la respuesta HTTP no vuelve a enviar el mismo mensaje. Si falla la carga no se intenta el envío. Si el resultado del envío es incierto, se registra como tal sin reintento automático.

## Avisos para admin y office

El menú muestra un contador de conversaciones de clientes pendientes de revisión. El feed lee cada mensaje entrante del canal configurado, incluidos texto, foto, audio y documento, aunque el bot esté pausado o todavía esté procesando el mensaje. Excluye números registrados de empleados, otros canales, mensajes salientes y respuestas automáticas. La revisión de oficina reduce el contador; los avisos nuevos se siguen leyendo por usuario/dispositivo, independientemente de quién revise primero.

El navegador consulta novedades cada 20 segundos y al volver a la pestaña. La primera activación establece el punto de lectura sin disparar avisos por todo el historial. Después conserva el cursor por usuario, agrupa varios mensajes del mismo chat y evita repetirlos entre pestañas mediante Web Locks y el cursor compartido. La preferencia de desactivar avisos se comparte entre pestañas. Los reintentos de webhook y cambios de estado del bot no crean un nuevo mensaje ni otro aviso.

El botón Activar avisos de WhatsApp solicita el permiso del navegador cuando hace falta. Con permiso ya concedido, los avisos quedan activos salvo que el usuario los desactive. Se usa el service worker registrado cuando está disponible y el mecanismo de notificación del navegador como alternativa. Pulsar el aviso abre el chat protegido. El contador permanece disponible aunque no se autoricen avisos.

Este mecanismo funciona mientras REV está abierto, como los avisos actuales de solicitudes de documentos. No se añade infraestructura de push para recibir mensajes con REV cerrado.

## Publicación y validación

La migración añade metadatos de adjuntos a WhatsappOfficeMessage, adapta la restricción para descripciones vacías de adjuntos y agrega un índice al feed entrante. Se conserva la compatibilidad con respuestas antiguas de texto. No requiere nuevas claves, variables ni servicios.

Validación con Meta simulado y PostgreSQL local aislado, aplicando las migraciones SQL reales; límites, permisos, normalización de fotos, estados ambiguos, idempotencia, paginación y exclusión de empleados. Navegador con perfiles admin/office, escritorio/celular, foto sin texto, PDF, dos pestañas, avisos simulados, contador, desactivación y pérdida de respuesta HTTP. Pruebas del clic de notificación y origen de navegación del service worker. Sin mensajes reales enviados a clientes como prueba.
