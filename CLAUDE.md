# PePOS — contexto para sesiones de Claude

Punto de venta de escritorio para una tienda de abarrotes, que reemplaza a Eleventa / Abarrotes PDV 2.12.
Los usuarios finales trabajan con la distribución y el mapa de teclas de Eleventa; no cambiar esa mecánica sin pedirlo.
El idioma de la UI, los commits y los comentarios es español.

## Stack y arquitectura

- Electron 33 (sandbox + contextIsolation) · Vite 7 · React 19 · TypeScript 5.9 · `better-sqlite3` 12 (síncrono, solo en `electron/main`).
- El renderer **nunca** toca SQLite: todo pasa por IPC. Cada canal se declara en `electron/canales.ts`, se registra en
  `electron/main/ipc/*.ts`, se expone en `electron/preload/index.ts` como `window.posAPI` y se tipa en `src/types/pos.d.ts`.
- Esquema SQLite 3FN/BCNF en `electron/db/schema.sql`. **Dinero en `INTEGER` de centavos** y **tasas en puntos base (`INTEGER`)**.
  Cantidades en unidades base (`REAL`). Totales, impuestos y cambio no se guardan: salen de las vistas `v_*`.
- Productos en dos niveles: `productos_familia` (nombre base, marca, departamento, tipo de venta, unidad, control de inventario)
  y `productos` = variante/SKU (`familia_id`, `presentacion`, `sabor`, precios, existencia). Leer con la vista `v_productos`
  (variante + familia); el nombre completo "Marca Nombre Presentación · Sabor" sale de `v_productos_busqueda`.
- La presentación es cantidad + unidad estandarizada (`presentacion_cantidad`/`presentacion_unidad`); el texto canónico `'600 ml'`
  lo arma el repositorio con `src/utils/presentacion.ts` (nunca se escribe a mano). No usar `window.confirm`/`alert`: usar
  `usarConfirmacion()` de `components/ConfirmModal.tsx` (el diálogo nativo deja el teclado sin foco en Electron/Windows).
- Migraciones de bases existentes en `electron/db/migraciones.ts` (respaldo `VACUUM INTO` antes); `VERSION_ESQUEMA` en `connection.ts`.
- `sql()` (`electron/db/connection.ts`) cachea sentencias por texto SQL y `.pluck()` muta la sentencia cacheada:
  el mismo texto SQL debe usarse siempre con el mismo modo (`get`/`pluck`).
- No hacer `JOIN` contra `v_detalle_devuelto` (agrupa y SQLite la materializa con todo el historial): sumar
  `devolucion_detalles` en una subconsulta correlacionada. Filtrarla con `WHERE ticket_detalle_id = ?` sí es barato.
- En `CajaPage`, toda operación sobre el ticket pasa por `encolar` (cola serial). **Una operación encolada nunca debe esperar
  `cola.current`**: la cola se espera a sí misma y se congela (fue el bug de los tickets en espera).
