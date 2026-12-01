# Apertura individual mediante botón

Flujo interno para un destinatario que ha autorizado el contacto: una plantilla aprobada muestra Abrir mensaje y el contenido de texto se libera únicamente al recibir su respuesta de botón firmada por Meta. El contenido privado y el número real se registran en la base de datos; no se incorporan al código ni existe un endpoint público para crear envíos.

La tabla WhatsappPrivateOpening conserva destinatario, número del canal, plantilla e idioma, texto de apertura, contenido, token único, autor, confirmación de consentimiento, caducidad y estado. El worker consulta la aprobación de Meta, verifica que el cuerpo y el botón coincidan y realiza una única tentativa de envío. La autorización del actor y la exclusión de números de empleados se comprueban antes del envío.

El webhook admite las respuestas de botón de plantillas, con payload y contexto del mensaje. Para liberar el contenido deben coincidir número, canal, token y referencia del primer mensaje. Leer el mensaje, escribir Abrir mensaje o pulsar un botón ajeno no lo libera. Los clics repetidos y los reintentos del webhook no repiten el contenido. Un clic que llega antes de persistir la confirmación del primer envío se deja en cola hasta resolver esa confirmación.

Ambos mensajes quedan en WhatsappOfficeMessage, aprovechando el historial protegido y los estados de entrega/leído existentes. Un resultado incierto se conserva sin reintento automático para evitar duplicados. La conversación queda pausada para impedir respuestas comerciales automáticas durante el intercambio. Se respetan cancelaciones y la fecha de expiración.

El worker solo opera con el canal habilitado y no modifica conversaciones normales. Sin flujos activos hace una consulta ligera por ciclo. No usa IA para redactar o decidir el contenido y no requiere credenciales nuevas. Se aplica una migración aditiva para el contexto entrante y el flujo. Pruebas con PostgreSQL aislado y Meta simulado, incluyendo aprobación, contexto, destinatario, duplicados, cancelación y estados inciertos. Los datos del envío real se configuran únicamente después del despliegue verificado.
