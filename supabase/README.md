# PePOS · Backend de sincronización (Fase 2)

Servidor de sincronización de varias cajas sobre **PostgreSQL / Supabase**. Es PostgreSQL estándar: las mismas migraciones sirven en
`pepos-staging`, `pepos-prod` o cualquier Postgres 15+ (en uno pelado crean solos los roles `anon`/`authenticated`/`service_role` y un `auth.jwt()`).

> **Estado:** solo servidor. Ni `electron/main` ni la UI se conectan todavía (Fases 3 y 4). Aquí quedan el esquema, la seguridad,
> las RPC, la purga B-12m y las pruebas.

```
supabase/
  migrations/
    0001_esquema_base.sql        tablas espejo de SQLite v5, existencias, sync_log, conflictos, alias, resúmenes
    0002_rls_y_seguridad.sql     RLS denegar-todo, helpers de JWT, cierre de privilegios
    0003_rpcs_sync.sql           sync_push · sync_pull · sync_estado_terminal · sync_uso_espacio · sync_resolver_conflicto
    0004_retencion_y_cron.sql    purgar_detalle_antiguo (B-12m) + pg_cron
    0005_vistas_reportes.sql     vistas v_web_* para la app web móvil
  tests/pruebas_utilidades.sql   pruebas_limpiar() — SOLO staging, no es migración
  env.staging.ejemplo            plantilla de .env.staging.local
scripts/test-supabase.mjs        pruebas de integración (local con PGlite o contra staging real)
```

## Cómo hablan las cajas con el servidor

Las cajas **no leen ni escriben tablas**: ninguna tabla tiene políticas ni privilegios para `anon`/`authenticated`. Solo llaman RPC
`SECURITY DEFINER` (`search_path = public, pg_temp`) con su JWT. La identidad de la caja sale **únicamente** de
`auth.jwt() -> 'app_metadata' ->> 'terminal_id'` (el administrador la fija; `user_metadata` lo edita el propio usuario y no se mira).
Sin ese dato válido (0‑8191) toda RPC responde `42501`. `anon` no tiene `EXECUTE` en nada.

| RPC | Quién | Qué hace |
|---|---|---|
| `sync_push(p_lote jsonb)` | caja, `service_role` | Sube hasta 200 eventos. Un conflicto o un error en un evento no tumba el lote. |
| `sync_pull(p_desde_seq, p_limite=500, p_incluir_propios=false)` | caja | Cambios con `servidor_seq > cursor`, paginados (máx. 500). |
| `sync_estado_terminal()` | caja | `max(id)` y contador por tabla de **esta** terminal + `now()` del servidor. |
| `sync_uso_espacio()` | caja | `db_bytes`, `limite_bytes` (500 MB), `porcentaje_usado`, `alerta_70`, filas aproximadas. |
| `sync_resolver_conflicto(p_id)` | caja | Marca un conflicto como atendido. |
| `purgar_detalle_antiguo(p_meses=12)` | solo `service_role` / cron | Purga B-12m. Ninguna caja puede borrar historial. |

### Formato del lote

```jsonc
{ "epoca": "a1b2c3…",            // sync_estado.epoca de la caja; si cambia el servidor lo anota (respaldo restaurado)
  "desfase_reloj_seg": 3,        // segundos que hay que SUMAR al reloj de la caja para obtener el del servidor
  "caja_id": 1, "serie": "A",    // opcionales: solo si el turno aún no llegó (resumen diario)
  "eventos": [ { "tabla": "tickets", "id": 1099511627777,
                 "base_version": 3,       // catálogo: la versión que la caja vio al editar
                 "alcance": "precios",    // solo productos: 'precios' | 'ficha' (por omisión 'ficha')
                 "datos": { /* columnas de la fila, como SELECT * de SQLite (0/1 o true/false) */ },
                 "hijos": { /* agregado, ver tabla */ } } ] }
```

`ajustes` usa `"clave"` en lugar de `"id"` (en SQLite la cola guarda el `rowid`; la Fase 4 lo traduce a la clave).

