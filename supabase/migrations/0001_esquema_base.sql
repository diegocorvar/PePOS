-- =====================================================================
-- 0001_esquema_base.sql  |  PePOS · servidor de sincronizacion (Fase 2)  |  PostgreSQL 15+ (Supabase)
--
-- Espejo del esquema SQLite v5 (electron/db/schema.sql). Reglas de traduccion:
--   * ids y dinero (centavos)  -> bigint          * cantidades / granel / existencias -> numeric(14,6)
--   * tasas de impuesto        -> integer (puntos base)
--   * banderas 0/1 de SQLite   -> boolean (jsonb_populate_record acepta 0/1 y true/false)
--   * fechas de negocio        -> timestamp SIN zona = hora local de la tienda, tal como la guarda SQLite
--     ('YYYY-MM-DD HH:MM:SS'). Asi "ventas por hora" sale con la hora real del mostrador; todas las cajas
--     comparten zona. `recibido_en` (timestamptz) es la hora del servidor y solo sirve para auditoria.
--   * `inventario_actual` NO existe en `productos`: la existencia del servidor vive en `existencias`.
--   * Los ids los asigna cada terminal (terminal_id * 2^40 + n): ninguna columna id es serial.
--
-- Diferencias deliberadas con SQLite (todas documentadas en supabase/README.md):
--   * Sin llaves foraneas entre catalogo y eventos (producto_id, cliente_id, usuario_id, ...): son referencias
--     blandas. Un evento nunca debe rechazarse porque su catalogo aun no haya llegado, y la purga B-12m borra
--     detalle sin tocar catalogo. Solo hay FK dentro de un mismo agregado (ticket -> lineas -> impuestos).
--   * `uq_turno_abierto_por_caja` es un indice normal: tras restaurar un respaldo un turno viejo pudo quedar
--     abierto en el servidor y no debe trabar la cola de la caja (la regla se hace cumplir en la caja).
--   * Nombres unicos de marcas/departamentos/proveedores se comparan normalizados (minusculas, espacios).
--
-- Toda escritura entra por sync_push (0003). Cada fila raiz lleva `servidor_seq` (ultimo cambio) y
-- `sync_log` guarda un renglon por cambio (sin huecos, ver _siguiente_seq).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Catalogos de referencia (se cargan una vez con service_role; no los edita ninguna caja)
-- ---------------------------------------------------------------------
create table if not exists roles (
    id      bigint primary key,
    nombre  text not null unique
);

create table if not exists permisos (
    id           bigint primary key,
    clave        text not null unique,
    descripcion  text
);

create table if not exists rol_permisos (
    rol_id      bigint not null references roles(id)    on delete cascade,
    permiso_id  bigint not null references permisos(id) on delete cascade,
    primary key (rol_id, permiso_id)
);

create table if not exists unidades_medida (
    id                bigint primary key,
    clave             text    not null unique,
    nombre            text    not null,
    permite_decimales boolean not null default false
);

create table if not exists impuestos (
    id                  bigint  primary key,
    nombre              text    not null unique,
    tasa_bp             integer not null check (tasa_bp between 0 and 10000),
    incluido_en_precio  boolean not null default true,
    activo              boolean not null default true
);

create table if not exists cajas (
    id         bigint  primary key,
    nombre     text    not null unique,
    nombre_pc  text    unique,
    activo     boolean not null default true
);

-- ---------------------------------------------------------------------
-- 2. Catalogo editable por todas las cajas (version + servidor_seq + lapida)
--    `version` sube con cada cambio aceptado; la caja manda `base_version` para que el servidor detecte
--    ediciones concurrentes (gana el ultimo en llegar y se anota en sync_conflictos).
-- ---------------------------------------------------------------------
create table if not exists usuarios (
    id               bigint  primary key,
    nombre_completo  text    not null,
    usuario          text    not null unique,
    password_hash    text    not null,           -- solo viaja por sync_pull; ninguna vista web lo expone
    telefono         text,
    correo           text,
    rol_id           bigint  not null,
    activo           boolean not null default true,
    creado_en        timestamp not null default (now() at time zone 'utc'),
    version          integer not null default 1,
    servidor_seq     bigint,
    recibido_en      timestamptz not null default now(),
    origen_terminal  integer
);

