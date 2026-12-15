# ETL Eleventa → PePOS

Carpeta reservada para el script Python de migración desde Eleventa (Firebird).

Contrato con la aplicación:

- El script crea la base con `electron/db/schema.sql` (el archivo se instala también fuera del `.asar`,
  en `resources/app.asar.unpacked/electron/db/`) y carga catálogos con `electron/db/seed.sql`.
- Importes en **centavos** (`INTEGER`), tasas de impuesto en **puntos base** (`1600` = 16 %).
- Existencias: por cada producto, una fila `historial_inventario` de tipo `inventario_inicial`
  y el mismo valor en `productos.inventario_actual` (el saldo y el kardex deben coincidir).
- `clientes.folio_legacy` conserva el folio de Eleventa; el saldo migrado va en `saldo_inicial_centavos`.
- No hace falta ajustar `PRAGMA user_version`: si la app encuentra las tablas ya creadas, adopta la
  base sin volver a sembrar datos.
- Coloca el resultado en `%APPDATA%\PePOS\pos.db` (o indica otra ruta con la variable `POS_DB_PATH`).