| `tabla` | `hijos` | Regla |
|---|---|---|
| `tickets` | `detalles[]` (cada uno con `impuestos[]`, `componentes[]`), `pagos[]` | Solo `cerrado`/`cancelado`. Propiedad de id. Hash. `UNIQUE(serie, folio)`. Llena los resúmenes. |
| `devoluciones` | `detalles[]` | Siempre se acepta; el exceso sobre lo vendido queda en `sync_conflictos`. |
| `turnos_caja` | — | Inserta al abrir; solo admite el cierre del mismo turno. |
| `movimientos_caja`, `abonos_clientes` | — | Inmutables. |
| `historial_inventario` | — | Kardex; suma a `existencias` o, con `conteo`, la recalcula. |
| `productos` | `codigos[]`, `impuestos[]`, `proveedores[]`, `componentes[]`, `promociones[]` | `alcance` `precios` o `ficha`. Los hijos reemplazan al conjunto (códigos: borrado lógico). |
| `marcas`, `departamentos`, `proveedores` | — | Nombre único normalizado → fusión con alias. |
| `productos_familia`, `clientes` | — | Último en llegar gana; `base_version` detecta la concurrencia. |
| `usuarios` | `permisos[]` | Último gana; `usuario` repetido → primero gana. |
| `ajustes` | — | Solo claves `negocio_*` (también `negocio.*`). `impresora_*`, `cajon_*` y lo demás → `error: ajuste_local`. |
| `roles`, `permisos`, `rol_permisos`, `unidades_medida`, `impuestos`, `cajas` | — | Referencia: solo carga inicial con `service_role`. |

Tipos de kardex (los reales de SQLite): `inventario_inicial`, `entrada_compra`, `venta`, `cancelacion_venta`, `devolucion`, `ajuste_manual`
(con `conteo` = conteo físico) y `merma`. Todos son deltas salvo `ajuste_manual` con `conteo`.

### Resultado por evento

`resultados[i] = { indice, tabla, id, resultado, codigo?, detalle?, servidor_seq?, version?, alias_id?, aviso? }`

| `resultado` | Significado |
|---|---|
| `ok` | Aplicado. Con `aviso` (`precio_concurrente`, `ficha_concurrente`, `edicion_concurrente`, `conteo_concurrente`) ganó el último y se anotó el conflicto. |
| `duplicado_ok` | Reintento del mismo evento (mismo `payload_hash`): no se aplicó dos veces. La caja puede sacarlo de su cola. |
| `conflicto` | No se aplicó como se mandó. `fusionado` (+`alias_id`: usar ese id), `nombre_duplicado`, `variante_duplicada`, `usuario_duplicado`. Está en `sync_conflictos`. |
| `error` | Rechazado: `id_de_otra_terminal`, `id_ajeno_inexistente`, `estado_invalido`, `folio_duplicado`, `fuera_de_retencion`, `ajuste_local`, `excepcion`… **`id_duplicado_hash_distinto` es crítico**: el id ya existe con otro contenido ⇒ la caja reutiliza ids (contador atrasado tras restaurar un respaldo). Detener su sincronización y recuperar contadores con `sync_estado_terminal()`. |

## Reglas de sincronización

- **`servidor_seq` sin huecos.** Un contador (`sync_secuencia`) se incrementa bajo `pg_advisory_xact_lock` dentro de la transacción de `sync_push`:
  si un evento se revierte (cada uno corre en su subtransacción) su número se libera, y el orden de confirmación coincide con el de los números,
  así que `sync_pull` nunca ve el 11 antes de que se confirme el 10. `sync_log` guarda un renglón por cambio; `sync_pull` entrega el **estado
  actual** de la fila (con su agregado) y salta los renglones superados por uno más nuevo. `ultimo_seq` cubre toda la página.
- **Propiedad de ids.** Eventos inmutables: `id >> 40 = terminal_id` del JWT (para el artículo común, `-1 >> 40 = -1`, que no es id de evento: es un `producto_id`).
  Catálogo y precios: cualquier terminal edita filas creadas por otra; **crear** una fila nueva sí exige que el id sea de la terminal.
  `service_role` no tiene esa restricción (carga inicial: `terminal_origen` en el lote).