create table if not exists usuario_permisos (
    usuario_id  bigint  not null references usuarios(id) on delete cascade,
    permiso_id  bigint  not null,
    otorgado    boolean not null default true,
    primary key (usuario_id, permiso_id)
);

create table if not exists departamentos (
    id               bigint  primary key,
    nombre           text    not null,
    activo           boolean not null default true,
    eliminado        boolean not null default false,
    version          integer not null default 1,
    servidor_seq     bigint,
    recibido_en      timestamptz not null default now(),
    origen_terminal  integer
);
create unique index if not exists uq_departamentos_nombre
    on departamentos ((lower(regexp_replace(btrim(nombre), '\s+', ' ', 'g')))) where not eliminado;

create table if not exists marcas (
    id               bigint  primary key,
    nombre           text    not null,
    activo           boolean not null default true,
    eliminado        boolean not null default false,
    version          integer not null default 1,
    servidor_seq     bigint,
    recibido_en      timestamptz not null default now(),
    origen_terminal  integer
);
create unique index if not exists uq_marcas_nombre
    on marcas ((lower(regexp_replace(btrim(nombre), '\s+', ' ', 'g')))) where not eliminado;

create table if not exists proveedores (
    id               bigint  primary key,
    nombre           text    not null,
    direccion        text,
    telefono         text,
    activo           boolean not null default true,
    eliminado        boolean not null default false,
    version          integer not null default 1,
    servidor_seq     bigint,
    recibido_en      timestamptz not null default now(),
    origen_terminal  integer
);
create unique index if not exists uq_proveedores_nombre
    on proveedores ((lower(regexp_replace(btrim(nombre), '\s+', ' ', 'g')))) where not eliminado;

create table if not exists productos_familia (
    id                   bigint  primary key,
    nombre               text    not null,
    marca_id             bigint,
    departamento_id      bigint,
    tipo_venta           text    not null default 'unidad' check (tipo_venta in ('unidad','granel','paquete')),
    unidad_medida_id     bigint  not null,
    controla_inventario  boolean not null default true,
    activo               boolean not null default true,
    creado_en            timestamp not null default (now() at time zone 'utc'),
    eliminado            boolean not null default false,
    version              integer not null default 1,
    servidor_seq         bigint,
    recibido_en          timestamptz not null default now(),
    origen_terminal      integer
);
create index if not exists idx_familia_nombre       on productos_familia (lower(nombre));
create index if not exists idx_familia_departamento on productos_familia (departamento_id);
create index if not exists idx_familia_marca        on productos_familia (marca_id);

-- Variante (SKU). Sin `inventario_actual`: ver `existencias`. Dos versiones porque precios y ficha se
-- editan por separado (alcance 'precios' vs 'ficha') y no deben pisarse entre cajas.
create table if not exists productos (
    id                       bigint  primary key,
    familia_id               bigint  not null,
    presentacion_cantidad    numeric(14,6) check (presentacion_cantidad is null or presentacion_cantidad > 0),
    presentacion_unidad      text,
    presentacion             text,
    sabor                    text,
    precio_costo_centavos    bigint  not null default 0 check (precio_costo_centavos   >= 0),
    precio_venta_centavos    bigint  not null default 0 check (precio_venta_centavos   >= 0),
    precio_mayoreo_centavos  bigint  not null default 0 check (precio_mayoreo_centavos >= 0),
    cantidad_mayoreo         numeric(14,6) not null default 0 check (cantidad_mayoreo >= 0),
    inventario_minimo        numeric(14,6) not null default 0 check (inventario_minimo >= 0),
    inventario_maximo        numeric(14,6) not null default 0 check (inventario_maximo >= 0),
    es_acceso_rapido         boolean not null default false,
    activo                   boolean not null default true,
    actualizado_en           timestamp not null default (now() at time zone 'utc'),
    eliminado                boolean not null default false,
    version_precios          integer not null default 1,
    version_ficha            integer not null default 1,
    servidor_seq             bigint,
    recibido_en              timestamptz not null default now(),
    origen_terminal          integer,
    check (inventario_maximo = 0 or inventario_maximo >= inventario_minimo)
);
create unique index if not exists uq_productos_variante
    on productos (familia_id, coalesce(lower(presentacion), ''), coalesce(lower(sabor), '')) where not eliminado;
