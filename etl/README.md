# ETL Eleventa → PePOS

Migración completa de un respaldo de Eleventa / Abarrotes PDV 2.12 (Firebird 2.5) a la base SQLite de PePOS:
catálogo normalizado, clientes, cortes, movimientos de efectivo, ventas históricas y kardex. Así las gráficas
y el historial funcionan desde el primer día y nadie tiene que volver a capturar productos.

| Archivo | Qué hace |
|---------|----------|
| `normalizar_catalogo.py` | Fase 1: limpieza del catálogo (marcas, familias, presentaciones, sabores, departamentos). Se puede usar solo. |
| `migrar_eleventa.py` | Fases 2 y 3: carga todo en SQLite y audita la conciliación. Llama a la fase 1. |
| `correcciones_catalogo.json` | Opcional y escrito a mano: corrige cómo se interpretó un producto (ver abajo). |
| `catalogo_normalizado.json` | Generado: el catálogo limpio en formato legible, para revisar la agrupación. |

## Requisitos

- Python 3.11 o superior con `pip install fdb`.
- Firebird 2.5 con el respaldo. Si no hay servicio instalado, arranca el servidor en modo aplicación:
  `C:\temp\fb\bin\fbserver.exe -a` (escucha en el puerto 3050; usuario `SYSDBA` / `masterkey`).

## Uso

```powershell
python etl\migrar_eleventa.py                                      # respaldo y salida por omisión
python etl\migrar_eleventa.py --fdb C:\temp\fb\bin\respaldo.fdb --salida data\pos_eleventa.db
python etl\migrar_eleventa.py --password-inicial "MiClave-2026"    # en vez de una aleatoria
python etl\normalizar_catalogo.py                                  # solo la fase 1 (lee catalogo_eleventa.json)
```

Otras opciones: `--host`, `--fbclient` (ruta de `fbclient.dll`), `--usuario`, `--clave`, `--correcciones`,
`--catalogo-normalizado` y `--limite-captura` (pesos; 50 000 por omisión).

El script es **determinista e idempotente**: dos corridas sobre el mismo respaldo dan los mismos datos
(lo único que cambia es la sal del hash de la contraseña). Construye la base en `<salida>.tmp` dentro de una
sola transacción. Si la auditoría pasa, la base anterior se conserva como `<salida>.anterior-<fecha>.bak`,
la nueva toma su lugar y el resumen se guarda en `<salida>.reporte.txt`. Si la auditoría falla, sale con código 1
y deja el `.tmp` para revisarlo.

### Contraseña inicial

Todos los usuarios migrados reciben la misma contraseña inicial. Si no se indica `--password-inicial`, se genera una
aleatoria (`xxxx-xxxx-xxxx`). **Solo se imprime al final de la corrida**: no se guarda en el reporte ni en ningún
archivo. El usuario `admin` de Eleventa se fusiona con el `admin` de PePOS (rol administrador) y los demás quedan
como cajeros. Hay que cambiarla en **Ajustes → Cambiar mi contraseña** en el primer inicio de sesión.

## Fase 1: catálogo normalizado

- Departamentos y proveedores sin duplicados por mayúsculas ni acentos, con las erratas más claras unificadas
  ("Dulcertia" → "Dulcería"). Un producto sin departamento queda en "General".
- Marca detectada con un diccionario de marcas mexicanas y sus alias (`Coca`, `Coca Cola` → Coca-Cola) o, si el
  departamento es una marca, por el departamento. Las sub-marcas conservan su nombre con la marca del fabricante
  (Gansito → Marinela).
- Presentación estructurada (`presentacion_cantidad` + `presentacion_unidad` en g, kg, ml, L, pza, paq…) con el mismo
  texto canónico que `src/utils/presentacion.ts` (`"600 ml"`). Hay reglas para casos como "1.5 Lt", "Medio litro",
  "20s" (cigarros), números sueltos en refrescos y erratas evidentes ("260 Kg" → 260 g). En un multipaquete
  ("Coca 2lt 9pza"), la presentación es la pieza (2 L) y el paquete pasa a variante ("Paquete 9 pza").
- Sabor o variante (Fresa, Light, Retornable, Sin azúcar…) separado del nombre base, que queda en *Sentence case*
  con acentos.
- Agrupación en `productos_familia`: las variantes de la misma marca y nombre base comparten familia, por ejemplo
  `Boing / Jugo` con 25 variantes de sabor y tamaño. Si dos artículos chocan en `(familia, presentación, sabor)`,
  van a familias separadas y se listan en `posibles_duplicados` del JSON. **No se fusionan**: cada uno conserva su
  código, precio y existencia.
- Los códigos de barras de Eleventa se conservan sin cambios como código principal (`factor_conversion = 1`).

### Correcciones manuales

Si un producto quedó mal interpretado, crea `etl/correcciones_catalogo.json` y vuelve a correr el script:

```json
{
  "7501055300075": { "marca": "Coca-Cola", "familia": "Refresco", "presentacion": "355 ml", "sabor": "Lata" }
}
```