- **Existencias.** `existencias(producto_id, cantidad)`; ninguna caja la sobrescribe. Existencia = último conteo + movimientos posteriores a él
  (de cualquier terminal). Un movimiento anterior al último conteo ya está en el conteo y no se vuelve a sumar; un conteo menos reciente que otro no cambia nada.
  «Posterior» = en la misma terminal manda el id; entre terminales, `creado_en + desfase_reloj`. Venta de otra terminal a ±10 min del conteo ⇒ `conteo_concurrente`.
- **Productos.** `precios` solo toca costo, venta, mayoreo y cantidad de mayoreo (`version_precios`); `ficha` solo la ficha y los hijos (`version_ficha`). Un `ficha`
  que llega con precios viejos **no** los pisa. Una variante que choca con `uq_productos_variante` devuelve `conflicto` y registra ambos ids. Un código de barras repetido: gana el
  primero y el perdedor queda con `eliminado = true` (la fila se conserva por si hay `ticket_detalles.codigo_id`). Una variante viva que apunta a una familia dada de baja la revive.
- **Resúmenes.** `resumen_ventas_dia` y `resumen_producto_dia` se actualizan en la misma transacción que acepta el ticket/devolución y **solo en la inserción real**: un reintento sale
  como `duplicado_ok` antes de llegar a ellos. La devolución se contabiliza en el día de la devolución.
- **Lo local no sube.** `ajustes` rechaza `impresora_*`, `cajon_*` y cualquier clave que no sea `negocio_*` (también con un `CHECK` en la tabla).

## Retención B-12m

`purgar_detalle_antiguo(12)` borra tickets (con líneas, impuestos, componentes y pagos), devoluciones y kardex de más de 12 meses **solo de los días que ya tienen resumen**
(los demás se omiten y se informan), en lotes de 2000. No toca catálogo, `existencias`, resúmenes, turnos, movimientos ni abonos, y no publica eventos. Además:
`sync_mantenimiento.seq_purgado_hasta` hace que un cursor anterior reciba `requiere_resincronizacion_catalogo: true`; `horizonte_purga` rechaza reintentos tardíos de días ya purgados
(`fuera_de_retencion`); `sync_maximos` evita que `sync_estado_terminal` retroceda; y se borran los conflictos resueltos de más de 90 días.

> **Carga inicial (Fase 3):** el historial de Eleventa anterior a 12 meses debe entrar como **resumen**, no como detalle, y todo antes de la primera purga.

`pg_cron` la programa los domingos 03:00 UTC (`select public.purgar_detalle_si_corresponde()`, que solo actúa el primer domingo del mes). Si la extensión no está
disponible, la migración 0004 lo avisa con `NOTICE` y la tarea se programa a mano (paso 6).

## Guía paso a paso

### 1 · Crear el proyecto
Supabase → *New project* → `pepos-staging` (repite con `pepos-prod` cuando toque). Región cercana, contraseña de base de datos fuerte (guárdala en tu gestor; **no va al repo**).

### 2 · Aplicar las migraciones
Cualquiera de las dos:
- **SQL Editor:** pega y ejecuta `0001` … `0005` **en orden**. Cada una termina sin errores (0004 puede imprimir un `NOTICE` si `pg_cron` no está activo).
- **CLI** (`npm i -g supabase`): `supabase login`, `supabase link --project-ref <ref>`, `supabase db push` (usa `supabase/migrations/`).

Después, **solo en staging**, ejecuta `supabase/tests/pruebas_utilidades.sql` (crea `pruebas_limpiar()`). No lo ejecutes en producción.

### 3 · Cerrar el registro
*Authentication → Sign In / Providers*: desactiva **Allow new users to sign up** y los inicios de sesión anónimos. Las cajas son cuentas que crea el administrador.
(Aunque alguien se registrara, sin `app_metadata.terminal_id` toda RPC le responde `42501`.)

### 4 · Crear los usuarios
*Authentication → Users → Add user → Create new user* (marca *Auto Confirm User*). Crea uno por caja y los de prueba; luego fija el `terminal_id` **en `app_metadata`** con el SQL Editor
(o con la API de administración usando la `service_role`):