- **Preparación para sincronizar varias cajas (esquema v5, sin red todavía):**
  - **Identidad**: `userData/terminal.json` `{terminal_id, caja_id, serie, entorno}` (`main/terminal.ts`), fuera de `pos.db` para que
    ni respaldos ni restauraciones la cambien. No hay rol principal/secundaria: el acceso depende solo de los permisos de la cuenta.
    Sin identidad válida no se abre sesión (nunca se cae a «la primera caja»). La primera PC se autoinicializa como terminal 0 / serie `A`.
    Las URLs y llaves de la nube van en `userData/sync.json` (`main/configSync.ts`), nunca en el repo; se rechaza `service_role`.
  - **Ids globales**: `id = terminal_id·2⁴⁰ + n` con `nuevoId(tabla)` (`db/identidad.ts`, contador en `sync_contadores`); la terminal 0
    conserva sus ids. **Prohibido `id >> 40`** (los operadores bitwise de JS truncan a 32 bits): usar `terminalDeId`/`construirId`
    de `src/utils/idsGlobales.ts`. No usar `lastInsertRowid` en tablas de `TABLAS_CON_ID_GLOBAL`. Ids negativos = sistema (artículo común = -1).
  - **Folio por serie**: `tickets.serie` + `UNIQUE(serie, folio)`, `MAX(folio)` por serie; se muestra «A-94207» con `formatoFolio`, y la
    búsqueda de Ventas del Día acepta serie+número o solo el número (`utils/folio.ts`).
  - **Borrado lógico** (`eliminado`) en marcas, departamentos, proveedores, productos_familia, productos y producto_codigos: no hay `DELETE`
    físico de catálogo. Toda búsqueda por código o catálogo lleva `eliminado = 0`; los únicos (`codigo_barras`, variante, principal) son índices
    parciales y los nombres de catálogo borrados se renombran `[eliminado #id]`. Borradores de ticket/turno siguen borrándose de verdad.
  - **Cola de captura** (`sync_pendiente`, triggers `trg_sync_*` en `schema.sql`; todos con `WHEN (SELECT aplicando FROM sync_estado) = 0`):
    un ticket solo se encola al cerrarse o cancelarse; `productos` excluye `inventario_actual` (viaja como kardex) y sube con alcance
    `precios` → `ficha` (nunca baja). Por eso `guardarProducto` solo escribe los hijos (códigos, impuestos) que cambiaron. `sync_estado.epoca`
    rota al restaurar un respaldo. `historial_inventario.conteo` guarda el conteo físico de un ajuste.
  - **Backend en la nube (fase 2, `supabase/`, sin conectar todavía):** migraciones PostgreSQL `0001`‑`0005` (esquema espejo, RLS denegar‑todo, RPC
    `sync_push`/`sync_pull`/`sync_estado_terminal`/`sync_uso_espacio`, purga B‑12m con `pg_cron`, vistas `v_web_*`). Las cajas solo llaman RPC con su JWT
    (`app_metadata.terminal_id`, nunca `user_metadata`); no hay acceso directo a tablas. Guía, protocolo del lote y diferencias con SQLite en `supabase/README.md`.
    Pruebas: `npm run test:supabase:local` (PGlite, sin credenciales) y `npm run test:supabase` (staging real, lee `.env.staging.local`, ignorado por git).
    **Nunca** commitear URLs, llaves ni contraseñas de Supabase; la `service_role` no sale de la PC del administrador.
  - **Subida a la nube (fase 3, `electron/main/sync/`, solo push):** motor con `fetch` nativo, sin dependencias. Config en `userData/sync.json` `{habilitado, entorno, url, publishable_key, correo}`
    (manda sobre `terminal.json.entorno`; solo llave publicable/anon, se rechaza `service_role`/`sb_secret_`); el refresh_token va cifrado con `safeStorage` (`sync-sesion.bin`) y la contraseña no se guarda.
    El JWT debe traer `app_metadata.terminal_id` igual al de `terminal.json`. `armarLote` (≤50 eventos, orden por FK) saca de la cola solo lo confirmado y no borra si la fila cambió en vuelo; `ficha` envía también `precios`.
    Nunca suben tickets abiertos, `inventario_actual` ni `impresora_*`/`cajon_*`. Backoff 5 s→5 min; el desfase de reloj (> 5 min) solo avisa, jamás bloquea una venta. UI: `SyncIndicador` (barra) y Configuración → Sincronización (`config.editar`).
    Todo cambio de IPC notifica al motor (`registro.ts`); el cobro lo pausa (`sync:pausar-cobro`); `detenerSync()` corre al cerrar. Carga inicial: `npm run sync:seed` / `sync:preparar-copia` (guía y flujo en `supabase/README.md`).
  - **Bajada y varias cajas (fase 4, esquema v6):** el motor corre `verificar estado → (recuperar) → subir → bajar` en un solo vuelo (`motor.ts`); `aplicarPull.ts` aplica páginas de ≤200 eventos en **una transacción
    junto con el cursor** (`sync_estado.ultimo_seq`), con `aplicando = 1` (anti‑eco; en v6 también apaga los triggers de integridad) y FK apagadas durante la página. La existencia local = foto de la nube + kardex propio sin subir
    (nunca se suma el kardex remoto). Una edición local pendiente no se pisa: queda en `sync_conflictos` (`pull_edicion_local_pendiente`). Tras restaurar un respaldo (época distinta) `sync_estado_terminal` adelanta
    `sync_contadores` (jamás retroceden) y se recupera lo propio con `p_incluir_propios`; los avisos se muestran en Configuración → Sincronización. Cajas secundarias: `npm run sync:preparar-caja` (guía en
    `docs/despliegue-multicaja.md`; nunca copiar una base entre PCs a mano). Cada pantalla recarga en segundo plano con `sync:datos-actualizados` (`usarDatosSync`); **jamás se toca el ticket abierto** de Ventas.
    Prueba real multi‑caja contra `pepos-staging` (nunca prod): `npm run test:staging:multicaja -- --base <copia sembrada>`.
  - **Códigos que cambian de producto** (los vigentes son únicos en SQLite y Postgres): la **baja viaja siempre antes que el alta**.
    `armarLote` sube primero al producto que suelta el código (y no manda el alta si la baja está en pausa), `eventoProducto` lista las
    lápidas primero y `aplicarPull` retira el código local que choque antes de escribir. Cambiar el número de un código es baja + alta
    (fila nueva), también en la corrección de ceros. Lo mismo con el proveedor principal: `aplicarPull` desmarca antes de reescribir.
    Pruebas: `tests/codigos.test.ts`.
  - **Pruebas**: `npm test` (`scripts/test.mjs`, carpeta `tests/`) corre bajo `ELECTRON_RUN_AS_NODE` porque `better-sqlite3` está compilado
    para Electron. Solo usan bases temporales; `PEPOS_BD_V3_EXTRA=<copia>` agrega otra base v3 a la prueba de migración.
