-- =====================================================================
-- schema.sql  |  POS moderno (Electron + better-sqlite3)  |  SQLite 3
-- Normalizado a 3FN / BCNF. Dinero en INTEGER (centavos).
-- Fechas: TEXT ISO 'YYYY-MM-DD HH:MM:SS' (hora local).
-- Cantidades (granel): REAL. Tasas de impuesto: INTEGER en puntos base
-- (1600 = 16.00 %) para evitar flotantes.
--
-- v5 (sincronizacion multi-caja): ids globales (terminal_id * 2^40 + n, ver electron/db/identidad.ts),
-- borrado logico (`eliminado`) en catalogo, folios por serie y cola local de cambios (sync_*, al final).
--
-- IMPORTANTE (better-sqlite3): foreign_keys NO persiste en el archivo;
-- ejecuta PRAGMA foreign_keys = ON; en CADA conexion nueva.
-- electron/db/connection.ts aplica los PRAGMA en cada conexion y omite
-- las lineas PRAGMA de este archivo al ejecutarlo dentro de la
-- transaccion de creacion (journal_mode no puede cambiar dentro de una).
-- =====================================================================
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- =====================================================================
-- 1. SEGURIDAD: ROLES, PERMISOS, USUARIOS
--    (reemplaza USUARIOS.PERMISOS serializado -> 1FN)
-- =====================================================================
CREATE TABLE roles (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre  TEXT NOT NULL UNIQUE
);

CREATE TABLE permisos (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    clave        TEXT NOT NULL UNIQUE,          -- ej. 'ventas.cancelar', 'caja.corte'
    descripcion  TEXT
);

CREATE TABLE rol_permisos (
    rol_id      INTEGER NOT NULL REFERENCES roles(id)    ON DELETE CASCADE ON UPDATE CASCADE,
    permiso_id  INTEGER NOT NULL REFERENCES permisos(id) ON DELETE CASCADE ON UPDATE CASCADE,
    PRIMARY KEY (rol_id, permiso_id)
) WITHOUT ROWID;

CREATE TABLE usuarios (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre_completo  TEXT    NOT NULL,
    usuario          TEXT    NOT NULL UNIQUE,
    password_hash    TEXT    NOT NULL,
    telefono         TEXT,
    correo           TEXT,
    rol_id           INTEGER NOT NULL REFERENCES roles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    activo           INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0,1)),
    creado_en        TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);

-- Excepciones por usuario sobre los permisos de su rol (otorgar o revocar)
CREATE TABLE usuario_permisos (
    usuario_id  INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE ON UPDATE CASCADE,
    permiso_id  INTEGER NOT NULL REFERENCES permisos(id) ON DELETE CASCADE ON UPDATE CASCADE,
    otorgado    INTEGER NOT NULL DEFAULT 1 CHECK (otorgado IN (0,1)),
    PRIMARY KEY (usuario_id, permiso_id)
) WITHOUT ROWID;

CREATE TABLE cajas (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre     TEXT NOT NULL UNIQUE,
    nombre_pc  TEXT UNIQUE,
    activo     INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0,1))
);

-- =====================================================================
-- 2. CATALOGOS
-- =====================================================================
CREATE TABLE unidades_medida (               -- reemplaza MEDIDAS / texto libre
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    clave         TEXT NOT NULL UNIQUE,      -- PZA, KG, LT, CAJA
    nombre        TEXT NOT NULL,
    permite_decimales INTEGER NOT NULL DEFAULT 0 CHECK (permite_decimales IN (0,1))
);

CREATE TABLE impuestos (                     -- reemplaza IMPUESTOS + PRODUCTOS.IMPUESTOS
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre              TEXT    NOT NULL UNIQUE,         -- 'IVA 16%', 'IVA 0%', 'IEPS 8%'
    tasa_bp             INTEGER NOT NULL CHECK (tasa_bp BETWEEN 0 AND 10000),
    incluido_en_precio  INTEGER NOT NULL DEFAULT 1 CHECK (incluido_en_precio IN (0,1)),
    activo              INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0,1))
);

CREATE TABLE departamentos (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre     TEXT NOT NULL UNIQUE,
    activo     INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0,1)),
    eliminado  INTEGER NOT NULL DEFAULT 0 CHECK (eliminado IN (0,1))   -- borrado logico: libera el nombre (ver catalogos.ts)
);

CREATE TABLE marcas (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre     TEXT NOT NULL UNIQUE,
    activo     INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0,1)),
    eliminado  INTEGER NOT NULL DEFAULT 0 CHECK (eliminado IN (0,1))   -- borrado logico: libera el nombre (ver catalogos.ts)
);

CREATE TABLE proveedores (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre     TEXT NOT NULL UNIQUE,
    direccion  TEXT,
    telefono   TEXT,
    activo     INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0,1)),
    eliminado  INTEGER NOT NULL DEFAULT 0 CHECK (eliminado IN (0,1))
);

-- =====================================================================
-- 3. PRODUCTOS E INVENTARIO
-- =====================================================================
-- Producto base / familia: atributos compartidos por todas sus variantes
-- (nombre, marca, departamento, forma de venta, unidad y control de inventario).
-- Ej. 'Jugo' de marca Boing agrupa 250 ml Mango, 250 ml Guayaba y 500 ml Mango.
CREATE TABLE productos_familia (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre               TEXT    NOT NULL,
    marca_id             INTEGER REFERENCES marcas(id)        ON DELETE SET NULL ON UPDATE CASCADE,
    departamento_id      INTEGER REFERENCES departamentos(id) ON DELETE SET NULL ON UPDATE CASCADE,
    tipo_venta           TEXT    NOT NULL DEFAULT 'unidad'
                         CHECK (tipo_venta IN ('unidad','granel','paquete')),  -- paquete = combo
    unidad_medida_id     INTEGER NOT NULL REFERENCES unidades_medida(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    controla_inventario  INTEGER NOT NULL DEFAULT 1 CHECK (controla_inventario IN (0,1)),
    activo               INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0,1)),
    creado_en            TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
    eliminado            INTEGER NOT NULL DEFAULT 0 CHECK (eliminado IN (0,1))
);

-- Variante vendible (SKU): presentacion + sabor dentro de una familia, con su
-- propio precio, existencia, codigos, impuestos, proveedores y kardex.
CREATE TABLE productos (
    id                       INTEGER PRIMARY KEY AUTOINCREMENT,
    familia_id               INTEGER NOT NULL REFERENCES productos_familia(id) ON DELETE CASCADE ON UPDATE CASCADE,
    -- Presentacion estructurada: cantidad numerica + unidad estandarizada (g, kg, ml, L, pza, paq, sobre, lata, botella, rollo).
    -- `presentacion` es el texto canonico que genera el repositorio ('600 ml', '1.5 L'); si no hay cantidad numerica
    -- conserva una descripcion libre ('Familiar') o NULL. Las columnas atomicas permiten ordenar y comparar.
    presentacion_cantidad    REAL    CHECK (presentacion_cantidad IS NULL OR presentacion_cantidad > 0),
    presentacion_unidad      TEXT,
    presentacion             TEXT,   -- '250 ml', '600 ml', '64 g'; NULL si no aplica
    sabor                    TEXT,   -- 'Mango', 'Guayaba', 'Original'; NULL si no aplica
    precio_costo_centavos    INTEGER NOT NULL DEFAULT 0 CHECK (precio_costo_centavos    >= 0),
    precio_venta_centavos    INTEGER NOT NULL DEFAULT 0 CHECK (precio_venta_centavos    >= 0),
    precio_mayoreo_centavos  INTEGER NOT NULL DEFAULT 0 CHECK (precio_mayoreo_centavos  >= 0),
    cantidad_mayoreo         REAL    NOT NULL DEFAULT 0 CHECK (cantidad_mayoreo >= 0),  -- 0 = mayoreo manual por linea (como en Eleventa)
    inventario_actual        REAL    NOT NULL DEFAULT 0,   -- saldo vigente; historial = kardex (ver nota abajo)
    inventario_minimo        REAL    NOT NULL DEFAULT 0 CHECK (inventario_minimo >= 0),
    inventario_maximo        REAL    NOT NULL DEFAULT 0 CHECK (inventario_maximo >= 0),
    es_acceso_rapido         INTEGER NOT NULL DEFAULT 0 CHECK (es_acceso_rapido IN (0,1)),
    activo                   INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0,1)),
    actualizado_en           TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
    eliminado                INTEGER NOT NULL DEFAULT 0 CHECK (eliminado IN (0,1)),   -- borrado logico (activo = 0 tambien)
    CHECK (inventario_maximo = 0 OR inventario_maximo >= inventario_minimo)
);
-- Una misma variante (presentacion + sabor, sin distinguir mayusculas) no se repite en su familia (las eliminadas no cuentan)
CREATE UNIQUE INDEX uq_productos_variante
    ON productos(familia_id, COALESCE(lower(presentacion), ''), COALESCE(lower(sabor), '')) WHERE eliminado = 0;
