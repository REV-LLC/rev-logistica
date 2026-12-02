# Catálogo de ítems y selectores

Configuración → Catálogo de ítems administra 79 grupos. Cada opción conserva por separado su código, etiqueta, posición y estado activo. Se pueden buscar los grupos por nombre.

Los catálogos de datos (marcas, combustibles, tamaños, vehículos, medidas y trabajos de mantenimiento) permiten agregar opciones. En los procesos con valores definidos por el servidor, se pueden cambiar etiquetas, orden y visibilidad; sus códigos se conservan para mantener la compatibilidad con registros, permisos y cálculos existentes.

Clientes, empleados, proveedores, obras, equipos, familias y referencias siguen procediendo de sus directorios. La página incluye accesos a los configuradores de inventario y entidades EPS/ARL. Los lugares proceden del servicio de ubicaciones.

El frontend carga las opciones una vez por sesión de la aplicación mediante `CatalogOptionsProvider`. Guardar una configuración actualiza ese estado compartido. Una opción inactiva puede seguir mostrándose al editar un registro que ya la tenía, sin reactivarse para registros nuevos. Un error de carga se muestra en los selectores; no se sustituye por listas fijas.

El formulario público de actualización de clientes recibe únicamente los tipos de contacto. La edición del catálogo y la consulta de sus definiciones requieren ADMIN. Las lecturas autenticadas conservan los permisos necesarios para los formularios de oficina, conductores, operadores y tablets.

## Aplicación

La migración `20261202160000_application_select_catalog` carga las opciones iniciales sin sobrescribir configuraciones existentes y conserva las marcas que ya aparecen en los equipos. La publicación aplica esta migración en el pre-deploy de la API y comprueba su finalización antes de publicar el frontend.

## Navegación y funciones retiradas

Inventario abre Bulk de forma predeterminada y permite cambiar a Serial conservando la búsqueda. Horómetros, Mantenimientos y Agregar inventario quedan debajo de Inventario. Asistencia está dentro de Empleados. El acceso independiente de Préstamos y el acceso duplicado de Chats de clientes se retiraron del menú.

Se eliminaron la página y el motor de Modulaciones; sus conceptos están en `archive/modulaciones-concepto.md`. Se retiraron la página, API, pruebas y dependencias dedicadas del editor PDF. La generación y visualización de documentos de negocio conservan sus dependencias necesarias.
