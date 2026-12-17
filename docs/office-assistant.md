# Archivo del Asistente Office

El chat interno de consultas de solo lectura sobre inventario y operaciones se retiró. La interfaz, las rutas HTTP, las herramientas de consulta y las instrucciones originales quedan en el historial de Git. La migración de retiro elimina las vistas de lectura del módulo y deshabilita su usuario dedicado en PostgreSQL.

Al desplegar el retiro, eliminar del servicio API las variables exclusivas `OPENAI_API_KEY`, `OFFICE_ASSISTANT_MODEL` y `OFFICE_ASSISTANT_DATABASE_URL`. La integración de WhatsApp utiliza su propia configuración y `WHATSAPP_OPENAI_API_KEY`.