-- NOTA: inventario_actual es una desnormalizacion CONTROLADA (saldo del kardex)
-- que se mantiene unicamente desde la capa de datos junto con cada insercion en
-- historial_inventario (misma transaccion). Se conserva por rendimiento en caja.

-- Codigos de barras / presentaciones (pieza vs caja). Reemplaza el codigo unico
-- de PRODUCTOS. TODO codigo vive aqui; el "principal" se marca con es_principal.
CREATE TABLE producto_codigos (
    id                       INTEGER PRIMARY KEY AUTOINCREMENT,
    producto_id              INTEGER NOT NULL REFERENCES productos(id) ON DELETE CASCADE ON UPDATE CASCADE,
    codigo_barras            TEXT    NOT NULL,
    descripcion_presentacion TEXT,                          -- 'Pieza', 'Caja 24 pzas'
    factor_conversion        REAL    NOT NULL DEFAULT 1 CHECK (factor_conversion > 0),
    precio_venta_centavos    INTEGER CHECK (precio_venta_centavos >= 0), -- NULL = factor * precio base
    es_principal             INTEGER NOT NULL DEFAULT 0 CHECK (es_principal IN (0,1)),
    eliminado                INTEGER NOT NULL DEFAULT 0 CHECK (eliminado IN (0,1))  -- un codigo retirado queda como lapida
);
-- Un codigo vigente pertenece a un solo producto; las lapidas conservan su codigo y no estorban. Toda busqueda
-- por codigo debe incluir `eliminado = 0` (si no, SQLite no usa este indice parcial).
CREATE UNIQUE INDEX uq_codigo_barras
    ON producto_codigos(codigo_barras) WHERE eliminado = 0;
CREATE UNIQUE INDEX uq_producto_codigo_principal
    ON producto_codigos(producto_id) WHERE es_principal = 1 AND eliminado = 0;