- La BD de desarrollo carga `electron/db/demo.sql` automáticamente; `POS_DB_PATH=<ruta>` usa otra BD. Usuario inicial: `admin` / `admin123`.

## Hardware destino y rendimiento

HP Compaq dc7900 · Windows 10 Enterprise LTSC x64 · Intel Core 2 Duo E8400 @ 3.00 GHz · 4 GB RAM · render por software.
**Prohibido:** `backdrop-filter` (blur), `box-shadow`, transiciones o animaciones CSS complejas, fuentes web.
DOM ligero; el relieve de botones se logra con bordes, no con sombras.

## Ventana, pantalla completa y resoluciones

- En uso normal la ventana abre en **pantalla completa**; con `POS_BACKGROUND=1` no (solo área de trabajo). `F11` nunca la alterna (es Mayoreo):
  se minimiza o se sale desde `components/ControlesVentana.tsx`. `Salir` pregunta entre cerrar sesión o cerrar PePOS (`SalirModal`).
- La ventana **no tiene marco** y la pantalla completa la hace `electron/main/pantalla.ts` con `setBounds` sobre el monitor.
  **Prohibido `fullscreen`, `setFullScreen` y `kiosk`:** con render por software, `Alt+Tab` acumula tarjetas duplicadas de PePOS y regresa
  siempre a la misma ventana (medido en Windows 11; `thickFrame: false` con `fullscreen` tampoco sirve: deja de ser pantalla completa).
  Para probarlo: `Alt+Tab` repetido debe alternar entre PePOS y la otra ventana.
- Referencia de diseño: **1024×819** (1280×1024 al 125 %). Sin scroll horizontal de 1024 a 1920 de ancho y desde 648 de alto.
  Los puntos de corte viven al final de `src/styles.css` (ancho 1499/1400/1300/1180/1100, alto 740). La barra superior siempre va en una fila.

## Respaldos

`electron/main/backups.ts`: `userData/respaldos/respaldo_DDMMAA.db` (fecha **local**), escritura atómica con `db.backup()`, se conservan
los 7 más recientes por fecha real. Un fallo no impide salir y queda en `respaldos/errores.log`. UI en Configuración → `Respaldos`
(permiso `config.editar`).

**Cierre** (`electron/main/cierre.ts`): toda salida normal (`Cerrar PePOS`, `Alt+F4`, `close` de la ventana, `app.quit()`) pasa por
`iniciarCierreConRespaldo()`, que respalda una sola vez, muestra `RespaldoCierreOverlay` al menos 3 s (nada de espera si la ventana
está minimizada), cierra SQLite (no cerrarla antes) y sale. Mientras tanto se ignoran nuevos cierres y teclas. No usar `app.exit` para
salir normal: se salta el respaldo (solo lo usa restaurar).

