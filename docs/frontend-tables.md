# Tablas y acciones de REV Logística

La presentación de las tablas se define en `apps/web/src/components/tables/EntityTable.tsx` y su módulo CSS. No se importan tablas de Mantine directamente desde las pantallas.

- **Listados de entidades:** componer `EntityDataTable` con columnas, filas, ordenamiento, paginación y acciones. Conserva la presentación de filas en móvil y tabla en escritorio.
- **Filas editables, agrupadas o con expansión:** usar `EntityTable` y sus componentes `Thead`, `Tbody`, `Tr`, `Th`, `Td`, `Caption` y `ScrollContainer`. El componente no ordena ni transforma datos, ni consulta la API. Mantiene refs, eventos, columnas, formularios y encabezados fijos.
- **Filas móviles de estas tablas:** usar `EntityTable.MobileRow`. El contenedor conserva la distribución necesaria para cada pantalla.
- **Acciones de registro:** usar `TableRowActions`, indicando `kind`, una etiqueta accesible y el `href` u `onClick` original. El catálogo `table-actions.ts` define una sola combinación de icono y color por operación. No elegir iconos o colores diferentes para una misma operación en cada pantalla.
- **Acciones dentro de popovers o celdas de edición:** usar `TableActionButton`. Admite refs y los atributos de los componentes que lo envuelven. `density="compact"` se reserva para las celdas de la hoja editable; no cambia su altura ni el modelo de teclado. Si un tooltip externo contiene información adicional, conservarlo y usar `tooltip={false}` en el botón compartido.

Los permisos, confirmaciones, estados `disabled`/`loading`, llamadas API, URLs, selección y lógica de cálculo permanecen en sus contenedores. El componente visual no debe conceder permisos ni ejecutar acciones por su cuenta. Las acciones se mantienen en el orden que entrega cada contenedor. Los controles de entrada y envío de un formulario mantienen su comportamiento y etiquetas.

La hoja de anexos conserva React Data Grid, edición, copiar/pegar, selección y alturas de fila. Comparte los tokens visuales del módulo de tablas. Las tablas HTML de documentos imprimibles y cotizaciones conservan su formato documental y no se convierten en listados de la aplicación.