-- Proveedores por producto (N:M). Reemplaza productos.proveedor_id.
CREATE TABLE producto_proveedores (
    producto_id            INTEGER NOT NULL REFERENCES productos(id)   ON DELETE CASCADE  ON UPDATE CASCADE,
    proveedor_id           INTEGER NOT NULL REFERENCES proveedores(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    codigo_sku_proveedor   TEXT,                                   -- clave con la que lo factura ese proveedor
    ultimo_costo_centavos  INTEGER NOT NULL DEFAULT 0 CHECK (ultimo_costo_centavos >= 0),
    es_principal           INTEGER NOT NULL DEFAULT 0 CHECK (es_principal IN (0,1)),
    actualizado_en         TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
    PRIMARY KEY (producto_id, proveedor_id)
) WITHOUT ROWID;
CREATE UNIQUE INDEX uq_producto_proveedor_principal
    ON producto_proveedores(producto_id) WHERE es_principal = 1;
CREATE INDEX idx_producto_proveedores_proveedor ON producto_proveedores(proveedor_id);

-- Impuestos aplicables por producto (N:M). Reemplaza PRODUCTOS.IMPUESTOS serializado.
CREATE TABLE producto_impuestos (
    producto_id  INTEGER NOT NULL REFERENCES productos(id) ON DELETE CASCADE  ON UPDATE CASCADE,
    impuesto_id  INTEGER NOT NULL REFERENCES impuestos(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    PRIMARY KEY (producto_id, impuesto_id)
) WITHOUT ROWID;

-- Componentes de combos/paquetes. Reemplaza PRODUCTOS.COMPONENTES serializado.
CREATE TABLE producto_componentes (
    paquete_id    INTEGER NOT NULL REFERENCES productos(id) ON DELETE CASCADE  ON UPDATE CASCADE,
    componente_id INTEGER NOT NULL REFERENCES productos(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    cantidad      REAL    NOT NULL CHECK (cantidad > 0),
    PRIMARY KEY (paquete_id, componente_id),
    CHECK (paquete_id <> componente_id)
) WITHOUT ROWID;

-- Escalas de precio por cantidad (equivalente a PROMOCIONES_POR_CANTIDAD)
CREATE TABLE promociones_cantidad (
    id                        INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre                    TEXT,
    producto_id               INTEGER NOT NULL REFERENCES productos(id) ON DELETE CASCADE ON UPDATE CASCADE,
    cantidad_desde            REAL    NOT NULL CHECK (cantidad_desde > 0),
    cantidad_hasta            REAL,                          -- NULL = "en adelante"
    precio_unitario_centavos  INTEGER NOT NULL CHECK (precio_unitario_centavos >= 0),
    activa                    INTEGER NOT NULL DEFAULT 1 CHECK (activa IN (0,1)),
    UNIQUE (producto_id, cantidad_desde),
    CHECK (cantidad_hasta IS NULL OR cantidad_hasta >= cantidad_desde)
);

-- =====================================================================
-- 4. CLIENTES Y TURNOS (los turnos van antes que abonos/tickets)
-- =====================================================================
CREATE TABLE clientes (
    id                       INTEGER PRIMARY KEY AUTOINCREMENT,
    folio_legacy             INTEGER,                        -- CLIENTES.FOLIO de Eleventa (trazabilidad; no es unico en origen)
    nombre                   TEXT    NOT NULL,
    direccion                TEXT,
    telefono                 TEXT,
    saldo_inicial_centavos   INTEGER NOT NULL DEFAULT 0,     -- saldo migrado al arrancar; el saldo vigente es la vista v_clientes_saldo
    limite_credito_centavos  INTEGER NOT NULL DEFAULT 0 CHECK (limite_credito_centavos >= 0),
    activo                   INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0,1))
);

-- Cabecera del turno: SOLO hechos de apertura/cierre. Los totales (ventas,
-- entradas, salidas, esperado, diferencia) son derivados -> v_turno_resumen.
CREATE TABLE turnos_caja (
    id                          INTEGER PRIMARY KEY AUTOINCREMENT,
    caja_id                     INTEGER NOT NULL REFERENCES cajas(id)    ON DELETE RESTRICT ON UPDATE CASCADE,
    usuario_apertura_id         INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    usuario_cierre_id           INTEGER REFERENCES usuarios(id)          ON DELETE RESTRICT ON UPDATE CASCADE,
    fondo_inicial_centavos      INTEGER NOT NULL DEFAULT 0 CHECK (fondo_inicial_centavos >= 0),
    efectivo_contado_centavos   INTEGER CHECK (efectivo_contado_centavos >= 0),   -- dato capturado al cortar
    abierto_en                  TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
    cerrado_en                  TEXT,
    estado                      TEXT    NOT NULL DEFAULT 'abierto' CHECK (estado IN ('abierto','cerrado')),
    -- Turnos historicos migrados pueden carecer de conteo y usuario de cierre (Eleventa no los guarda);
    -- la capa de aplicacion los exige en cortes nuevos.
    CHECK ((estado = 'abierto' AND cerrado_en IS NULL AND usuario_cierre_id IS NULL AND efectivo_contado_centavos IS NULL)
        OR (estado = 'cerrado' AND cerrado_en IS NOT NULL))
);
-- Un solo turno abierto por caja
CREATE UNIQUE INDEX uq_turno_abierto_por_caja ON turnos_caja(caja_id) WHERE estado = 'abierto';

-- Libro mayor de movimientos manuales de efectivo (entradas/salidas/pago a proveedor)
CREATE TABLE movimientos_caja (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    turno_id        INTEGER NOT NULL REFERENCES turnos_caja(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    usuario_id      INTEGER NOT NULL REFERENCES usuarios(id)    ON DELETE RESTRICT ON UPDATE CASCADE,
    tipo            TEXT    NOT NULL CHECK (tipo IN ('entrada','salida','pago_proveedor')),
    proveedor_id    INTEGER REFERENCES proveedores(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    monto_centavos  INTEGER NOT NULL CHECK (monto_centavos > 0),     -- siempre positivo; el signo lo da 'tipo'
    concepto        TEXT    NOT NULL,
    creado_en       TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
    CHECK (tipo = 'pago_proveedor' OR proveedor_id IS NULL)
);

CREATE TABLE abonos_clientes (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    cliente_id      INTEGER NOT NULL REFERENCES clientes(id)    ON DELETE RESTRICT ON UPDATE CASCADE,
    turno_id        INTEGER REFERENCES turnos_caja(id)          ON DELETE RESTRICT ON UPDATE CASCADE,  -- NULL en abonos historicos migrados
    usuario_id      INTEGER NOT NULL REFERENCES usuarios(id)    ON DELETE RESTRICT ON UPDATE CASCADE,
    monto_centavos  INTEGER NOT NULL CHECK (monto_centavos > 0),
    metodo_pago     TEXT    NOT NULL DEFAULT 'efectivo' CHECK (metodo_pago IN ('efectivo','tarjeta','transferencia')),
    notas           TEXT,
    creado_en       TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);

-- =====================================================================
-- 5. VENTAS: TICKETS, DETALLE, IMPUESTOS, PAGOS
--    Totales/ganancia/cambio NO se almacenan: son derivados (ver vistas).
-- =====================================================================
CREATE TABLE tickets (
    id                    INTEGER PRIMARY KEY AUTOINCREMENT,
    folio                 INTEGER,                   -- se asigna al cerrar; NULL mientras esta en espera
    serie                 TEXT    NOT NULL DEFAULT 'A',      -- serie de la caja que cobro ('A-94207'); el folio es consecutivo POR serie
    turno_id              INTEGER NOT NULL REFERENCES turnos_caja(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    cajero_id             INTEGER NOT NULL REFERENCES usuarios(id)    ON DELETE RESTRICT ON UPDATE CASCADE,
    cliente_id            INTEGER REFERENCES clientes(id)             ON DELETE RESTRICT ON UPDATE CASCADE,
    alias_espera          TEXT,                      -- "Senora tortilla", "Cliente 2"
    estado                TEXT    NOT NULL DEFAULT 'abierto' CHECK (estado IN ('abierto','cerrado','cancelado')),
    creado_en             TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
    cerrado_en            TEXT,
    cancelado_en          TEXT,
    cancelado_por_id      INTEGER REFERENCES usuarios(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    motivo_cancelacion    TEXT,
    notas                 TEXT,
    CHECK ((estado = 'cerrado'   AND folio IS NOT NULL AND cerrado_en IS NOT NULL)
        OR (estado = 'abierto'   AND cerrado_en IS NULL)
        OR (estado = 'cancelado' AND cancelado_en IS NOT NULL)),
    UNIQUE (serie, folio)
);

CREATE TABLE ticket_detalles (
    id                        INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket_id                 INTEGER NOT NULL REFERENCES tickets(id)   ON DELETE CASCADE  ON UPDATE CASCADE,
    producto_id               INTEGER NOT NULL REFERENCES productos(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    codigo_id                 INTEGER REFERENCES producto_codigos(id)   ON DELETE SET NULL ON UPDATE CASCADE, -- presentacion escaneada
    promocion_id              INTEGER REFERENCES promociones_cantidad(id) ON DELETE SET NULL ON UPDATE CASCADE,
    descripcion_snapshot      TEXT    NOT NULL,                       -- hecho historico, no dependencia transitiva
    cantidad                  REAL    NOT NULL CHECK (cantidad > 0),  -- en UNIDADES BASE (ya multiplicada por factor)
    precio_costo_centavos     INTEGER NOT NULL CHECK (precio_costo_centavos    >= 0),  -- snapshot
    precio_unitario_centavos  INTEGER NOT NULL CHECK (precio_unitario_centavos >= 0),  -- snapshot
    descuento_centavos        INTEGER NOT NULL DEFAULT 0 CHECK (descuento_centavos >= 0),
    tipo_precio_aplicado      TEXT    NOT NULL DEFAULT 'normal'
                              CHECK (tipo_precio_aplicado IN ('normal','mayoreo','promocion','manual'))
);

-- Snapshot de impuestos usados en la linea (reemplaza VENTATICKETS_ARTICULOS.IMPUESTOS_USADOS)
CREATE TABLE ticket_detalle_impuestos (
    ticket_detalle_id   INTEGER NOT NULL REFERENCES ticket_detalles(id) ON DELETE CASCADE  ON UPDATE CASCADE,
    impuesto_id         INTEGER NOT NULL REFERENCES impuestos(id)       ON DELETE RESTRICT ON UPDATE CASCADE,
    tasa_bp             INTEGER NOT NULL CHECK (tasa_bp BETWEEN 0 AND 10000),   -- snapshot de la tasa
    incluido_en_precio  INTEGER NOT NULL CHECK (incluido_en_precio IN (0,1)),   -- snapshot
    PRIMARY KEY (ticket_detalle_id, impuesto_id)
) WITHOUT ROWID;

-- Snapshot de componentes de combos vendidos (reemplaza VENTATICKETS_ARTICULOS.COMPONENTES)
CREATE TABLE ticket_detalle_componentes (
    ticket_detalle_id  INTEGER NOT NULL REFERENCES ticket_detalles(id) ON DELETE CASCADE  ON UPDATE CASCADE,
    producto_id        INTEGER NOT NULL REFERENCES productos(id)       ON DELETE RESTRICT ON UPDATE CASCADE,
    cantidad_por_paquete REAL  NOT NULL CHECK (cantidad_por_paquete > 0),
    PRIMARY KEY (ticket_detalle_id, producto_id)
) WITHOUT ROWID;

-- Pagos por ticket (soporta pagos mixtos). Reemplaza VENTATICKETS.FORMA_PAGO.
CREATE TABLE ticket_pagos (
    id                       INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket_id                INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE ON UPDATE CASCADE,
    metodo                   TEXT    NOT NULL CHECK (metodo IN ('efectivo','tarjeta','transferencia','vales','credito')),
    monto_centavos           INTEGER NOT NULL CHECK (monto_centavos > 0),   -- monto aplicado al ticket
    monto_recibido_centavos  INTEGER,                                       -- solo efectivo; cambio = recibido - monto (vista)
    referencia               TEXT,                                          -- ultimos 4 digitos / folio transferencia
    CHECK ((metodo = 'efectivo' AND (monto_recibido_centavos IS NULL OR monto_recibido_centavos >= monto_centavos))
        OR (metodo <> 'efectivo' AND monto_recibido_centavos IS NULL))
);

-- =====================================================================
-- 6. DEVOLUCIONES (reemplaza ticket_detalles.cantidad_devuelta acumulado)
-- =====================================================================
CREATE TABLE devoluciones (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket_id         INTEGER NOT NULL REFERENCES tickets(id)     ON DELETE RESTRICT ON UPDATE CASCADE,
    turno_id          INTEGER NOT NULL REFERENCES turnos_caja(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    usuario_id        INTEGER NOT NULL REFERENCES usuarios(id)    ON DELETE RESTRICT ON UPDATE CASCADE,
    metodo_reembolso  TEXT    NOT NULL CHECK (metodo_reembolso IN ('efectivo','tarjeta','transferencia','credito')),
    motivo            TEXT,
    creado_en         TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE devolucion_detalles (
    id                         INTEGER PRIMARY KEY AUTOINCREMENT,
    devolucion_id              INTEGER NOT NULL REFERENCES devoluciones(id)    ON DELETE CASCADE  ON UPDATE CASCADE,
    ticket_detalle_id          INTEGER NOT NULL REFERENCES ticket_detalles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    cantidad                   REAL    NOT NULL CHECK (cantidad > 0),
    monto_reembolso_centavos   INTEGER NOT NULL CHECK (monto_reembolso_centavos >= 0),  -- decision de negocio (no siempre = precio)
    UNIQUE (devolucion_id, ticket_detalle_id)
);

-- =====================================================================
-- 7. KARDEX (historial de inventario). Inmutable (ver triggers).
--    stock_anterior se elimina: = stock_resultante - cantidad.
-- =====================================================================
CREATE TABLE historial_inventario (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    producto_id        INTEGER NOT NULL REFERENCES productos(id)  ON DELETE RESTRICT ON UPDATE CASCADE,
    usuario_id         INTEGER NOT NULL REFERENCES usuarios(id)   ON DELETE RESTRICT ON UPDATE CASCADE,
    tipo_movimiento    TEXT    NOT NULL CHECK (tipo_movimiento IN
                       ('inventario_inicial','entrada_compra','venta','cancelacion_venta','devolucion','ajuste_manual','merma')),
    cantidad           REAL    NOT NULL CHECK (cantidad <> 0),    -- con signo: + entra, - sale
    stock_resultante   REAL    NOT NULL,
    ticket_id          INTEGER REFERENCES tickets(id)      ON DELETE RESTRICT ON UPDATE CASCADE,
    devolucion_id      INTEGER REFERENCES devoluciones(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    nota               TEXT,
    creado_en          TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
    conteo             REAL    -- solo ajustes manuales: existencia contada fisicamente (el servidor la reconcilia con los deltas)
);

-- =====================================================================
-- 8. INDICES (busqueda en caja)
-- =====================================================================
CREATE INDEX idx_familia_nombre          ON productos_familia(nombre COLLATE NOCASE);
CREATE INDEX idx_familia_departamento    ON productos_familia(departamento_id);
CREATE INDEX idx_familia_marca           ON productos_familia(marca_id);
CREATE INDEX idx_productos_rapido        ON productos(es_acceso_rapido) WHERE es_acceso_rapido = 1;
CREATE INDEX idx_codigos_producto        ON producto_codigos(producto_id);   -- codigo_barras ya tiene indice por UNIQUE
CREATE INDEX idx_promos_producto         ON promociones_cantidad(producto_id) WHERE activa = 1;
CREATE INDEX idx_componentes_componente ON producto_componentes(componente_id);

CREATE INDEX idx_tickets_abiertos        ON tickets(turno_id) WHERE estado = 'abierto';  -- tickets en espera
CREATE INDEX idx_tickets_turno           ON tickets(turno_id, estado);
CREATE INDEX idx_tickets_cliente         ON tickets(cliente_id) WHERE cliente_id IS NOT NULL;
CREATE INDEX idx_tickets_creado          ON tickets(creado_en);
CREATE INDEX idx_detalles_ticket         ON ticket_detalles(ticket_id);
CREATE INDEX idx_detalles_producto       ON ticket_detalles(producto_id);
CREATE INDEX idx_pagos_ticket            ON ticket_pagos(ticket_id);
CREATE INDEX idx_devoluciones_ticket     ON devoluciones(ticket_id);
CREATE INDEX idx_devoluciones_turno      ON devoluciones(turno_id);
CREATE INDEX idx_dev_detalles_detalle    ON devolucion_detalles(ticket_detalle_id);

CREATE INDEX idx_clientes_folio_legacy  ON clientes(folio_legacy) WHERE folio_legacy IS NOT NULL;
CREATE INDEX idx_clientes_nombre         ON clientes(nombre COLLATE NOCASE);
CREATE INDEX idx_abonos_cliente          ON abonos_clientes(cliente_id, creado_en);
CREATE INDEX idx_abonos_turno            ON abonos_clientes(turno_id);
CREATE INDEX idx_movs_turno              ON movimientos_caja(turno_id);
CREATE INDEX idx_kardex_producto         ON historial_inventario(producto_id, creado_en);
CREATE INDEX idx_kardex_ticket           ON historial_inventario(ticket_id) WHERE ticket_id IS NOT NULL;

-- =====================================================================
-- 9. VISTAS (todo lo derivado vive aqui, nunca se almacena)
-- =====================================================================

-- Variante con los atributos de su familia. La capa de datos LEE de aqui todo
-- lo que antes estaba en productos; las escrituras van a cada tabla.
-- activo = variante activa Y familia activa.
CREATE VIEW v_productos AS
SELECT p.id,
       p.familia_id,
       f.nombre,
       f.marca_id,
       f.departamento_id,
       f.tipo_venta,
       f.unidad_medida_id,
       f.controla_inventario,
       p.presentacion,
       p.sabor,
       p.precio_costo_centavos,
       p.precio_venta_centavos,
       p.precio_mayoreo_centavos,
       p.cantidad_mayoreo,
       p.inventario_actual,
       p.inventario_minimo,
       p.inventario_maximo,
       p.es_acceso_rapido,
       p.activo                       AS variante_activa,
       f.activo                       AS familia_activa,
       (p.activo = 1 AND f.activo = 1 AND p.eliminado = 0 AND f.eliminado = 0) AS activo,
       p.actualizado_en,
       (p.eliminado = 1 OR f.eliminado = 1) AS eliminado
FROM productos p
JOIN productos_familia f ON f.id = p.familia_id;

-- Busqueda en caja: Marca + Familia + Presentacion + Sabor ('Boing Jugo 250 ml · Mango'),
-- codigos y stock vigente
CREATE VIEW v_productos_busqueda AS
SELECT p.id AS producto_id,
       p.familia_id,
       trim(COALESCE(m.nombre || ' ', '') || f.nombre || COALESCE(' ' || p.presentacion, '')
            || COALESCE(' · ' || p.sabor, ''))                                      AS nombre_completo,
       m.nombre AS marca,
       f.nombre AS familia,
       p.presentacion,
       p.sabor,
       f.tipo_venta,
       p.precio_venta_centavos,
       p.inventario_actual AS stock,
       p.es_acceso_rapido,
       (p.activo = 1 AND f.activo = 1 AND p.eliminado = 0 AND f.eliminado = 0) AS activo,
       (SELECT c.codigo_barras FROM producto_codigos c
        WHERE c.producto_id = p.id AND c.es_principal = 1 AND c.eliminado = 0)   AS codigo_principal,
       (SELECT group_concat(c.codigo_barras, ' ') FROM producto_codigos c
        WHERE c.producto_id = p.id AND c.eliminado = 0)                          AS codigos_barras,
       (p.eliminado = 1 OR f.eliminado = 1) AS eliminado
FROM productos p
JOIN productos_familia f ON f.id = p.familia_id
LEFT JOIN marcas m ON m.id = f.marca_id;

-- Importes por linea
CREATE VIEW v_detalle_importes AS
SELECT d.id AS ticket_detalle_id,
       d.ticket_id,
       CAST(ROUND(d.cantidad * d.precio_unitario_centavos) AS INTEGER)                            AS bruto_centavos,
       CAST(ROUND(d.cantidad * d.precio_unitario_centavos) AS INTEGER) - d.descuento_centavos     AS importe_centavos,
       CAST(ROUND(d.cantidad * d.precio_costo_centavos)    AS INTEGER)                            AS costo_centavos
FROM ticket_detalles d;

-- Monto de cada impuesto por linea. Incluido: extrae del importe; no incluido: se suma.
-- (Supuesto: en una misma linea no se mezclan impuestos incluidos y no incluidos.)
CREATE VIEW v_detalle_impuestos_monto AS
SELECT i.ticket_detalle_id,
       i.impuesto_id,
       i.incluido_en_precio,
       CASE WHEN i.incluido_en_precio = 1
            THEN CAST(ROUND(1.0 * v.importe_centavos * i.tasa_bp /
                 (10000 + (SELECT SUM(x.tasa_bp) FROM ticket_detalle_impuestos x
                           WHERE x.ticket_detalle_id = i.ticket_detalle_id AND x.incluido_en_precio = 1))) AS INTEGER)
            ELSE CAST(ROUND(1.0 * v.importe_centavos * i.tasa_bp / 10000) AS INTEGER)
       END AS monto_centavos
FROM ticket_detalle_impuestos i
JOIN v_detalle_importes v ON v.ticket_detalle_id = i.ticket_detalle_id;

-- Totales por linea. Los impuestos se calculan con subconsultas correlacionadas
-- (no con un GROUP BY global) para que SQLite aplane la vista y solo evalue
-- las lineas del ticket consultado: O(lineas del ticket), no O(historial).
CREATE VIEW v_detalle_totales AS
SELECT x.ticket_detalle_id,
       x.ticket_id,
       x.importe_centavos,
       x.costo_centavos,
       x.impuesto_incluido_centavos,
       x.impuesto_adicional_centavos,
       x.importe_centavos - x.impuesto_incluido_centavos                       AS subtotal_centavos,   -- sin impuestos
       x.importe_centavos + x.impuesto_adicional_centavos                      AS total_centavos,
       x.importe_centavos - x.impuesto_incluido_centavos - x.costo_centavos    AS ganancia_centavos
FROM (SELECT v.ticket_detalle_id, v.ticket_id, v.importe_centavos, v.costo_centavos,
             COALESCE((SELECT SUM(m.monto_centavos) FROM v_detalle_impuestos_monto m
                       WHERE m.ticket_detalle_id = v.ticket_detalle_id AND m.incluido_en_precio = 1), 0) AS impuesto_incluido_centavos,
             COALESCE((SELECT SUM(m.monto_centavos) FROM v_detalle_impuestos_monto m
                       WHERE m.ticket_detalle_id = v.ticket_detalle_id AND m.incluido_en_precio = 0), 0) AS impuesto_adicional_centavos
      FROM v_detalle_importes v) x;

-- Totales por ticket (reemplaza subtotal/impuestos/total/ganancia almacenados)
CREATE VIEW v_tickets_totales AS
SELECT tk.id AS ticket_id,
       COALESCE(SUM(d.subtotal_centavos), 0)                                             AS subtotal_centavos,
       COALESCE(SUM(d.impuesto_incluido_centavos + d.impuesto_adicional_centavos), 0)    AS impuestos_centavos,
       COALESCE(SUM(d.total_centavos), 0)                                                AS total_centavos,
       COALESCE(SUM(d.ganancia_centavos), 0)                                             AS ganancia_centavos
FROM tickets tk
LEFT JOIN v_detalle_totales d ON d.ticket_id = tk.id
GROUP BY tk.id;

-- Pagos con cambio calculado
CREATE VIEW v_ticket_pagos AS
SELECT p.*,
       CASE WHEN p.metodo = 'efectivo' AND p.monto_recibido_centavos IS NOT NULL
            THEN p.monto_recibido_centavos - p.monto_centavos ELSE 0 END AS cambio_centavos
FROM ticket_pagos p;

-- Cantidad ya devuelta por linea (reemplaza cantidad_devuelta)
CREATE VIEW v_detalle_devuelto AS
SELECT d.id AS ticket_detalle_id,
       d.cantidad,
       COALESCE(SUM(dd.cantidad), 0)               AS cantidad_devuelta,
       d.cantidad - COALESCE(SUM(dd.cantidad), 0)  AS cantidad_disponible
FROM ticket_detalles d
LEFT JOIN devolucion_detalles dd ON dd.ticket_detalle_id = d.id
GROUP BY d.id;

-- Saldo de fiado por cliente (reemplaza clientes.saldo_actual y ultimo_pago_en)
CREATE VIEW v_clientes_saldo AS
SELECT c.id AS cliente_id,
       c.saldo_inicial_centavos
       + COALESCE((SELECT SUM(p.monto_centavos) FROM ticket_pagos p JOIN tickets t ON t.id = p.ticket_id
                   WHERE t.cliente_id = c.id AND p.metodo = 'credito' AND t.estado = 'cerrado'), 0)
       - COALESCE((SELECT SUM(a.monto_centavos) FROM abonos_clientes a WHERE a.cliente_id = c.id), 0)
       - COALESCE((SELECT SUM(dd.monto_reembolso_centavos)
                   FROM devoluciones dv
                   JOIN tickets t ON t.id = dv.ticket_id
                   JOIN devolucion_detalles dd ON dd.devolucion_id = dv.id
                   WHERE t.cliente_id = c.id AND dv.metodo_reembolso = 'credito'), 0)   AS saldo_centavos,
       (SELECT MAX(a.creado_en) FROM abonos_clientes a WHERE a.cliente_id = c.id)       AS ultimo_pago_en
FROM clientes c;

-- Estado de cuenta del cliente (reemplaza el SP OBTEDOCUENTA). Cargos (+) y abonos/devoluciones (-).
CREATE VIEW v_cliente_estado_cuenta AS
SELECT c.id AS cliente_id, NULL AS fecha, c.saldo_inicial_centavos AS monto_centavos, 'saldo_inicial' AS tipo, 'saldo-inicial' AS referencia
FROM clientes c WHERE c.saldo_inicial_centavos <> 0
UNION ALL
SELECT t.cliente_id, date(t.cerrado_en), p.monto_centavos, 'cargo', 't-' || t.id
FROM ticket_pagos p JOIN tickets t ON t.id = p.ticket_id
WHERE p.metodo = 'credito' AND t.estado = 'cerrado' AND t.cliente_id IS NOT NULL
UNION ALL
SELECT a.cliente_id, date(a.creado_en), -a.monto_centavos, 'abono', 'a-' || a.id FROM abonos_clientes a
UNION ALL
SELECT t.cliente_id, date(dv.creado_en), -SUM(dd.monto_reembolso_centavos), 'devolucion', 'd-' || dv.id
FROM devoluciones dv JOIN tickets t ON t.id = dv.ticket_id
JOIN devolucion_detalles dd ON dd.devolucion_id = dv.id
WHERE dv.metodo_reembolso = 'credito' GROUP BY dv.id;

-- Corte de caja (reemplaza VENTAS/ENTRADAS/SALIDAS/INGRESOS_TARJETA/... de OPERACIONES)
CREATE VIEW v_turno_resumen AS
SELECT t.id AS turno_id, t.caja_id, t.estado, t.abierto_en, t.cerrado_en,
       t.fondo_inicial_centavos,
       v.ventas_efectivo_centavos, v.ventas_tarjeta_centavos, v.ventas_transferencia_centavos,
       v.ventas_vales_centavos, v.ventas_credito_centavos,
       v.abonos_efectivo_centavos, v.entradas_centavos, v.salidas_centavos, v.devoluciones_efectivo_centavos,
       t.fondo_inicial_centavos + v.ventas_efectivo_centavos + v.abonos_efectivo_centavos
         + v.entradas_centavos - v.salidas_centavos - v.devoluciones_efectivo_centavos   AS efectivo_esperado_centavos,
       t.efectivo_contado_centavos,
       t.efectivo_contado_centavos
         - (t.fondo_inicial_centavos + v.ventas_efectivo_centavos + v.abonos_efectivo_centavos
            + v.entradas_centavos - v.salidas_centavos - v.devoluciones_efectivo_centavos) AS diferencia_centavos
FROM turnos_caja t
JOIN (
  SELECT tc.id AS turno_id,
    COALESCE((SELECT SUM(p.monto_centavos) FROM ticket_pagos p JOIN tickets k ON k.id=p.ticket_id
              WHERE k.turno_id=tc.id AND k.estado='cerrado' AND p.metodo='efectivo'),0)       AS ventas_efectivo_centavos,
    COALESCE((SELECT SUM(p.monto_centavos) FROM ticket_pagos p JOIN tickets k ON k.id=p.ticket_id
              WHERE k.turno_id=tc.id AND k.estado='cerrado' AND p.metodo='tarjeta'),0)        AS ventas_tarjeta_centavos,
    COALESCE((SELECT SUM(p.monto_centavos) FROM ticket_pagos p JOIN tickets k ON k.id=p.ticket_id
              WHERE k.turno_id=tc.id AND k.estado='cerrado' AND p.metodo='transferencia'),0)  AS ventas_transferencia_centavos,
    COALESCE((SELECT SUM(p.monto_centavos) FROM ticket_pagos p JOIN tickets k ON k.id=p.ticket_id
              WHERE k.turno_id=tc.id AND k.estado='cerrado' AND p.metodo='vales'),0)          AS ventas_vales_centavos,
    COALESCE((SELECT SUM(p.monto_centavos) FROM ticket_pagos p JOIN tickets k ON k.id=p.ticket_id
              WHERE k.turno_id=tc.id AND k.estado='cerrado' AND p.metodo='credito'),0)        AS ventas_credito_centavos,
    COALESCE((SELECT SUM(a.monto_centavos) FROM abonos_clientes a
              WHERE a.turno_id=tc.id AND a.metodo_pago='efectivo'),0)                          AS abonos_efectivo_centavos,
    COALESCE((SELECT SUM(m.monto_centavos) FROM movimientos_caja m
              WHERE m.turno_id=tc.id AND m.tipo='entrada'),0)                                  AS entradas_centavos,
    COALESCE((SELECT SUM(m.monto_centavos) FROM movimientos_caja m
              WHERE m.turno_id=tc.id AND m.tipo IN ('salida','pago_proveedor')),0)            AS salidas_centavos,
    COALESCE((SELECT SUM(dd.monto_reembolso_centavos) FROM devoluciones dv
              JOIN devolucion_detalles dd ON dd.devolucion_id=dv.id
              WHERE dv.turno_id=tc.id AND dv.metodo_reembolso='efectivo'),0)                   AS devoluciones_efectivo_centavos
  FROM turnos_caja tc
) v ON v.turno_id = t.id;

-- =====================================================================
-- 10. TRIGGERS DE INTEGRIDAD
-- =====================================================================

-- actualizado_en automatico en productos
CREATE TRIGGER trg_productos_actualizado AFTER UPDATE ON productos
WHEN NEW.actualizado_en = OLD.actualizado_en
BEGIN
    UPDATE productos SET actualizado_en = datetime('now','localtime') WHERE id = NEW.id;
END;

-- Kardex inmutable
CREATE TRIGGER trg_kardex_no_update BEFORE UPDATE ON historial_inventario
BEGIN SELECT RAISE(ABORT, 'historial_inventario es inmutable'); END;
CREATE TRIGGER trg_kardex_no_delete BEFORE DELETE ON historial_inventario
BEGIN SELECT RAISE(ABORT, 'historial_inventario es inmutable'); END;

-- Las reglas de integridad de abajo (turno abierto, ticket editable, devolucion valida) las cumplio la caja que
-- genero cada dato: mientras se aplican cambios bajados de la nube (`sync_estado.aplicando = 1`, v6) se omiten.
-- Un ticket solo puede crearse en un turno abierto
CREATE TRIGGER trg_ticket_turno_abierto BEFORE INSERT ON tickets
WHEN (SELECT aplicando FROM sync_estado) = 0 AND (SELECT estado FROM turnos_caja WHERE id = NEW.turno_id) <> 'abierto'
BEGIN SELECT RAISE(ABORT, 'El turno no esta abierto'); END;

-- Lineas, impuestos y pagos solo se modifican mientras el ticket esta 'abierto'
CREATE TRIGGER trg_det_lock_ins BEFORE INSERT ON ticket_detalles
WHEN (SELECT aplicando FROM sync_estado) = 0 AND (SELECT estado FROM tickets WHERE id = NEW.ticket_id) <> 'abierto'
BEGIN SELECT RAISE(ABORT, 'Ticket no editable'); END;
CREATE TRIGGER trg_det_lock_upd BEFORE UPDATE ON ticket_detalles
WHEN (SELECT estado FROM tickets WHERE id = OLD.ticket_id) <> 'abierto'
BEGIN SELECT RAISE(ABORT, 'Ticket no editable'); END;
CREATE TRIGGER trg_det_lock_del BEFORE DELETE ON ticket_detalles
WHEN (SELECT estado FROM tickets WHERE id = OLD.ticket_id) <> 'abierto'
BEGIN SELECT RAISE(ABORT, 'Ticket no editable'); END;

CREATE TRIGGER trg_detimp_lock_ins BEFORE INSERT ON ticket_detalle_impuestos
WHEN (SELECT aplicando FROM sync_estado) = 0 AND (SELECT t.estado FROM ticket_detalles d JOIN tickets t ON t.id = d.ticket_id WHERE d.id = NEW.ticket_detalle_id) <> 'abierto'
BEGIN SELECT RAISE(ABORT, 'Ticket no editable'); END;
CREATE TRIGGER trg_detimp_lock_upd BEFORE UPDATE ON ticket_detalle_impuestos
WHEN (SELECT t.estado FROM ticket_detalles d JOIN tickets t ON t.id = d.ticket_id WHERE d.id = OLD.ticket_detalle_id) <> 'abierto'
BEGIN SELECT RAISE(ABORT, 'Ticket no editable'); END;
CREATE TRIGGER trg_detimp_lock_del BEFORE DELETE ON ticket_detalle_impuestos
WHEN (SELECT t.estado FROM ticket_detalles d JOIN tickets t ON t.id = d.ticket_id WHERE d.id = OLD.ticket_detalle_id) <> 'abierto'
BEGIN SELECT RAISE(ABORT, 'Ticket no editable'); END;

CREATE TRIGGER trg_pago_lock_ins BEFORE INSERT ON ticket_pagos
WHEN (SELECT aplicando FROM sync_estado) = 0 AND (SELECT estado FROM tickets WHERE id = NEW.ticket_id) <> 'abierto'
BEGIN SELECT RAISE(ABORT, 'Ticket no editable'); END;
CREATE TRIGGER trg_pago_lock_upd BEFORE UPDATE ON ticket_pagos
WHEN (SELECT estado FROM tickets WHERE id = OLD.ticket_id) <> 'abierto'
BEGIN SELECT RAISE(ABORT, 'Ticket no editable'); END;
CREATE TRIGGER trg_pago_lock_del BEFORE DELETE ON ticket_pagos
WHEN (SELECT estado FROM tickets WHERE id = OLD.ticket_id) <> 'abierto'
BEGIN SELECT RAISE(ABORT, 'Ticket no editable'); END;

-- Pago a credito exige cliente en el ticket
CREATE TRIGGER trg_pago_credito_cliente BEFORE INSERT ON ticket_pagos
WHEN NEW.metodo = 'credito' AND (SELECT cliente_id FROM tickets WHERE id = NEW.ticket_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'Venta a credito requiere cliente'); END;

-- Al cerrar un ticket, los pagos deben cubrir exactamente el total
CREATE TRIGGER trg_ticket_cierre_cuadra BEFORE UPDATE OF estado ON tickets
WHEN OLD.estado = 'abierto' AND NEW.estado = 'cerrado'
BEGIN
    SELECT RAISE(ABORT, 'Los pagos no cubren el total del ticket')
    WHERE (SELECT COALESCE(SUM(monto_centavos),0) FROM ticket_pagos WHERE ticket_id = NEW.id)
       <> (SELECT total_centavos FROM v_tickets_totales WHERE ticket_id = NEW.id)
       OR NOT EXISTS (SELECT 1 FROM ticket_detalles WHERE ticket_id = NEW.id);
END;

-- Un ticket cerrado/cancelado no vuelve a abrirse
CREATE TRIGGER trg_ticket_no_reabrir BEFORE UPDATE OF estado ON tickets
WHEN OLD.estado <> 'abierto' AND NEW.estado <> OLD.estado
BEGIN SELECT RAISE(ABORT, 'Estado de ticket final'); END;

-- Devoluciones: ticket cerrado, linea del mismo ticket y sin exceder lo vendido
CREATE TRIGGER trg_devolucion_ticket_cerrado BEFORE INSERT ON devoluciones
WHEN (SELECT aplicando FROM sync_estado) = 0 AND (SELECT estado FROM tickets WHERE id = NEW.ticket_id) <> 'cerrado'
BEGIN SELECT RAISE(ABORT, 'Solo se devuelve sobre tickets cerrados'); END;

CREATE TRIGGER trg_devolucion_detalle_valida BEFORE INSERT ON devolucion_detalles
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    SELECT RAISE(ABORT, 'La linea no pertenece al ticket de la devolucion')
    WHERE (SELECT ticket_id FROM ticket_detalles WHERE id = NEW.ticket_detalle_id)
       <> (SELECT ticket_id FROM devoluciones   WHERE id = NEW.devolucion_id);
    SELECT RAISE(ABORT, 'Cantidad devuelta excede lo vendido')
    WHERE NEW.cantidad > (SELECT cantidad_disponible FROM v_detalle_devuelto WHERE ticket_detalle_id = NEW.ticket_detalle_id);
END;

-- Reembolso a credito exige cliente en el ticket
CREATE TRIGGER trg_devolucion_credito_cliente BEFORE INSERT ON devoluciones
WHEN NEW.metodo_reembolso = 'credito' AND (SELECT cliente_id FROM tickets WHERE id = NEW.ticket_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'Reembolso a credito requiere cliente'); END;

-- Turno cerrado no admite movimientos ni abonos
CREATE TRIGGER trg_mov_turno_abierto BEFORE INSERT ON movimientos_caja
WHEN (SELECT aplicando FROM sync_estado) = 0 AND (SELECT estado FROM turnos_caja WHERE id = NEW.turno_id) <> 'abierto'
BEGIN SELECT RAISE(ABORT, 'El turno no esta abierto'); END;
CREATE TRIGGER trg_abono_turno_abierto BEFORE INSERT ON abonos_clientes
WHEN (SELECT aplicando FROM sync_estado) = 0 AND NEW.turno_id IS NOT NULL AND (SELECT estado FROM turnos_caja WHERE id = NEW.turno_id) <> 'abierto'
BEGIN SELECT RAISE(ABORT, 'El turno no esta abierto'); END;

-- =====================================================================
-- Preferencias de la tienda (clave-valor). Viven en la BD para viajar con
-- los respaldos; lo propio de cada PC (impresora) sigue en config.json.
-- =====================================================================
CREATE TABLE ajustes (
    clave TEXT PRIMARY KEY,
    valor TEXT NOT NULL
);

-- =====================================================================
-- 12. SINCRONIZACION LOCAL (v5). Sin red todavia: solo cola de cambios, contadores de ids y estado.
--     Globales (se sincronizan): clave `negocio_*` de ajustes. Locales de cada PC: `impresora_*` y `cajon_*`.
-- =====================================================================
-- Estado de sincronizacion de ESTA base (una sola fila). `aplicando` = 1 mientras se aplican cambios bajados
-- de la nube: los triggers de captura no encolan lo que no escribio esta terminal. `epoca` cambia al restaurar un
-- respaldo (el servidor sabe que los contadores pudieron retroceder).
CREATE TABLE sync_estado (
    id          INTEGER PRIMARY KEY CHECK (id = 1),
    aplicando   INTEGER NOT NULL DEFAULT 0 CHECK (aplicando IN (0,1)),
    ultimo_seq  INTEGER NOT NULL DEFAULT 0,
    epoca       TEXT    NOT NULL,
    ultimo_ok   TEXT,
    -- v6: lo ultimo que bajo `sync_pull` (para Configuracion > Sincronizacion) y un aviso informativo
    -- (p. ej. contadores adelantados tras restaurar un respaldo) hasta que alguien lo descarte.
    ultimo_pull          TEXT,
    ultimo_pull_cambios  INTEGER NOT NULL DEFAULT 0,
    bajados_total        INTEGER NOT NULL DEFAULT 0,
    aviso                TEXT
);
INSERT INTO sync_estado (id, epoca) VALUES (1, lower(hex(randomblob(8))));

-- Cola de cambios por subir: una fila por (tabla, fila). `alcance` solo distingue en `productos` los cambios de
-- precios ('precios') de los de la ficha ('ficha'); 'precios' se promueve a 'ficha', nunca al reves.
CREATE TABLE sync_pendiente (
    tabla        TEXT    NOT NULL,
    fila_id      INTEGER NOT NULL,
    alcance      TEXT    NOT NULL DEFAULT 'ficha' CHECK (alcance IN ('ficha','precios')),
    encolado_en  TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
    PRIMARY KEY (tabla, fila_id)
) WITHOUT ROWID;

-- Ultimo contador local usado por tabla (ids globales: terminal_id * 2^40 + n). Ver electron/db/identidad.ts.
CREATE TABLE sync_contadores (
    tabla        TEXT    PRIMARY KEY,
    terminal_id  INTEGER NOT NULL,
    ultimo       INTEGER NOT NULL
) WITHOUT ROWID;

-- Choques que el servidor no pudo resolver solo (codigo de barras repetido, variante repetida, ...).
CREATE TABLE sync_conflictos (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    tabla      TEXT    NOT NULL,
    fila_id    INTEGER,
    tipo       TEXT    NOT NULL,
    detalle    TEXT,
    creado_en  TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
    resuelto   INTEGER NOT NULL DEFAULT 0 CHECK (resuelto IN (0,1))
);

-- ---------------------------------------------------------------------
-- Captura de cambios (outbox). Corren dentro de la misma transaccion que el cambio.
-- Los tickets abiertos son borradores locales: solo viajan al cerrarse o cancelarse.
-- La existencia (`inventario_actual`) nunca se sube como valor: viaja el delta del kardex.
-- ---------------------------------------------------------------------
CREATE TRIGGER trg_sync_historial_inventario_ins AFTER INSERT ON historial_inventario
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id) VALUES ('historial_inventario', NEW.id) ON CONFLICT (tabla, fila_id) DO NOTHING;
END;

CREATE TRIGGER trg_sync_movimientos_caja_ins AFTER INSERT ON movimientos_caja
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id) VALUES ('movimientos_caja', NEW.id) ON CONFLICT (tabla, fila_id) DO NOTHING;
END;

CREATE TRIGGER trg_sync_abonos_clientes_ins AFTER INSERT ON abonos_clientes
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id) VALUES ('abonos_clientes', NEW.id) ON CONFLICT (tabla, fila_id) DO NOTHING;
END;

CREATE TRIGGER trg_sync_devoluciones_ins AFTER INSERT ON devoluciones
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id) VALUES ('devoluciones', NEW.id) ON CONFLICT (tabla, fila_id) DO NOTHING;
END;

CREATE TRIGGER trg_sync_turnos_caja_ins AFTER INSERT ON turnos_caja
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id) VALUES ('turnos_caja', NEW.id) ON CONFLICT (tabla, fila_id) DO NOTHING;
END;

CREATE TRIGGER trg_sync_turnos_caja_cierre AFTER UPDATE OF estado ON turnos_caja
WHEN (SELECT aplicando FROM sync_estado) = 0 AND NEW.estado = 'cerrado' AND OLD.estado <> 'cerrado'
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id) VALUES ('turnos_caja', NEW.id) ON CONFLICT (tabla, fila_id) DO NOTHING;
END;

CREATE TRIGGER trg_sync_tickets_final AFTER UPDATE OF estado ON tickets
WHEN (SELECT aplicando FROM sync_estado) = 0 AND OLD.estado = 'abierto' AND NEW.estado IN ('cerrado','cancelado')
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id) VALUES ('tickets', NEW.id) ON CONFLICT (tabla, fila_id) DO NOTHING;
END;

CREATE TRIGGER trg_sync_marcas_ins AFTER INSERT ON marcas
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id) VALUES ('marcas', NEW.id) ON CONFLICT (tabla, fila_id) DO NOTHING;
END;

CREATE TRIGGER trg_sync_marcas_upd AFTER UPDATE ON marcas
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id) VALUES ('marcas', NEW.id) ON CONFLICT (tabla, fila_id) DO NOTHING;
END;