create index if not exists idx_productos_familia on productos (familia_id);
create index if not exists idx_productos_rapido  on productos (es_acceso_rapido) where es_acceso_rapido;

create table if not exists producto_codigos (
    id                        bigint  primary key,
    producto_id               bigint  not null references productos(id) on delete cascade,
    codigo_barras             text    not null,
    descripcion_presentacion  text,
    factor_conversion         numeric(14,6) not null default 1 check (factor_conversion > 0),
    precio_venta_centavos     bigint  check (precio_venta_centavos >= 0),
    es_principal              boolean not null default false,
    eliminado                 boolean not null default false
);
create unique index if not exists uq_codigo_barras on producto_codigos (codigo_barras) where not eliminado;
create unique index if not exists uq_producto_codigo_principal on producto_codigos (producto_id) where es_principal and not eliminado;
create index if not exists idx_codigos_producto on producto_codigos (producto_id);

create table if not exists producto_proveedores (
    producto_id            bigint  not null references productos(id) on delete cascade,
    proveedor_id           bigint  not null,
    codigo_sku_proveedor   text,
    ultimo_costo_centavos  bigint  not null default 0 check (ultimo_costo_centavos >= 0),
    es_principal           boolean not null default false,
    actualizado_en         timestamp not null default (now() at time zone 'utc'),
    primary key (producto_id, proveedor_id)
);
create unique index if not exists uq_producto_proveedor_principal on producto_proveedores (producto_id) where es_principal;
create index if not exists idx_producto_proveedores_proveedor on producto_proveedores (proveedor_id);

create table if not exists producto_impuestos (
    producto_id  bigint not null references productos(id) on delete cascade,
    impuesto_id  bigint not null,
    primary key (producto_id, impuesto_id)
);

create table if not exists producto_componentes (
    paquete_id     bigint not null references productos(id) on delete cascade,
    componente_id  bigint not null,
    cantidad       numeric(14,6) not null check (cantidad > 0),
    primary key (paquete_id, componente_id),
    check (paquete_id <> componente_id)
);
create index if not exists idx_componentes_componente on producto_componentes (componente_id);

create table if not exists promociones_cantidad (
    id                        bigint  primary key,
    nombre                    text,
    producto_id               bigint  not null references productos(id) on delete cascade,
    cantidad_desde            numeric(14,6) not null check (cantidad_desde > 0),
    cantidad_hasta            numeric(14,6),
    precio_unitario_centavos  bigint  not null check (precio_unitario_centavos >= 0),
    activa                    boolean not null default true,
    unique (producto_id, cantidad_desde),
    check (cantidad_hasta is null or cantidad_hasta >= cantidad_desde)
);

create table if not exists clientes (
    id                       bigint  primary key,
    folio_legacy             bigint,
    nombre                   text    not null,
    direccion                text,
    telefono                 text,
    saldo_inicial_centavos   bigint  not null default 0,
    limite_credito_centavos  bigint  not null default 0 check (limite_credito_centavos >= 0),
    activo                   boolean not null default true,
    version                  integer not null default 1,
    servidor_seq             bigint,
    recibido_en              timestamptz not null default now(),
    origen_terminal          integer
);
create index if not exists idx_clientes_nombre on clientes (lower(nombre));

-- Solo claves globales del negocio (`negocio_*`). Lo local de cada PC (impresora_*, cajon_*) nunca llega aqui.
create table if not exists ajustes (
    clave            text primary key check (clave ~ '^negocio[_.][A-Za-z0-9_.]+$'),
    valor            text not null,
    version          integer not null default 1,
    servidor_seq     bigint,
    recibido_en      timestamptz not null default now(),
    origen_terminal  integer
);