**Restaurar** (misma pestaña, `config.editar`): `respaldos:inspeccionar` valida una copia temporal del candidato (integridad,
tablas esenciales, versión); `respaldos:restaurar` guarda antes `previo_restauracion_DDMMAA_HHMM.db` (fuera de la rotación),
cierra la base, borra `-wal`/`-shm`, renombra sobre la base activa y reinicia sin respaldo de salida. El renderer solo puede abrir
nombres de la lista o rutas devueltas por `respaldos:elegirArchivo`. En desarrollo el reinicio es `app.exit(75)` (`scripts/dev.mjs`).

## Regla de locale

El equipo destino tiene configuración regional de España. **Siempre** forzar `'es-MX'` y `'MXN'` explícitamente en `Intl.NumberFormat`
y en fechas. Todo formato vive en `src/utils/format.ts`; no usar `toLocale*`, `Intl.*` ni `toFixed` fuera de ese archivo.

## Mapa de atajos (Eleventa)

`F1` Ventas · `F2` Clientes · `F3` Productos · `F4` Inventario · `F5` Cambiar ticket abierto (rota cíclicamente) ·
`F6` Ticket pendiente · `F7` Entradas · `F8` Salidas · `F10` Buscar · `F11` Mayoreo · `F12` Cobrar · `INS` Varios ·
`Ctrl+P` Art. Común · `DEL` Borrar línea · `↑/↓` seleccionar · `+/-` cantidad · `Enter` agregar (`cantidad*código`).

Propio de PePOS (no de Eleventa): `Ctrl+Enter` guarda la ficha en F3. No actúa con un modal o diálogo abierto, sin permiso, mientras
guarda ni con la tecla repetida (`puedeGuardarConAtajo`); F4 no lo tiene porque cada captura se envía con `Enter`.

- `Ctrl+E` enfoca y selecciona el buscador de F3 (el de la sub-pestaña a la vista) o de F4. `Ctrl+1`…`Ctrl+4` cambian de sub-pestaña en
  Productos y Corte, en su orden de izquierda a derecha (`utils/subpestanas.ts`); en Productos pregunta si hay una promoción sin guardar.
  Con un modal o diálogo abierto no actúan, y `AltGr` (Ctrl+Alt) queda fuera.
- `↑`/`↓` recorren la lista de F3 y de F4 (desde el buscador o desde una fila), abren el producto al llegar y preguntan antes de
  descartar cambios (`utils/navegacionLista.ts` + `utils/usarFlechasLista.ts`); en F4, `Enter` sobre la fila va a la cantidad que entra.
- `F5`, `F11`, `F12` y `Ctrl+P` se interceptan en `webContents.on('before-input-event')` de `electron/main/index.ts` (bloquean recarga,
  pantalla completa, etc.) y se reenvían al renderer por IPC (`CANAL.atajo`).
- El bus vive en `src/utils/atajos.ts` (`usarAtajos`, niveles 0 app / 1 página / 2 modal). Un modal abierto bloquea los niveles inferiores.
  La pila y los nombres de tecla están en `src/utils/pilaAtajos.ts` (sin DOM, para poder probarlos).

## Sistema visual

Tema claro descansado, sin deslumbramiento: lienzo gris frío `#ECEEF2` (barra, toolbar, pie), superficie alabastro `#F8F9FA`
(tabla, modales, vistas secundarias) y blanco `#FFFFFF` solo para controles pequeños (botones e inputs). Divisores `#CBD5E1`.
Acento cobalto `#1D4ED8`; verde esmeralda `#047857` solo para `F12 Cobrar` y el tinte de la columna Importe.
Botones táctiles: borde inferior más grueso en lugar de sombra. Íconos `lucide-react` (15–16 px, `strokeWidth` 2).
Los colores son variables CSS en `src/styles.css` (único archivo de estilos); no escribir colores sueltos en los componentes.

## Reglas de Git