CREATE TRIGGER trg_sync_departamentos_ins AFTER INSERT ON departamentos
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id) VALUES ('departamentos', NEW.id) ON CONFLICT (tabla, fila_id) DO NOTHING;
END;

CREATE TRIGGER trg_sync_departamentos_upd AFTER UPDATE ON departamentos
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id) VALUES ('departamentos', NEW.id) ON CONFLICT (tabla, fila_id) DO NOTHING;
END;

CREATE TRIGGER trg_sync_proveedores_ins AFTER INSERT ON proveedores
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id) VALUES ('proveedores', NEW.id) ON CONFLICT (tabla, fila_id) DO NOTHING;
END;

CREATE TRIGGER trg_sync_proveedores_upd AFTER UPDATE ON proveedores
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id) VALUES ('proveedores', NEW.id) ON CONFLICT (tabla, fila_id) DO NOTHING;
END;

CREATE TRIGGER trg_sync_productos_familia_ins AFTER INSERT ON productos_familia
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id) VALUES ('productos_familia', NEW.id) ON CONFLICT (tabla, fila_id) DO NOTHING;
END;

CREATE TRIGGER trg_sync_productos_familia_upd AFTER UPDATE ON productos_familia
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id) VALUES ('productos_familia', NEW.id) ON CONFLICT (tabla, fila_id) DO NOTHING;
END;