-- ---------------------------------------------------------------------
-- 3. Eventos inmutables (una terminal los emite y nadie los edita). `payload_hash` = sha256 del contenido
--    canonico: reenviar el mismo id con el mismo hash es un reintento; con otro hash, un contador atrasado.
-- ---------------------------------------------------------------------
create table if not exists turnos_caja (
    id                         bigint  primary key,
    caja_id                    bigint  not null,
    usuario_apertura_id        bigint  not null,
    usuario_cierre_id          bigint,
    fondo_inicial_centavos     bigint  not null default 0 check (fondo_inicial_centavos >= 0),
    efectivo_contado_centavos  bigint  check (efectivo_contado_centavos >= 0),
    abierto_en                 timestamp not null default (now() at time zone 'utc'),
    cerrado_en                 timestamp,
    estado                     text    not null default 'abierto' check (estado in ('abierto','cerrado')),
    payload_hash               text    not null,      -- hash de la APERTURA (lo inmutable); el cierre se compara aparte
    servidor_seq               bigint,
    recibido_en                timestamptz not null default now(),
    origen_terminal            integer,
    check ((estado = 'abierto' and cerrado_en is null and usuario_cierre_id is null and efectivo_contado_centavos is null)
        or (estado = 'cerrado' and cerrado_en is not null))
);
create index if not exists idx_turnos_caja on turnos_caja (caja_id, abierto_en);
create index if not exists idx_turnos_abierto_caja on turnos_caja (caja_id) where estado = 'abierto';

create table if not exists movimientos_caja (
    id               bigint  primary key,
    turno_id         bigint  not null,
    usuario_id       bigint  not null,
    tipo             text    not null check (tipo in ('entrada','salida','pago_proveedor')),
    proveedor_id     bigint,
    monto_centavos   bigint  not null check (monto_centavos > 0),
    concepto         text    not null,
    creado_en        timestamp not null default (now() at time zone 'utc'),
    payload_hash     text    not null,
    servidor_seq     bigint,
    recibido_en      timestamptz not null default now(),
    origen_terminal  integer,
    check (tipo = 'pago_proveedor' or proveedor_id is null)
);
create index if not exists idx_movs_turno on movimientos_caja (turno_id);

create table if not exists abonos_clientes (
    id               bigint  primary key,
    cliente_id       bigint  not null,
    turno_id         bigint,
    usuario_id       bigint  not null,
    monto_centavos   bigint  not null check (monto_centavos > 0),
    metodo_pago      text    not null default 'efectivo' check (metodo_pago in ('efectivo','tarjeta','transferencia')),
    notas            text,
    creado_en        timestamp not null default (now() at time zone 'utc'),
    payload_hash     text    not null,
    servidor_seq     bigint,
    recibido_en      timestamptz not null default now(),
    origen_terminal  integer
);
create index if not exists idx_abonos_cliente on abonos_clientes (cliente_id, creado_en);
create index if not exists idx_abonos_turno   on abonos_clientes (turno_id);

create table if not exists tickets (
    id                  bigint  primary key,
    folio               bigint,
    serie               text    not null default 'A',
    turno_id            bigint  not null,
    cajero_id           bigint  not null,
    cliente_id          bigint,
    alias_espera        text,
    estado              text    not null default 'cerrado' check (estado in ('cerrado','cancelado')),  -- 'abierto' jamas llega
    creado_en           timestamp not null default (now() at time zone 'utc'),
    cerrado_en          timestamp,
    cancelado_en        timestamp,
    cancelado_por_id    bigint,
    motivo_cancelacion  text,
    notas               text,
    payload_hash        text    not null,
    servidor_seq        bigint,
    recibido_en         timestamptz not null default now(),
    origen_terminal     integer,
    check ((estado = 'cerrado'   and folio is not null and cerrado_en is not null)
        or (estado = 'cancelado' and cancelado_en is not null)),
    unique (serie, folio)
);
create index if not exists idx_tickets_turno   on tickets (turno_id, estado);
create index if not exists idx_tickets_cliente on tickets (cliente_id) where cliente_id is not null;
create index if not exists idx_tickets_creado  on tickets (creado_en);
create index if not exists idx_tickets_cerrado on tickets (cerrado_en) where cerrado_en is not null;