- Rama por tarea con prefijo descriptivo: `feat/`, `fix/`, `style/`, `refactor/`, `docs/`. Nunca trabajar directo en `main` salvo docs puntuales.
- Commits atómicos, en español, Conventional Commits (`feat:`, `fix:`, `style:`, `refactor:`, `docs:`, `chore:`).
- Fusión a `main` con `git merge --no-ff <rama>` solo después de que `npm run build` pase sin errores ni warnings.
- **Prohibido `Co-Authored-By` o cualquier atribución a IA** en commits, PRs y código. Todo queda bajo el usuario de git local.

## Comandos

`npm run dev` (Vite + Electron) · `npm run typecheck` · `npm run build` (typecheck + renderer + main/preload) · `npm run build:win` (instalador).

**Regla obligatoria:** siempre que inicies la aplicación Electron para pruebas, capturas o verificaciones, ejecútala con `POS_BACKGROUND=1` para no robar el foco ni interrumpir al usuario.

**Aislar y cerrar las pruebas:** usa `POS_USER_DATA=<carpeta temporal>` (o `--user-data-dir`) además de `POS_DB_PATH`; sin él la prueba
escribe en los respaldos reales y comparte candado de instancia única con PePOS. Cada carpeta distinta es otra instancia: al terminar,
**cierra por PID todo Electron que hayas lanzado** (quedan como ventanas extra en `Alt+Tab`).

## Mapa de carpetas

- `electron/main/` — `index.ts` (ventana, atajos nativos), `session.ts` (usuario/turno/permisos), `config.ts`, `impresion.ts`, `ipc/*.ts` (un archivo por dominio).
- `electron/db/` — `schema.sql`, `seed.sql`, `demo.sql`, `connection.ts` y `repositories/*.ts` (tickets, productos, inventario, clientes, turnos, devoluciones…).
- `supabase/` — migraciones SQL, pruebas y guía del backend de sincronización (fase 2) · `scripts/test-supabase.mjs`.
- `electron/preload/`, `electron/canales.ts` — puente IPC; `electron/services/` — contenido del ticket (`documento.ts`) y sus salidas (`escpos.ts`, `htmlTicket.ts`).
- `src/pages/` — `CajaPage` (Ventas), `ClientesPage`, `ProductosPage` (F3: 3 sub-pestañas; envuelve a `CatalogoPage`), `InventarioPage`, `TurnoPage` (Corte), `AjustesPage` (sub-pestañas General, Impresora y cajón, y Respaldos), `LoginPage`.
- `src/components/` — modales (`Cobro`, `Buscador`, `Granel`, `Varios`, `ArticuloComun`, `Pendiente`, `MovimientoEfectivo`, `VentasDia`, y los de captura rápida de F4: `RapidPriceModal` y `RapidStockEntryModal`, que comparten `RapidoComun`),
  `TicketTabla`, `AccesoRapido`, `Modal`, `Reloj`; `components/corte/` — sub-pestañas de Corte (`HistorialCortes`, `ProveedoresPagos`, `GraficasCorte` con SVG nativo).
  `components/ventas/` — ficha del ticket (`DetalleTicket`) y sub-modal de devolución (`DevolucionModal`) de `VentasDiaModal`.
  `components/productos/` — sub-pestañas de F3: `CatalogosAdmin` (marcas, deptos. y proveedores) y `AnaliticaProductos` (+ `GraficaPastel`, `GraficaLinea`, `BarrasRentabilidad`, SVG nativo).
- `src/utils/` — `atajos.ts`, `format.ts`, `ui.ts` · `src/types/pos.d.ts` — contrato IPC · `etl/` — migración desde Eleventa.

## Impresora de tickets y cajón de dinero

- Todo se guarda en la tabla `ajustes` de SQLite (viaja en los respaldos): claves `impresora_*` y `cajon_*`. La impresora de
  `config.json` solo se lee para heredarla mientras no haya nada guardado. UI: `components/ajustes/ImpresoraYCajon.tsx`.