CREATE TRIGGER trg_sync_clientes_ins AFTER INSERT ON clientes
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id) VALUES ('clientes', NEW.id) ON CONFLICT (tabla, fila_id) DO NOTHING;
END;

CREATE TRIGGER trg_sync_clientes_upd AFTER UPDATE ON clientes
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id) VALUES ('clientes', NEW.id) ON CONFLICT (tabla, fila_id) DO NOTHING;
END;

CREATE TRIGGER trg_sync_usuarios_ins AFTER INSERT ON usuarios
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id) VALUES ('usuarios', NEW.id) ON CONFLICT (tabla, fila_id) DO NOTHING;
END;

CREATE TRIGGER trg_sync_usuarios_upd AFTER UPDATE ON usuarios
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id) VALUES ('usuarios', NEW.id) ON CONFLICT (tabla, fila_id) DO NOTHING;
END;

CREATE TRIGGER trg_sync_productos_ins AFTER INSERT ON productos
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id, alcance) VALUES ('productos', NEW.id, 'ficha') ON CONFLICT (tabla, fila_id) DO UPDATE SET alcance = 'ficha';
END;

CREATE TRIGGER trg_sync_productos_precios AFTER UPDATE ON productos
WHEN (SELECT aplicando FROM sync_estado) = 0 AND (OLD.precio_costo_centavos IS NOT NEW.precio_costo_centavos OR OLD.precio_venta_centavos IS NOT NEW.precio_venta_centavos
        OR OLD.precio_mayoreo_centavos IS NOT NEW.precio_mayoreo_centavos OR OLD.cantidad_mayoreo IS NOT NEW.cantidad_mayoreo)
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id, alcance) VALUES ('productos', NEW.id, 'precios') ON CONFLICT (tabla, fila_id) DO NOTHING;
END;