create table if not exists ticket_detalles (
    id                        bigint  primary key,
    ticket_id                 bigint  not null references tickets(id) on delete cascade,
    producto_id               bigint  not null,           -- -1 = articulo comun
    codigo_id                 bigint,
    promocion_id              bigint,
    descripcion_snapshot      text    not null,
    cantidad                  numeric(14,6) not null check (cantidad > 0),
    precio_costo_centavos     bigint  not null check (precio_costo_centavos    >= 0),
    precio_unitario_centavos  bigint  not null check (precio_unitario_centavos >= 0),
    descuento_centavos        bigint  not null default 0 check (descuento_centavos >= 0),
    tipo_precio_aplicado      text    not null default 'normal' check (tipo_precio_aplicado in ('normal','mayoreo','promocion','manual'))
);
create index if not exists idx_detalles_ticket   on ticket_detalles (ticket_id);
create index if not exists idx_detalles_producto on ticket_detalles (producto_id);

create table if not exists ticket_detalle_impuestos (
    ticket_detalle_id   bigint  not null references ticket_detalles(id) on delete cascade,
    impuesto_id         bigint  not null,
    tasa_bp             integer not null check (tasa_bp between 0 and 10000),
    incluido_en_precio  boolean not null,
    primary key (ticket_detalle_id, impuesto_id)
);

create table if not exists ticket_detalle_componentes (
    ticket_detalle_id     bigint not null references ticket_detalles(id) on delete cascade,
    producto_id           bigint not null,
    cantidad_por_paquete  numeric(14,6) not null check (cantidad_por_paquete > 0),
    primary key (ticket_detalle_id, producto_id)
);

create table if not exists ticket_pagos (
    id                       bigint  primary key,
    ticket_id                bigint  not null references tickets(id) on delete cascade,
    metodo                   text    not null check (metodo in ('efectivo','tarjeta','transferencia','vales','credito')),
    monto_centavos           bigint  not null check (monto_centavos > 0),
    monto_recibido_centavos  bigint,
    referencia               text,
    check ((metodo = 'efectivo' and (monto_recibido_centavos is null or monto_recibido_centavos >= monto_centavos))
        or (metodo <> 'efectivo' and monto_recibido_centavos is null))
);
create index if not exists idx_pagos_ticket on ticket_pagos (ticket_id);

create table if not exists devoluciones (
    id                bigint  primary key,
    ticket_id         bigint  not null,                   -- referencia blanda: la purga B-12m puede haber borrado el ticket
    turno_id          bigint  not null,
    usuario_id        bigint  not null,
    metodo_reembolso  text    not null check (metodo_reembolso in ('efectivo','tarjeta','transferencia','credito')),
    motivo            text,
    creado_en         timestamp not null default (now() at time zone 'utc'),
    payload_hash      text    not null,
    servidor_seq      bigint,
    recibido_en       timestamptz not null default now(),
    origen_terminal   integer
);
create index if not exists idx_devoluciones_ticket on devoluciones (ticket_id);
create index if not exists idx_devoluciones_turno  on devoluciones (turno_id);
create index if not exists idx_devoluciones_creado on devoluciones (creado_en);

create table if not exists devolucion_detalles (
    id                        bigint  primary key,
    devolucion_id             bigint  not null references devoluciones(id) on delete cascade,
    ticket_detalle_id         bigint  not null,
    cantidad                  numeric(14,6) not null check (cantidad > 0),
    monto_reembolso_centavos  bigint  not null check (monto_reembolso_centavos >= 0),
    unique (devolucion_id, ticket_detalle_id)
);
create index if not exists idx_dev_detalles_detalle on devolucion_detalles (ticket_detalle_id);