Cada campo es opcional; los que se omiten conservan lo detectado.

## Fase 2: qué se migra y cómo

| Eleventa | PePOS | Notas |
|----------|-------|-------|
| `USUARIOS` | `usuarios` | Hash scrypt compatible con la app; contraseña inicial común. |
| `MEDIDAS`, `IMPUESTOS` | `unidades`, `impuestos` | Además de los de `seed.sql`. |
| `DEPARTAMENTOS`, `PRODUCTOS`, `KITS`, `PROMOCIONES` | catálogo de dos niveles, `producto_componentes`, `promociones_cantidad` | `TVENTA 'D'` = granel en kg. `DINVENTARIO = -1` = no controla inventario. |
| Códigos vendidos que ya no existen | productos inactivos | Para no perder el historial ni las gráficas. |
| `CLIENTES`, `ABONOS` | `clientes` (`folio_legacy`), `abonos_clientes` | `saldo_inicial_centavos` se ajusta para que `v_clientes_saldo` = `DSALDOACTUAL`. |
| `OPERACIONES` | `turnos_caja` cerrados | `DINERO_EN_CAJA` es el **fondo inicial** que Eleventa pide al abrir el día. Eleventa no guarda un conteo al cierre, así que `efectivo_contado` queda vacío. Un corte abierto se migra cerrado a la hora de su última actividad. |
| `MOVIMIENTOS` | `movimientos_caja` | `e`/`s`/`p` → entrada/salida/pago a proveedor. Se omiten los de $0 y los ligados a abonos (ya cuentan como abono). |
| `VENTATICKETS`, `VENTATICKETS_ARTICULOS`, `VENTATICKETS_PAGOS` | `tickets`, `ticket_detalles`, `ticket_pagos` | Mismo id y folio. `cerrado_en` = `VENDIDO_EN`. Costo histórico = `PRECIO_USADO − GANANCIA`. Formas de pago `e/t/c/v` → efectivo/tarjeta/crédito/vales. Se omiten tickets cancelados y abiertos. |
| `HISTORIAL_INVENTARIO` | `historial_inventario` | Ver «Kardex». |

### Importes idénticos a Eleventa

Eleventa redondea **hacia arriba a múltiplos de 10 centavos** el importe de cada línea, y aplica promociones y
precios editados solo al `TOTAL` del ticket. Para que las vistas de PePOS den exactamente lo que se cobró:

- Si el importe de Eleventa no sale de `cantidad × precio`, se ajusta el precio de la línea o se registra un descuento.
- La diferencia con el `TOTAL` se asigna como descuento `promocion` (con su `promocion_id`) en las líneas con
  promoción, o como descuento `manual` en las demás.

### Kardex

Los movimientos de Eleventa se procesan en orden cronológico:

- La existencia previa del primer movimiento se carga como `inventario_inicial`.
- `e` = entrada de compra, `d` = devolución, `s` = venta, enlazada a su ticket por código y hora (± 2 s).
- `a` = ajuste al valor absoluto: se guarda la diferencia.
- Donde el historial de Eleventa tiene huecos, se inserta un `ajuste_manual` «Diferencia no registrada…».
- Al final, otro ajuste lleva cada producto a su `DINVENTARIO` actual.

Así se cumple siempre `anterior + cantidad = resultante` y `inventario_actual` = último saldo = existencia de Eleventa.

### Capturas absurdas

Los fondos y movimientos de efectivo mayores a `--limite-captura` son errores de dedo (por ejemplo, un código de
barras tecleado como importe):

- Un fondo así se migra como $0.
- Un movimiento así se excluye.
- Ambos se listan en el reporte para revisarlos.

## Fase 3: auditoría

Al terminar, el script imprime y guarda en el reporte:

- `PRAGMA foreign_key_check` e `integrity_check`, y los registros migrados por tabla.
- Ventas: total en Firebird contra `v_tickets_totales`, pagos contra total, tickets que difieren y ventas por corte.
- Saldos de clientes: `DSALDOACTUAL` contra `v_clientes_saldo`. Movimientos de efectivo por tipo.
- Inventario contra el último saldo del kardex, cadena del kardex e inventario contra `DINVENTARIO`.
- Capturas excluidas, advertencias y ejemplos de cómo se agruparon marcas, familias y sabores.

La migración falla si hay errores de FK o de integridad, si las ventas difieren en más de $1, si los pagos no cuadran o
si el inventario no concilia.

## Contrato con la aplicación

- La base se crea con `electron/db/schema.sql` y `electron/db/seed.sql`.
- Los triggers de bloqueo histórico se omiten durante la carga y se vuelven a crear al final.
- Se fija `PRAGMA user_version` = `VERSION_ESQUEMA` de `electron/db/connection.ts`, así que la app la abre sin migrarla.
- Importes en centavos (`INTEGER`) y tasas en puntos base (`1600` = 16 %).
- El artículo común usa el producto interno `__ARTICULO_COMUN__`, igual que la app.
- Para colocarla en la PC de la tienda, consulta el `README.md` principal («Migrar desde Eleventa»).