- El ticket, el corte y la prueba se arman una vez como líneas de N columnas (`services/documento.ts`) y salen en ESC/POS o,
  en modo `grafico`, como HTML en una ventana oculta (`main/impresionGrafica.ts`). Con esa ventana abierta, usar
  `ventanaPrincipal()` y no `BrowserWindow.getAllWindows()[0]`.
- RAW a impresora instalada y puerto serie: `main/rawPrinterWindows.ts` (PowerShell persistente con `winspool.drv`; el nombre
  de la impresora viaja en Base64 por stdin, nunca en un comando). Un controlador de Windows v4 puede descartar RAW sin avisar.
- Más columnas que la fuente A (32 en 58 mm, 48 en 80 mm) imprimen con la fuente B (42 / 64).
- Las secuencias de cada modelo de cajón están en `src/utils/cajonModelos.ts` (las usan renderer y main): no añadir bytes sin fuente.
- La apertura física es siempre `abrirCajon()` de `main/impresion.ts`, en un trabajo aparte del ticket. El botón y el atajo
  exigen `caja.abrir_cajon`; la apertura automática (F12 o al cobrar) es parte de la venta y solo exige `ventas.cobrar`.
- Entradas, salidas y pagos a proveedor abren el cajón (`main/cajonMovimiento.ts`) sin importar el modo de apertura al vender
  y solo exigen `caja.movimientos`. El movimiento se registra antes; si el cajón falla queda registrado y vuelve `avisoCajon`.
  Un fallo de cajón o impresora nunca detiene el cobro. Con modelo `ninguno` la apertura automática se omite en silencio.
- En el modal Cobrar: `F1` cobra e imprime; `F2`, `Enter` y `F12` cobran sin imprimir. No hay impresión automática.
- El atajo del cajón se normaliza y valida en `src/utils/atajoCajon.ts` (renderer y main). **Toda tecla nueva de PePOS se anota
  en `ATAJOS_PEPOS`** (los mapas de `App` y `CajaPage` no compilan si falta). El bus la entrega como `'Cajon'`.
- El grabador pausa el bus (`capturarTeclado`) y avisa a main (`ui:atajo-capturar`) para que `before-input-event` no intercepte.
- Probar sin hardware: conexión `archivo` (impresora y cajón) y contar bytes. Imprimir a una impresora real puede cambiar la
  predeterminada de Windows.

## Permisos y convenciones útiles

- **F3 Productos en sub-pestañas** (`ProductosPage`): `Catálogo` nunca se desmonta (solo `display: none`) para conservar el borrador sin guardar;
  al volver a mostrarse recarga catálogos y lista sin tocar el formulario. `Marcas, Deptos. y Proveedores` usa `catalogosAdmin.*`
  (`repositories/catalogos.ts`; proveedores = misma tabla que Corte; solo se elimina lo que no tiene productos ni pagos, si no se desactiva).
  `Gráficas y análisis` usa `analitica.*` (`repositories/analitica.ts`) sobre tickets cerrados + `v_detalle_totales`; exige `caja.corte` o `reportes.ver`.
  Ingresos = `total_centavos` de la línea; margen = ganancia ÷ ingresos; el artículo común no entra en los rankings.

- **Ventas del Día / Reembolsos** (`VentasDiaModal`): lista a la izquierda (hoy, turno actual o una fecha; buscador en
  memoria por folio, producto o código) y ticket completo a la derecha. `repositories/ventas.ts` arma el detalle con
  `datosImpresion`, así la vista previa coincide con el papel. Ver exige `ventas.cobrar`; devolver, `ventas.cancelar`.
  Solo se reimprimen tickets cobrados (los cancelados salen en la lista, sin folio). Teclas: `↑`/`↓` por el bus,
  `Enter` devolución y `R` reimprimir (ninguna de las dos actúa mientras se escribe en un campo), `Esc` cierra.
- **Hacer variante de otra familia** (`moverAFamilia`, permiso `productos.editar`; UI `MoverAFamiliaModal`): solo cambia
  `familia_id`, presentación y sabor del mismo `productos.id`, así códigos, precios, existencia e historial no se tocan; la
  familia origen vacía se elimina. Las reglas de compatibilidad están en `src/utils/familias.ts` (main y renderer).
