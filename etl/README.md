# ETL Eleventa → PePOS

Carpeta reservada para el script Python de migración desde Eleventa (Firebird).

Contrato con la aplicación:

- El script crea la base con `electron/db/schema.sql` (el archivo se instala también fuera del `.asar`,
  en `resources/app.asar.unpacked/electron/db/`) y carga catálogos con `electron/db/seed.sql`.
- Importes en **centavos** (`INTEGER`), tasas de impuesto en **puntos base** (`1600` = 16 %).
- Productos en dos niveles: `productos_familia` (nombre base, marca, departamento, tipo de venta, unidad,
  control de inventario) y `productos` (variante: `familia_id`, `presentacion`, `sabor`, precios y existencia).
  Lo más simple es una familia por artículo de Eleventa (`familia.id = producto.id`), como hace la migración v1 → v2;
  las variantes se pueden agrupar después desde F3. `(familia_id, presentacion, sabor)` es único.
- Existencias: por cada producto, una fila `historial_inventario` de tipo `inventario_inicial`
  y el mismo valor en `productos.inventario_actual` (el saldo y el kardex deben coincidir).
- `clientes.folio_legacy` conserva el folio de Eleventa; el saldo migrado va en `saldo_inicial_centavos`.
- No hace falta ajustar `PRAGMA user_version`: si la app encuentra las tablas ya creadas, adopta la
  base sin volver a sembrar datos (y si le falta `productos_familia`, la migra con respaldo previo).
- Coloca el resultado en `%APPDATA%\PePOS\pos.db` (o indica otra ruta con la variable `POS_DB_PATH`).