-- Kardex. `creado_en_corregido` = creado_en + desfase del reloj de la caja (lo manda cada lote): es la linea de
-- tiempo comun para decidir que movimientos fueron posteriores a un conteo fisico.
create table if not exists historial_inventario (
    id                   bigint  primary key,
    producto_id          bigint  not null,
    usuario_id           bigint  not null,
    tipo_movimiento      text    not null check (tipo_movimiento in
                         ('inventario_inicial','entrada_compra','venta','cancelacion_venta','devolucion','ajuste_manual','merma')),
    cantidad             numeric(14,6) not null check (cantidad <> 0),
    stock_resultante     numeric(14,6) not null,
    ticket_id            bigint,
    devolucion_id        bigint,
    nota                 text,
    creado_en            timestamp not null default (now() at time zone 'utc'),
    conteo               numeric(14,6),
    creado_en_corregido  timestamp not null,
    payload_hash         text    not null,
    servidor_seq         bigint,
    recibido_en          timestamptz not null default now(),
    origen_terminal      integer
);
create index if not exists idx_kardex_producto on historial_inventario (producto_id, creado_en_corregido);
create index if not exists idx_kardex_conteo   on historial_inventario (producto_id, creado_en_corregido) where conteo is not null;
create index if not exists idx_kardex_creado   on historial_inventario (creado_en);

-- Existencia vigente por producto (derivada del kardex y de los conteos; ninguna caja la sobrescribe)
create table if not exists existencias (
    producto_id    bigint primary key,
    cantidad       numeric(14,6) not null default 0,
    actualizado_en timestamptz   not null default now(),
    servidor_seq   bigint
);

-- ---------------------------------------------------------------------
-- 4. Sincronizacion: secuencia global, bitacora de cambios, conflictos, alias, terminales, mantenimiento
-- ---------------------------------------------------------------------
-- Contador de servidor_seq. Se incrementa SIEMPRE bajo pg_advisory_xact_lock y dentro de la transaccion que
-- publica el cambio: si se revierte, el numero se libera (a diferencia de una SEQUENCE) y el commit sigue el
-- orden de los numeros, asi sync_pull nunca ve el 11 antes de que el 10 se confirme.
create table if not exists sync_secuencia (
    id      smallint primary key check (id = 1),
    ultimo  bigint not null default 0
);
insert into sync_secuencia (id, ultimo) values (1, 0) on conflict (id) do nothing;

-- Un renglon por cambio publicado (no se edita). `llave` = id o clave de la fila raiz. sync_pull entrega el
-- estado ACTUAL de la fila, asi que entre dos renglones de la misma fila solo cuenta el ultimo.
create table if not exists sync_log (
    servidor_seq         bigint  primary key,
    tabla                text    not null,
    fila_id              bigint,
    clave                text,
    llave                text    not null,
    origen_terminal      integer not null,
    modificado_servidor  boolean not null default false,   -- el servidor cambio la fila (fusion, LWW, familia revivida...)
    recibido_en          timestamptz not null default now()
);
create index if not exists idx_sync_log_llave on sync_log (tabla, llave, servidor_seq desc);

create table if not exists sync_conflictos (
    id               bigint generated always as identity primary key,
    tabla            text    not null,
    fila_id          bigint,
    tipo             text    not null,
    detalle          text,
    creado_en        timestamptz not null default now(),
    resuelto         boolean not null default false,
    origen_terminal  integer,
    datos            jsonb
);
create index if not exists idx_sync_conflictos_pendientes on sync_conflictos (id) where not resuelto;
create index if not exists idx_sync_conflictos_resueltos  on sync_conflictos (creado_en) where resuelto;

-- Un id que se fusiono hacia otro (misma marca creada en dos cajas): la caja perdedora reasigna sus referencias.
create table if not exists sync_alias (
    id              bigint generated always as identity primary key,
    tabla           text   not null,
    alias_id        bigint not null,
    canonico_id     bigint not null,
    creado_en       timestamptz not null default now(),
    servidor_seq    bigint,
    unique (tabla, alias_id)
);

-- Ultima epoca y reloj conocidos de cada terminal (la epoca cambia al restaurar un respaldo)
create table if not exists sync_terminales (
    terminal_id        integer primary key,
    epoca              text,
    desfase_reloj_seg  integer not null default 0,
    primer_contacto    timestamptz not null default now(),
    ultimo_contacto    timestamptz not null default now()
);

-- Mayor id ya purgado por terminal/tabla: sync_estado_terminal no puede retroceder por una purga
create table if not exists sync_maximos (
    terminal_id  integer not null,
    tabla        text    not null,
    maximo       bigint  not null,
    primary key (terminal_id, tabla)
);