- **Mensajes en F3/F4**: el error de un formulario se queda junto al botón de la acción (en F3, pie fijo `.pie-ficha`, con el campo marcado
  por `data-campo`; `utils/validacionProducto.ts`). Éxitos, «sin resultados» y fallas sin campo van a `avisar()`/`avisarFalla()`
  (`utils/toasts.ts`, `<Toasts />` en App): nunca toman el foco. No volver a poner banners arriba del formulario.
- **`Escape` en F3/F4** (`utils/edicionProducto.ts`, nivel 1 del bus): modal o diálogo → desplegable → texto del buscador → producto abierto
  (pregunta si hay cambios o capturas sin aplicar). «Cancelar cambios» vuelve a lo guardado. El panel de filtros abierto se cierra
  después del desplegable y antes del texto del buscador.
- **Filtros plegados en F3/F4** (`BarraFiltrosProductos.tsx`: `usarPanelFiltros`, `BotonFiltros`): una fila con buscador y «Filtros (n)».
  `contarFiltros` cuenta lo que difiere del valor inicial, sin el texto ni el orden. «Limpiar filtros» sale en el panel abierto o junto
  al conteo; al usarlo (o «Ver todo el inventario») el foco vuelve al buscador, porque el lector escribe ahí.
- **Ficha de F3**: Identidad → Precios → Códigos → Inventario y proveedores → Variantes → kardex (en un alta, Variantes va bajo
  Identidad: presentación y sabor se capturan primero). Identidad va plegada a una línea en un producto existente y abierta en altas;
  se abre sola si el error está dentro (`CAMPOS_IDENTIDAD`, `identidadAlCargar`, `resumenIdentidad` en `utils/edicionProducto.ts`).
  La compactación vertical es `@media (max-height: 800px)`: en pantalla completa 1024×768 el viewport mide 768, no 740.
- **Código ya usado**: `productos:duenos-codigos` dice quién lo tiene. Solo si ese producto está **deshabilitado** se puede pasar al actual
  (`guardar` con `desvincularDe`, confirmado, en la misma transacción); de uno activo, nunca.
- `F10 Buscar` (`BuscadorModal`): texto + filtros sobre `productos:listar` (solo activos). `↑`/`↓`/`Enter` van por el bus de atajos
  (`atajos` del `Modal`), no por `onKeyDown` del input; las filas hacen `preventDefault` en `mousedown` para no robar el foco.
- **Códigos con otros ceros a la izquierda** (`src/utils/codigoSinCeros.ts`): solo si `codigo_barras = ?` no encuentra nada,
  `agregarPorCodigo` busca las formas del mismo código con otros ceros iniciales (escaneado solo dígitos y ≥ 6; ≥ 5 dígitos
  significativos; `IN` sobre el índice UNIQUE) entre productos activos. Una coincidencia abre `CodigoSimilarModal`; varias solo
  avisan. `productos:corregir-codigo` (`productos.editar`) reemplaza la forma truncada (lápida + fila nueva con la misma presentación,
  factor, precio y principal; las ventas conservan el `codigo_id` viejo) o, si la registrada es la completa, agrega la escaneada como código adicional. Los UPC-A ya venían sin el 0 en Eleventa: no es el ETL.
- `usarConfirmacion()` con `peligro: true` para acciones destructivas: el foco inicia en Cancelar y Enter no confirma solo.
- **Eliminar productos** (`eliminarVariante` / `eliminarFamilia` / `reactivar` en `repositories/productos.ts`, permiso `productos.editar`):
  sin ventas (`ticket_detalles`, `ticket_detalle_componentes`), kardex ni combos como componente se elimina con lápida (`eliminado = 1`, y la familia si queda vacía);
  con historial responde `requiere_desactivar` y solo desactiva con `forzarDesactivar`. El producto base queda activo solo si le queda una variante activa
  (`sincronizarActivoFamilia`, también al guardar). Las listas F3/F4 y `RapidoComun` ocultan inactivos salvo `FiltrosFamilias.mostrarInactivos`.
  Con `sql()`, no repetir `?1` con un solo valor: better-sqlite3 exige un valor por cada marcador.