CREATE TRIGGER trg_sync_productos_ficha AFTER UPDATE ON productos
WHEN (SELECT aplicando FROM sync_estado) = 0 AND (OLD.familia_id IS NOT NEW.familia_id OR OLD.presentacion_cantidad IS NOT NEW.presentacion_cantidad
        OR OLD.presentacion_unidad IS NOT NEW.presentacion_unidad OR OLD.presentacion IS NOT NEW.presentacion
        OR OLD.sabor IS NOT NEW.sabor OR OLD.inventario_minimo IS NOT NEW.inventario_minimo
        OR OLD.inventario_maximo IS NOT NEW.inventario_maximo OR OLD.es_acceso_rapido IS NOT NEW.es_acceso_rapido
        OR OLD.activo IS NOT NEW.activo OR OLD.eliminado IS NOT NEW.eliminado)
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id, alcance) VALUES ('productos', NEW.id, 'ficha') ON CONFLICT (tabla, fila_id) DO UPDATE SET alcance = 'ficha';
END;

CREATE TRIGGER trg_sync_producto_codigos_ins AFTER INSERT ON producto_codigos
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id, alcance) VALUES ('productos', NEW.producto_id, 'ficha') ON CONFLICT (tabla, fila_id) DO UPDATE SET alcance = 'ficha';
END;

