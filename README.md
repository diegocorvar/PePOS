# PePOS

Punto de venta de escritorio para tienda de abarrotes: Electron 33 + Vite + React + TypeScript + SQLite (`better-sqlite3`).
Está hecho para equipos modestos (Core 2 Duo, 4 GB de RAM, Windows 10 LTSC x64).

## Requisitos de desarrollo

- Node.js 20 o superior y npm
- Windows x64. Si no existe un binario precompilado de `better-sqlite3`, `npm install` lo compila
  con Visual Studio Build Tools (carga de trabajo "Desarrollo para el escritorio con C++").

## Comandos

```bash
npm install          # instala dependencias y recompila better-sqlite3 para Electron (postinstall)
npm run dev          # desarrollo: Vite con HMR + Electron; se reinicia al cambiar main o preload
npm run typecheck    # verificación de tipos (renderer y proceso main)
npm run build        # typecheck + renderer (dist/) + main y preload (dist-electron/)
npm run build:win    # instalador NSIS y ejecutable portable x64 en release/<versión>/
```

## Credenciales iniciales

| Usuario | Contraseña | Rol   |
|---------|------------|-------|
| `admin` | `admin123` | admin |

Cámbiala en **Ajustes → Cambiar mi contraseña** antes de usar el sistema en la tienda.

## Base de datos

- Desarrollo: `./data/pos_dev.db`, con productos de prueba de `electron/db/demo.sql`.
- Producción: `%APPDATA%\PePOS\pos.db`, solo con los catálogos mínimos de `seed.sql`.
- Para usar otra ruta: variable de entorno `POS_DB_PATH`. Para cargar los productos de prueba en
  producción: `POS_DEMO=1`.
- En cada conexión se aplica `journal_mode = WAL` y `foreign_keys = ON`. Una base nueva se crea con
  `schema.sql` + `seed.sql` dentro de una sola transacción.

Para empezar de cero en desarrollo, borra `data/pos_dev.db*`.

## Migrar desde Eleventa

El script `etl/migrar_eleventa.py` lleva a PePOS el catálogo, los clientes, los cortes, los movimientos de efectivo,
las ventas históricas y el kardex de Eleventa. Las decisiones de mapeo y la auditoría se explican en
[`etl/README.md`](etl/README.md).

**1. En la PC de la tienda, cerrar el día en Eleventa.** Haz el corte, cierra Eleventa y saca el respaldo (`.fdb`).
Una venta hecha después del respaldo no se migra.

**2. Migrar (en cualquier PC con Python 3.11+ y Firebird 2.5).**

```powershell
pip install fdb
Start-Process C:\temp\fb\bin\fbserver.exe -ArgumentList '-a'      # si Firebird no está corriendo
python etl\migrar_eleventa.py --fdb C:\temp\fb\bin\respaldo.fdb --salida data\pos_eleventa.db
```

La corrida tarda alrededor de un minuto y deja `data\pos_eleventa.db` junto con `data\pos_eleventa.db.reporte.txt`.
Antes de seguir, revisa:

- Que la auditoría diga «Diferencia: $0.00» en ventas y 0 en los descuadres de inventario.
- Las capturas absurdas excluidas.
- Los `posibles_duplicados` de `etl/catalogo_normalizado.json`.

**Anota la contraseña inicial que imprime al final**: no se guarda en ningún archivo.

**3. Colocar la base en la PC de la tienda.**

1. Instala PePOS con `release\<versión>\PePOS-Setup-<versión>-x64.exe`. **No lo abras todavía.**
2. Crea a mano la carpeta de datos: `Win + R` → `%APPDATA%` → carpeta nueva `PePOS` (o en PowerShell `mkdir "$env:APPDATA\PePOS"`).
   Si ya existía una base, respáldala: mueve `pos.db`, `pos.db-wal` y `pos.db-shm` a otra carpeta.
   No dejes un `-wal` o `-shm` viejo junto a la base nueva.
3. Copia la base de la tienda a `%APPDATA%\PePOS\pos.db` y el `terminal.json` que corresponda a esta PC (en la caja principal, el de la terminal 0 / serie A).
   Hazlo **antes** del primer arranque. También puedes dejar la base en otra ruta y definir la variable de entorno `POS_DB_PATH` con esa ruta.
   Si abriste PePOS por error antes de copiarlos: ciérralo, borra `pos.db`, `pos.db-wal`, `pos.db-shm` y `terminal.json` de `%APPDATA%\PePOS` y pega los buenos antes de volver a abrirlo.
   Sin `pos.db`, PePOS crea una base v6 vacía y se identifica como terminal 0 / serie A; el candado de `terminal_id` impide sincronizar con la cuenta de otra caja, pero aun así conviene corregirlo como se indica arriba.
4. Abre PePOS y entra como `admin` con la contraseña inicial. Cámbiala de inmediato en **Ajustes → Cambiar mi contraseña**.
   En **Configuración → Impresora y cajón**, configura la impresora. Las ventas se registran en la caja de Eleventa cuyo nombre de PC
   coincide con el de este equipo o, si ninguno coincide, en la primera caja.
5. Comprueba lo siguiente:
   - F3 muestra los productos agrupados por marca y familia.
   - Corte → historial muestra los cortes de Eleventa.
   - Las gráficas tienen datos.
   - Una venta de prueba descuenta la existencia.