- Permisos por rol (`ventas.cobrar`, `ventas.cancelar`, `inventario.ajustar`, `caja.movimientos`, …); devoluciones reutilizan `ventas.cancelar`.
- **Granel ≠ por peso** (`utils/cantidades.ts`): un producto a granel admite KG, LT o `PZA`. Con `PZA` abre la ventana de piezas
  (solo enteros) y se muestra como cualquier pieza. Para decidir decimales y unidad usar `esPorPeso(tipoVenta, unidadClave)`, nunca
  `tipoVenta === 'granel'` (eso solo decide que F1 pida la cantidad al agregar). Lo pesado va una línea por captura; las piezas (`PZA`)
  se suman en la misma línea, como cualquier pieza. `+`/`-` no abren ventana (`pasoDeTecla`: ±0.5 en lo pesado, ±1 en lo demás; llegar
  a cero quita la línea) y el valor exacto se captura con doble clic en `Cant.` o `INS` → Línea seleccionada. La ventana de peso tiene
  cantidad e importe (`calcularCapturaPeso`): desde el importe la cantidad lleva 6 decimales para cobrar exacto al centavo.
  La línea del ticket no guarda la unidad:
  las ventas por peso de un producto que pasó a `PZA` conservan su decimal y admiten devolución fraccionaria.
  Devoluciones: la pantalla usa 3 decimales y la línea puede tener 6, así que lo pedido que se ve igual que lo disponible es todo
  (`cantidadADevolver`); el resto se guarda sin pasar de la resta en flotante que compara `trg_devolucion_detalle_valida`.
- **La existencia nunca bloquea una venta** (a diferencia de Eleventa: en la tienda suele haber producto físico aunque el sistema
  marque 0). No añadir validaciones, `CHECK` ni confirmaciones por stock: cobrar puede dejar el saldo en negativo y las entradas y
  devoluciones suman sobre él. Solo hay indicadores discretos (`TicketTabla`, F10, `src/utils/existencia.ts`); el conteo físico de
  un ajuste nunca es negativo. En las listas F3/F4, `claseExistencia` pinta rojo lo negativo y ámbar solo con mínimo capturado
  (mismo criterio que el contador de bajo stock). En analítica `existencia = null` = combo o sin control de inventario.
- **Bajo stock** (`contarBajoStock` / `FiltrosFamilias.bajoStock`, misma condición SQL): variante y familia activas, controla inventario,
  no es paquete, `inventario_minimo > 0` y `inventario_actual <= inventario_minimo` (mínimo 0 = sin alerta). `BajoStockIndicador` en la barra
  (permiso `productos.ver`) abre F4 con `FILTROS_BAJO_STOCK` (existencia ascendente). Sin sondeo: recuenta con `productos:cambios` (main lo emite
  ~400 ms después de cobrar, cancelar, devolver, ajustar o guardar; ver `CAMBIAN_EXISTENCIAS` en `ipc/registro.ts`) y con `sync:datos-actualizados`.
- **% de ganancia en F3** (`utils/precioPorcentaje.ts`): por defecto sobre costo (`costo × (1 + %)`, convención de Eleventa), opcional margen
  (`costo ÷ (1 − %)`, % < 100). Se calcula sobre el precio neto del impuesto incluido (`tasaIncluidaBp`), igual que `v_detalle_totales`. El % no
  se guarda: se deriva de costo y venta; escribirlo solo cambia `venta` si el precio redondeado es distinto (no ensucia la ficha).
- **Proveedores por variante** (`producto_proveedores`, N:M ya sincronizada): `ProductoGuardarInput.proveedores` (ausente = no tocar) y
  `guardarProveedores` escribe solo la diferencia, con exactamente un principal; un vínculo nuevo toma el costo de la ficha como último costo.
  UI: fichas en F3 y `ProveedoresModal` (busca por nombre o teléfono; no hay RFC en el esquema).
- `cantidad_mayoreo = 0` significa mayoreo solo manual (F11). El artículo común usa un producto interno oculto (`__ARTICULO_COMUN__`).
- Después de tocar la UI, verificar en la app real (`electron . --remote-debugging-port=9333` con `POS_DB_PATH` temporal), no solo con typecheck.