```sql
-- una cuenta por caja física; terminal_id único (0, 1, 2…) y estable aunque cambie la PC
update auth.users set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"terminal_id": 0}'::jsonb where email = 'caja0@tu-dominio.example';
update auth.users set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"terminal_id": 1}'::jsonb where email = 'caja1@tu-dominio.example';

-- usuario de prueba SIN terminal (con user_metadata engañoso a propósito: debe seguir rechazado)
update auth.users set raw_user_meta_data = '{"terminal_id": 0}'::jsonb where email = 'sin-terminal@tu-dominio.example';

-- usuario de la app web móvil (dueño): ve las vistas v_web_*, no es una caja
update auth.users set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"rol_web": "dueno"}'::jsonb where email = 'dueno@tu-dominio.example';
```

El JWT se refresca al volver a iniciar sesión: un cambio de `app_metadata` no aplica a una sesión abierta.

### 5 · Variables de las pruebas
Copia `supabase/env.staging.ejemplo` a **`.env.staging.local`** (raíz del repo, ignorado por git) y llena `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
(Project Settings → API) y los correos/contraseñas del paso 4. La `service_role` solo la usa el script de pruebas desde **tu** máquina (lectura de verificación, purga y limpieza);
**jamás** va a una PC de caja ni al repo (`electron/main/configSync.ts` rechaza un `sync.json` que la contenga). Las PC de caja usan solo URL + `anon key` en `userData/sync.json`.

### 6 · pg_cron (purga mensual)
*Database → Extensions → pg_cron → Enable* y, si 0004 avisó que no pudo programarla:

```sql
select cron.schedule('pepos-purga-b12m', '0 3 * * 0', 'select public.purgar_detalle_si_corresponde()');
select * from cron.job;                       -- verificar
select * from cron.job_run_details order by start_time desc limit 5;
```
Sin `pg_cron`: programa `select public.purgar_detalle_si_corresponde();` cada domingo 03:00 con cualquier planificador, o corre `select public.purgar_detalle_antiguo(12);` a mano. El resultado de
la última corrida queda en `select * from sync_mantenimiento`.

### 7 · Correr las pruebas
```bash
npm run test:supabase:local   # Postgres real en WASM (PGlite): sin red ni credenciales; unos segundos
npm run test:supabase         # contra pepos-staging con JWTs reales de las terminales 0 y 1
```
Cubren: RLS (anon, sin terminal, vistas), propiedad de ids vs. edición global de catálogo, `precios` vs `ficha`, idempotencia y detector de respaldo viejo,
stock con pieza/granel/combo y conteo concurrente (con desfase de reloj), colisiones de marca/código/variante/familia/devolución, artículo común y ajustes locales,
paginación y ausencia de huecos en `servidor_seq`, `sync_estado_terminal`, `sync_uso_espacio` y la purga B-12m. Al terminar corren `pruebas_limpiar()`; con `--sin-limpieza`
se conservan los datos para inspeccionarlos (límpialos con `select pruebas_limpiar();` usando la `service_role`).

Las pruebas **purgan** detalle de más de 12 meses y borran datos marcados: úsalas solo contra una base de pruebas (el script exige `PEPOS_ENTORNO_PRUEBAS=staging`).
Si algo falla a medias: `select pruebas_limpiar();` deja `pepos-staging` limpio (el contador `servidor_seq` no retrocede; no importa).

### 8 · Producción
Repite los pasos 1‑4 y 6 en `pepos-prod`. **No** ejecutes `pruebas_utilidades.sql` ni las pruebas. Backups: el plan gratuito no incluye respaldos diarios automáticos; programa un `pg_dump` periódico
y revisa `sync_uso_espacio()` (`alerta_70`).

## Diferencias deliberadas con SQLite v5

| Tema | SQLite | Postgres | Por qué |
|---|---|---|---|
| Banderas (`activo`, `eliminado`, `es_principal`…) | `INTEGER 0/1` | `boolean` | Idioma de Postgres; `jsonb_populate_record` acepta 0/1 y `true/false`. `sync_pull` devuelve booleanos: la Fase 4 los pasa a 0/1. |
| Fechas de negocio | `TEXT 'YYYY-MM-DD HH:MM:SS'` local | `timestamp` sin zona (hora local de la tienda) | Las horas de "ventas por hora" salen tal cual las vio el mostrador. `recibido_en` es `timestamptz`. |
| `productos.inventario_actual` | existe | no existe (`existencias`) | La existencia se reconcilia en el servidor con deltas y conteos. |
| FK catálogo ↔ eventos | sí | no (referencias blandas) | Un evento no se rechaza porque su catálogo aún no llegó; la purga no choca con FK. Solo hay FK dentro de un agregado. |
| `uq_turno_abierto_por_caja` | único parcial | índice normal | Tras restaurar un respaldo un turno viejo puede seguir abierto en el servidor y no debe trabar la cola. |
| Nombres de marca/depto./proveedor | `UNIQUE` binario | único **normalizado** (minúsculas, espacios) | Dos cajas escriben «Coca-Cola» / «coca-cola ». |
| Cantidades `REAL` | punto flotante | `numeric(14,6)` | Granel exacto (0.375). |
| Triggers de inmutabilidad (kardex, tickets cerrados) | sí | no: solo se escribe por RPC (`payload_hash` + RLS) | Los eventos nunca se editan; un id repetido con otro contenido se detecta por hash. |

## Notas para las Fases 3 y 4 (hallazgos de esta fase)

1. **Cola de captura con alcance único.** `sync_pendiente.alcance` guarda `ficha` cuando se tocó la ficha **o** ficha y precios a la vez. `sync_push` con `alcance: 'ficha'` actualiza solo la ficha
   (nunca los precios de un producto ya existente, para no pisar el precio de otra caja). La Fase 4 debe mandar **dos eventos** (`ficha` y `precios`) cuando los precios cambiaron respecto a lo último que bajó el servidor, o bien ampliar la cola para que guarde ambos alcances.
2. **Ajustes:** la cola guarda `rowid`; el evento debe llevar la `clave`.
3. **Alias.** Si `sync_push` responde `conflicto/fusionado`, la caja reasigna sus referencias locales del id perdedor al `alias_id`; `sync_pull` también entrega las filas `sync_alias`.
4. **Reintentos.** `duplicado_ok` y `ok` sacan el evento de la cola; `error` con `id_duplicado_hash_distinto` detiene la sincronización de esa caja; `conflicto` se muestra al administrador (`conflictos_pendientes`).
5. **Carga inicial.** `service_role` puede llamar `sync_push` con `"terminal_origen": N` y crear ids de cualquier terminal e ids negativos del sistema (artículo común `-1`).
6. **Vistas web** (`v_web_*`) corren con los permisos de su dueño y filtran con `jwt_es_web()`; el asesor de Supabase las marcará como *security definer view* — es intencional (las tablas siguen cerradas por RLS).

## Fase 3 · carga inicial (seed) y subida

Solo **subida**: las cajas empujan a la nube; `sync_pull` y aplicar cambios remotos en SQLite son la Fase 4.

### Qué siembra `npm run sync:seed`

| Dato | Alcance |
|---|---|
| Catálogo y configuración (roles, permisos, usuarios, cajas, unidades, impuestos, marcas, departamentos, proveedores, familias, productos, códigos, clientes, promociones, combos) | completo |
| `ajustes` | solo `negocio_*` (nunca `impresora_*` / `cajon_*`) |
| `existencias` | de `productos.inventario_actual` real (`productos` sube sin esa columna) |
| `resumen_ventas_dia`, `resumen_producto_dia` | **todo el historial**, calculado desde SQLite (no pasa por `sync_push`) |
| Tickets cerrados/cancelados, líneas, impuestos, componentes, pagos, devoluciones, movimientos de caja, abonos, turnos, kardex | últimos N meses (12 por omisión) |

Con `payload_hash` calculado con la misma función que el worker (`electron/main/sync/hashPayload.ts`, réplica de `_hash()` del servidor; verificada contra Postgres en `tests/sync.test.ts`).
Comprobado en staging real: reenviar 150 tickets sembrados con `sync_push` responde `duplicado_ok` en los 150.

**`servidor_seq` queda `NULL` en lo sembrado:** no entra en `sync_log`, así que `sync_pull` no lo publica. Una caja secundaria nueva no lo recibe por la red: debe arrancar de una copia de `pos.db` de la caja
principal (la Fase 4 puede ofrecer una descarga inicial). Por la misma razón el seed se niega a correr si `sync_log` ya tiene actividad (pisaría los resúmenes de otras cajas); `--forzar` lo salta.

### Flujo recomendado

```
npm run sync:preparar-copia -- --origen <pos.db> --destino <copia_v5.db>     # copia migrada a v5; el original no se toca
npm run sync:seed -- --entorno staging --db <copia_v5.db> --dry-run          # filas, rango, total histórico, peso estimado (sin red)
npm run sync:seed -- --entorno staging --db <copia_v5.db>                    # siembra + verificación (cuadre al centavo, MB reales)
npm run sync:seed -- --entorno prod --db <copia_v5.db> --confirmar-prod      # produccion (.env.prod.local; confirmación interactiva si omites el flag)
# con PePOS CERRADO:
npm run sync:seed -- --marcar-baseline <copia_v5.db.seed-baseline.json> --db <pos.db> --confirmar
```

- `--db` se abre **solo lectura** y exige esquema v5. Nunca migres la base real solo para sembrar.
- `--marcar-baseline` alinea `sync_pendiente` de la base real: quita lo que sigue idéntico a lo sembrado y conserva lo cambiado o creado después de la copia (hace un `VACUUM INTO` previo).
- `npm run sync:seed -- --limpiar-staging --entorno staging` vacía `pepos-staging` (exige `PEPOS_ENTORNO_PRUEBAS=staging`; nunca existe para prod).
- Plantillas: `supabase/env.staging.ejemplo` y `supabase/env.prod.ejemplo` → `.env.staging.local` / `.env.prod.local` (ignorados por git). La `service_role` solo la lee el script, en la PC del administrador.

### Medición real (staging, copia de `pos_eleventa.db`)

94,201 tickets históricos, 51,600 de los últimos 12 meses: **98.7 MB de 500 MB (19.7 %)**, frente a 149.2 MB estimados (el factor de la estimación se recalibró a 1.1).
Cuadre al centavo: **$5,896,955.47**. Siembra: ~2 min.

## Fase 4 · bajada (`sync_pull`), convergencia entre cajas y recuperación

Las cajas ahora **suben y bajan**. El motor (`electron/main/sync/`) corre un ciclo `verificar estado → (recuperar) → subir → bajar` con *single-flight*
(un solo ciclo a la vez; «Sincronizar ahora» espera al que va y luego corre el suyo). Se dispara al abrir, al reconectar, a los 3‑5 s de un cambio local,
y por sondeo cada 30‑45 s con actividad reciente o 120 s en reposo. Un fallo de red nunca bloquea una venta.

### Cómo se aplica una página (`aplicarPull.ts`)

- Páginas de ≤ 200 eventos, 15 s de tiempo límite, cediendo el hilo (`setImmediate`) entre páginas para no congelar la UI en el Core 2 Duo.
- **Una transacción por página** que incluye el avance del cursor (`sync_estado.ultimo_seq`). Si algo falla, **todo** se revierte, el cursor no avanza y el
  error queda visible (conflicto `error:pull_pagina`; se resuelve solo cuando una página posterior se aplica bien).
- `sync_estado.aplicando = 1` mientras se aplica: los `trg_sync_*` no re‑encolan lo que acaba de bajar (anti‑eco). El esquema **v6** añade esa misma guarda
  a los triggers de integridad (turno abierto, ticket no editable, devolución válida): con ellos activos no se podría aplicar un ticket de otra caja cuyo turno ya cerró.
- Claves foráneas apagadas durante la página (un padre puede llegar en la siguiente) y orden de aplicación por dependencia. Idempotente: reaplicar una página no duplica nada.
- Se ignoran los eventos de origen propio (salvo `modificado_servidor`, `existencias` y `sync_alias`, y en recuperación). Nunca se tocan `impresora_*`, `cajon_*` (solo `negocio_*`
  de `ajustes`), `terminal.json`, `sync.json` ni los tokens.
- Un `UNIQUE` chocado en tablas toleradas (p. ej. dos tickets con el mismo `serie+folio`) no tumba la página: se anota `pull_choque_local` y sigue el resto.
- **Edición local pendiente no se pisa:** si la fila local sigue en `sync_pendiente` (`ficha` protege toda la fila; `precios` conserva los precios locales) se registra `pull_edicion_local_pendiente`
  con texto legible y, al subir, gana la edición local (versión monotónica en la nube).

### Existencias: convergencia exacta

`productos.inventario_actual` local = **foto de la nube (`existencias`) + movimientos de kardex propios aún sin subir**. Un conteo físico propio pendiente manda
(conteo + movimientos posteriores). El kardex remoto se inserta en el historial local **sin** tocar la existencia (ya viene en la foto). El `pull` solo corre con la cola
vacía, así que un ACK perdido no cuenta doble. Ejemplo comprobado: A tiene 23, vende 2 sin red (21), B vende 3 → A baja 3 → **18** y al subir ambas coinciden.
La existencia sigue sin bloquear ventas: dos cajas offline pueden dejarla en negativo (−5 con 2+3 sobre 0), y todas convergen en el mismo número.

### Turnos y cajas

Cada caja tiene su `caja_id` y su turno abierto (`uq_turno_abierto_por_caja`). Los turnos de otras cajas llegan como filas de referencia (con su fila en `cajas`);
`resumenTurno`/cortes solo suman tickets, pagos y movimientos del `turno_id` propio, así que **los cortes no se mezclan**. El cierre de un turno remoto también baja.

### Recuperación tras restaurar un respaldo viejo

`sync_estado_terminal` devuelve el contador máximo y la **época** que la nube vio de esta terminal.

1. Se adelantan los `sync_contadores` locales al máximo de la nube (**nunca retroceden**): la siguiente venta no repite `id` ni `folio`.
2. Si la época de la nube ≠ la local (restaurar la rota con `rotarEpocaEnArchivo`) el ciclo entra en *recuperación*: baja con `p_incluir_propios = true` **desde el cursor local**,
   inserta lo propio que falta (tickets, kardex…) y quita de la cola solo el kardex pendiente idéntico al de la nube; lo demás se deja para que el servidor decida por hash.
3. Un `sync_push` vacío registra la época nueva en `sync_terminales` y el siguiente ciclo ya no recupera.
4. La UI muestra un aviso informativo («se adelantaron los folios: el siguiente será A‑116…») con «Entendido».

Si `terminal_id` de la respuesta no coincide con el de `terminal.json`, la sincronización **se bloquea** (identidad cruzada) y no se sube ni baja nada.

Casos límite conocidos: (a) una venta hecha tras restaurar y **antes** del primer ciclo de recuperación puede chocar de folio (queda como `pull_choque_local`, sin pérdida; el ciclo corre al abrir, así que la ventana es de segundos);
(b) un kardex anterior al último conteo físico de la nube no cambia la existencia, pero sí entra al historial.

### Cajas secundarias

Lo sembrado tiene `servidor_seq NULL` y **no está en `sync_log`**: una caja nueva no lo recibe por `sync_pull`. Por eso se arranca de una copia de la base de la caja 0:
`npm run sync:preparar-caja -- --origen <pos.db> --destino-dir <carpeta> --terminal 1 --serie B [--caja-id 2]` (origen en solo lectura, `VACUUM INTO`, exige esquema ≥ 5, limpia cola, conflictos
y contadores, borra tickets abiertos, escribe **solo** `terminal.json` y deja el cursor en **0**: es lo más seguro porque lo bajado es idempotente y el primer `pull` con cursor 0 trae además las tablas de referencia).
Pasos completos en [`docs/despliegue-multicaja.md`](../docs/despliegue-multicaja.md).