**4. Abrir el primer turno con el fondo real de la caja** y dejar de usar Eleventa. Si hubo ventas en Eleventa después
del respaldo, vuelve a migrar desde el paso 1: el script es idempotente y conserva la base anterior como `.bak`.

## Operación en caja (teclado)

Mapa de teclas idéntico al de Eleventa (Abarrotes PDV), para conservar la memoria muscular.

**Módulos**

| Tecla | Acción |
|-------|--------|
| `F1` | Ventas (pantalla de caja) |
| `F2` | Clientes y fiado (estado de cuenta y abonos) |
| `F3` | Productos (catálogo, precios, marcas y presentaciones) |
| `F4` | Inventario (entradas de compra, ajustes y kardex) |

**Venta**

| Tecla | Acción |
|-------|--------|
| Código + `Enter` | Agrega el producto (un código de caja usa su `factor_conversion`) |
| `5*código` | Agrega 5 presentaciones (también `0.5*código` en granel) |
| `Ins` | Varios: cantidad o peso para el siguiente producto, o para la línea seleccionada (`Tab` cambia el destino) |
| `Ctrl+P` | Artículo común: descripción libre y precio |
| `F10` | Buscar producto (marca, descripción, presentación o código) |
| `F11` | Alterna precio de mayoreo en la línea seleccionada |
| `F7` / `F8` | Entrada / salida de efectivo (la salida puede marcarse como pago a proveedor y exige elegir el proveedor) |
| `Supr` | Quita la línea seleccionada |
| `↑` / `↓` | Selecciona línea |
| `+` / `-` | Cambia la cantidad de la línea seleccionada: de uno en uno, o de 0.5 en 0.5 en lo que se vende por KG o LT |
| Doble clic en `Cant.` | En productos a granel, captura la cantidad exacta y reemplaza la de la línea |
| `F5` | Cambiar entre tickets en espera |
| `F6` | Deja el ticket pendiente (alias opcional) y abre uno nuevo |
| `F12` | Cobrar: efectivo con cambio, tarjeta, transferencia, crédito y pagos mixtos; `Enter` con los campos vacíos cobra el total exacto en efectivo; en la ventana, `F1` cobra e imprime y `F2` cobra sin imprimir |
| `Esc` | Cierra el modal abierto (con un modal abierto, el resto de los atajos se desactivan) |
| Configurable | Abrir el cajón (sin asignar de fábrica; se elige en **Configuración → Impresora y cajón**, p. ej. `Ctrl+M` o `F9`) |

`F5`, `F11`, `F12` y `Ctrl+P` tienen comportamiento nativo en Chromium (recargar, pantalla completa,
DevTools, imprimir). El proceso principal los intercepta con `before-input-event` y los reenvía al renderer
por IPC (`ui:atajo`); el renderer los procesa con el mismo bus de atajos que el resto de las teclas
(`src/utils/atajos.ts`). En desarrollo, DevTools se abre con `Ctrl+Shift+I`.

Los productos a granel por KG o LT piden peso o volumen e importe en pesos, lado a lado: al escribir uno se calcula el otro. Cada
captura es una línea. Los de granel por pieza (PZA) piden piezas enteras y se suman en la misma línea.

## Impresora de tickets y cajón

En **Configuración → Impresora y cajón**:

- **Impresora**: cualquiera de las instaladas en Windows (no hace falta compartirla), una de red (`IP:9100`) o un archivo
  para pruebas. **Detectar impresoras** actualiza la lista sin cerrar PePOS.
- **Formato**: columnas (32 o 35 en papel de 58 mm, 48 en 80 mm), totales y negritas, y modo de impresión:
  texto directo ESC/POS (rápido) o gráfico de Windows (para impresoras que no aceptan texto directo).
- **Cajón**: modelo o protocolo (con sus bytes a la vista), conexión por la impresora, puerto serie o archivo, y cuándo
  abrirlo solo al vender: nunca, al presionar `F12` o al completar la venta. Las entradas, salidas y pagos a proveedor
  lo abren siempre que haya un modelo configurado.
- **Imprimir ticket de prueba** y **Probar apertura del cajón** comprueban el equipo antes de vender.

Al cobrar, `F1` registra la venta e imprime; `F2` o `Enter` la registran sin imprimir. Si la impresora o el cajón fallan,
la venta queda registrada de todos modos y la caja muestra un aviso.

## Estructura

```text
electron/main         Ciclo de vida, sesión, configuración local, handlers IPC por dominio
electron/preload      contextBridge tipado (window.posAPI)
electron/db           schema.sql, seed.sql, demo.sql, conexión y repositorios (transacciones ACID)
electron/services     Contenido del ticket y sus salidas (ESC/POS 58/80 mm con CP850, y HTML)
src/                  React: pages/ (Caja, Turno, Catálogo, Clientes, Ajustes), components/, utils/format.ts
etl/                  Migración desde Eleventa (Firebird → SQLite) con normalización del catálogo y auditoría
```

## Pendiente

- Devoluciones sobre tickets cerrados (el esquema y las vistas ya existen; falta la pantalla).
- Captura de componentes de paquetes desde el catálogo (hoy solo se cargan por SQL o ETL).
- Administración de usuarios y roles desde la interfaz.