CREATE TRIGGER trg_sync_producto_codigos_del AFTER DELETE ON producto_codigos
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id, alcance) VALUES ('productos', OLD.producto_id, 'ficha') ON CONFLICT (tabla, fila_id) DO UPDATE SET alcance = 'ficha';
END;

CREATE TRIGGER trg_sync_producto_codigos_upd AFTER UPDATE ON producto_codigos
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id, alcance) VALUES ('productos', NEW.producto_id, 'ficha') ON CONFLICT (tabla, fila_id) DO UPDATE SET alcance = 'ficha';
END;

CREATE TRIGGER trg_sync_producto_impuestos_ins AFTER INSERT ON producto_impuestos
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id, alcance) VALUES ('productos', NEW.producto_id, 'ficha') ON CONFLICT (tabla, fila_id) DO UPDATE SET alcance = 'ficha';
END;

CREATE TRIGGER trg_sync_producto_impuestos_del AFTER DELETE ON producto_impuestos
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id, alcance) VALUES ('productos', OLD.producto_id, 'ficha') ON CONFLICT (tabla, fila_id) DO UPDATE SET alcance = 'ficha';
END;

CREATE TRIGGER trg_sync_producto_proveedores_ins AFTER INSERT ON producto_proveedores
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id, alcance) VALUES ('productos', NEW.producto_id, 'ficha') ON CONFLICT (tabla, fila_id) DO UPDATE SET alcance = 'ficha';
END;

