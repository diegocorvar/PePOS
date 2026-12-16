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
| `+` / `-` | Cambia la cantidad de la línea seleccionada (en granel abre la captura de peso) |
| `F5` | Cambiar entre tickets en espera |
| `F6` | Deja el ticket pendiente (alias opcional) y abre uno nuevo |
| `F12` | Cobrar: efectivo con cambio, tarjeta, transferencia, crédito y pagos mixtos; `Enter` con los campos vacíos cobra el total exacto en efectivo |
| `Esc` | Cierra el modal abierto (con un modal abierto, el resto de los atajos se desactivan) |

`F5`, `F11`, `F12` y `Ctrl+P` tienen comportamiento nativo en Chromium (recargar, pantalla completa,
DevTools, imprimir). El proceso principal los intercepta con `before-input-event` y los reenvía al renderer
por IPC (`ui:atajo`); el renderer los procesa con el mismo bus de atajos que el resto de las teclas
(`src/utils/atajos.ts`). En desarrollo, DevTools se abre con `Ctrl+Shift+I`.

Los productos a granel piden peso (kg) o importe en pesos. `Tab` cambia entre los dos modos.

## Impresora ESC/POS y cajón

En **Ajustes** se configura la impresora:

- **Compartida de Windows**: comparte la impresora térmica y usa la ruta `\\localhost\NombreCompartido`.
- **Red**: `IP:9100`.
- **Archivo**: para hacer pruebas sin impresora.

El cajón se abre con un pulso por el conector RJ11 de la impresora. Si la impresora falla, la venta
queda registrada de todos modos y la caja muestra un aviso.

## Estructura

```text
electron/main         Ciclo de vida, sesión, configuración local, handlers IPC por dominio
electron/preload      contextBridge tipado (window.posAPI)
electron/db           schema.sql, seed.sql, demo.sql, conexión y repositorios (transacciones ACID)
electron/services     printer.ts (ESC/POS 58/80 mm, CP850, pulso de cajón)
src/                  React: pages/ (Caja, Turno, Catálogo, Clientes, Ajustes), components/, utils/format.ts
etl/                  Migración desde Eleventa (pendiente)
```

## Pendiente

- Devoluciones sobre tickets cerrados (el esquema y las vistas ya existen; falta la pantalla).
- Captura de componentes de paquetes desde el catálogo (hoy solo se cargan por SQL o ETL).
- Administración de usuarios y roles desde la interfaz.