create table if not exists sync_mantenimiento (
    id                   smallint primary key check (id = 1),
    ultima_purga         timestamptz,
    ultimo_resultado     jsonb,
    seq_purgado_hasta    bigint not null default 0,   -- clientes con cursor anterior deben resincronizar el catalogo
    horizonte_purga      date                          -- tickets/devoluciones anteriores a esta fecha ya no se aceptan
);
insert into sync_mantenimiento (id) values (1) on conflict (id) do nothing;

-- ---------------------------------------------------------------------
-- 5. Resumenes permanentes (Escenario B-12m): sobreviven a la purga del detalle
-- ---------------------------------------------------------------------
create table if not exists resumen_ventas_dia (
    fecha                   date    not null,
    caja_id                 bigint  not null,
    serie                   text    not null,
    num_tickets             integer not null default 0,
    num_cancelados          integer not null default 0,
    total_centavos          bigint  not null default 0,
    descuentos_centavos     bigint  not null default 0,
    devoluciones_centavos   bigint  not null default 0,
    efectivo_centavos       bigint  not null default 0,
    tarjeta_centavos        bigint  not null default 0,
    transferencia_centavos  bigint  not null default 0,
    credito_centavos        bigint  not null default 0,
    vales_centavos          bigint  not null default 0,
    primary key (fecha, caja_id, serie)
);

create table if not exists resumen_producto_dia (
    fecha              date    not null,
    producto_id        bigint  not null,
    cantidad           numeric(14,6) not null default 0,
    importe_centavos   bigint  not null default 0,
    costo_centavos     bigint  not null default 0,
    num_devueltos      numeric(14,6) not null default 0,   -- cantidad devuelta (unidades base)
    devuelto_centavos  bigint  not null default 0,
    primary key (fecha, producto_id)
);
create index if not exists idx_resumen_producto on resumen_producto_dia (producto_id, fecha);

-- ---------------------------------------------------------------------
-- 6. Vistas internas de totales (port de v_detalle_* de SQLite). Solo las usan las funciones del servidor.
--    round() sobre numeric redondea "mitad lejos de cero", igual que ROUND de SQLite.
-- ---------------------------------------------------------------------
create or replace view v_detalle_importes as
select d.id as ticket_detalle_id, d.ticket_id, d.producto_id, d.cantidad,
       round(d.cantidad * d.precio_unitario_centavos)::bigint                          as bruto_centavos,
       round(d.cantidad * d.precio_unitario_centavos)::bigint - d.descuento_centavos   as importe_centavos,
       round(d.cantidad * d.precio_costo_centavos)::bigint                             as costo_centavos,
       d.descuento_centavos
from ticket_detalles d;

create or replace view v_detalle_totales as
select x.ticket_detalle_id, x.ticket_id, x.producto_id, x.cantidad, x.descuento_centavos,
       x.importe_centavos, x.costo_centavos,
       x.impuesto_incluido_centavos, x.impuesto_adicional_centavos,
       x.importe_centavos - x.impuesto_incluido_centavos                     as subtotal_centavos,
       x.importe_centavos + x.impuesto_adicional_centavos                    as total_centavos,
       x.importe_centavos - x.impuesto_incluido_centavos - x.costo_centavos  as ganancia_centavos
from (
    select v.ticket_detalle_id, v.ticket_id, v.producto_id, v.cantidad, v.descuento_centavos,
           v.importe_centavos, v.costo_centavos,
           coalesce((select sum(round(1.0 * v.importe_centavos * i.tasa_bp
                                      / (10000 + (select sum(y.tasa_bp) from ticket_detalle_impuestos y
                                                  where y.ticket_detalle_id = v.ticket_detalle_id and y.incluido_en_precio))))
                     from ticket_detalle_impuestos i
                     where i.ticket_detalle_id = v.ticket_detalle_id and i.incluido_en_precio), 0)::bigint AS impuesto_incluido_centavos,
           coalesce((select sum(round(1.0 * v.importe_centavos * i.tasa_bp / 10000))
                     from ticket_detalle_impuestos i
                     where i.ticket_detalle_id = v.ticket_detalle_id and not i.incluido_en_precio), 0)::bigint AS impuesto_adicional_centavos
    from v_detalle_importes v
) x;