CREATE TRIGGER trg_sync_producto_proveedores_del AFTER DELETE ON producto_proveedores
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id, alcance) VALUES ('productos', OLD.producto_id, 'ficha') ON CONFLICT (tabla, fila_id) DO UPDATE SET alcance = 'ficha';
END;

CREATE TRIGGER trg_sync_producto_proveedores_upd AFTER UPDATE ON producto_proveedores
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id, alcance) VALUES ('productos', NEW.producto_id, 'ficha') ON CONFLICT (tabla, fila_id) DO UPDATE SET alcance = 'ficha';
END;

CREATE TRIGGER trg_sync_promociones_cantidad_ins AFTER INSERT ON promociones_cantidad
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id, alcance) VALUES ('productos', NEW.producto_id, 'ficha') ON CONFLICT (tabla, fila_id) DO UPDATE SET alcance = 'ficha';
END;

CREATE TRIGGER trg_sync_promociones_cantidad_del AFTER DELETE ON promociones_cantidad
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id, alcance) VALUES ('productos', OLD.producto_id, 'ficha') ON CONFLICT (tabla, fila_id) DO UPDATE SET alcance = 'ficha';
END;

CREATE TRIGGER trg_sync_promociones_cantidad_upd AFTER UPDATE ON promociones_cantidad
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id, alcance) VALUES ('productos', NEW.producto_id, 'ficha') ON CONFLICT (tabla, fila_id) DO UPDATE SET alcance = 'ficha';
END;

CREATE TRIGGER trg_sync_producto_componentes_ins AFTER INSERT ON producto_componentes
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id, alcance) VALUES ('productos', NEW.paquete_id, 'ficha') ON CONFLICT (tabla, fila_id) DO UPDATE SET alcance = 'ficha';
END;

CREATE TRIGGER trg_sync_producto_componentes_del AFTER DELETE ON producto_componentes
WHEN (SELECT aplicando FROM sync_estado) = 0
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id, alcance) VALUES ('productos', OLD.paquete_id, 'ficha') ON CONFLICT (tabla, fila_id) DO UPDATE SET alcance = 'ficha';
END;

CREATE TRIGGER trg_sync_ajustes_ins AFTER INSERT ON ajustes
WHEN (SELECT aplicando FROM sync_estado) = 0 AND NEW.clave LIKE 'negocio\_%' ESCAPE '\'
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id) VALUES ('ajustes', NEW.rowid) ON CONFLICT (tabla, fila_id) DO NOTHING;
END;

CREATE TRIGGER trg_sync_ajustes_upd AFTER UPDATE ON ajustes
WHEN (SELECT aplicando FROM sync_estado) = 0 AND NEW.clave LIKE 'negocio\_%' ESCAPE '\'
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id) VALUES ('ajustes', NEW.rowid) ON CONFLICT (tabla, fila_id) DO NOTHING;
END;
