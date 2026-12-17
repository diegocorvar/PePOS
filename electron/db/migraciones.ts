// =====================================================================
// Migraciones de bases existentes (las bases nuevas se crean con schema.sql).
// Cada migracion es una foto congelada: NO debe cambiar aunque schema.sql
// evolucione despues.
// =====================================================================
import type { DB } from './connection';

/**
 * v1 -> v2: productos se divide en productos_familia (atributos compartidos) y
 * productos (variante: presentacion + sabor, precios, existencia).
 *
 * Cada producto existente se convierte en una familia de una sola variante con
 * el MISMO id, asi tickets, kardex, codigos, impuestos, proveedores, promociones
 * y paquetes siguen apuntando al mismo producto_id sin tocarlos.
 *
 * Procedimiento oficial de SQLite para cambiar una tabla con llaves foraneas
 * entrantes: foreign_keys OFF (fuera de la transaccion), tabla nueva, copia,
 * DROP + RENAME, foreign_key_check y COMMIT.
 */
const SQL_V2 = `
DROP VIEW IF EXISTS v_productos_busqueda;
DROP VIEW IF EXISTS v_productos;

CREATE TABLE productos_familia (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre               TEXT    NOT NULL,
    marca_id             INTEGER REFERENCES marcas(id)        ON DELETE SET NULL ON UPDATE CASCADE,
    departamento_id      INTEGER REFERENCES departamentos(id) ON DELETE SET NULL ON UPDATE CASCADE,
    tipo_venta           TEXT    NOT NULL DEFAULT 'unidad'
                         CHECK (tipo_venta IN ('unidad','granel','paquete')),
    unidad_medida_id     INTEGER NOT NULL REFERENCES unidades_medida(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    controla_inventario  INTEGER NOT NULL DEFAULT 1 CHECK (controla_inventario IN (0,1)),
    activo               INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0,1)),
    creado_en            TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);

INSERT INTO productos_familia (id, nombre, marca_id, departamento_id, tipo_venta, unidad_medida_id,
                               controla_inventario, activo, creado_en)
SELECT id, descripcion, marca_id, departamento_id, tipo_venta, unidad_medida_id, controla_inventario, 1, actualizado_en
FROM productos;

CREATE TABLE productos_v2 (
    id                       INTEGER PRIMARY KEY AUTOINCREMENT,
    familia_id               INTEGER NOT NULL REFERENCES productos_familia(id) ON DELETE CASCADE ON UPDATE CASCADE,
    presentacion             TEXT,
    sabor                    TEXT,
    precio_costo_centavos    INTEGER NOT NULL DEFAULT 0 CHECK (precio_costo_centavos    >= 0),
    precio_venta_centavos    INTEGER NOT NULL DEFAULT 0 CHECK (precio_venta_centavos    >= 0),
    precio_mayoreo_centavos  INTEGER NOT NULL DEFAULT 0 CHECK (precio_mayoreo_centavos  >= 0),
    cantidad_mayoreo         REAL    NOT NULL DEFAULT 0 CHECK (cantidad_mayoreo >= 0),
    inventario_actual        REAL    NOT NULL DEFAULT 0,
    inventario_minimo        REAL    NOT NULL DEFAULT 0 CHECK (inventario_minimo >= 0),
    inventario_maximo        REAL    NOT NULL DEFAULT 0 CHECK (inventario_maximo >= 0),
    es_acceso_rapido         INTEGER NOT NULL DEFAULT 0 CHECK (es_acceso_rapido IN (0,1)),
    activo                   INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0,1)),
    actualizado_en           TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
    CHECK (inventario_maximo = 0 OR inventario_maximo >= inventario_minimo)
);

INSERT INTO productos_v2 (id, familia_id, presentacion, sabor, precio_costo_centavos, precio_venta_centavos,
                          precio_mayoreo_centavos, cantidad_mayoreo, inventario_actual, inventario_minimo,
                          inventario_maximo, es_acceso_rapido, activo, actualizado_en)
SELECT id, id, presentacion, NULL, precio_costo_centavos, precio_venta_centavos,
       precio_mayoreo_centavos, cantidad_mayoreo, inventario_actual, inventario_minimo,
       inventario_maximo, es_acceso_rapido, activo, actualizado_en
FROM productos;

DROP TABLE productos;
ALTER TABLE productos_v2 RENAME TO productos;

CREATE UNIQUE INDEX uq_productos_variante
    ON productos(familia_id, COALESCE(lower(presentacion), ''), COALESCE(lower(sabor), ''));
CREATE INDEX idx_familia_nombre       ON productos_familia(nombre COLLATE NOCASE);
CREATE INDEX idx_familia_departamento ON productos_familia(departamento_id);
CREATE INDEX idx_familia_marca        ON productos_familia(marca_id);
CREATE INDEX idx_productos_rapido     ON productos(es_acceso_rapido) WHERE es_acceso_rapido = 1;

CREATE TRIGGER trg_productos_actualizado AFTER UPDATE ON productos
WHEN NEW.actualizado_en = OLD.actualizado_en
BEGIN
    UPDATE productos SET actualizado_en = datetime('now','localtime') WHERE id = NEW.id;
END;

CREATE VIEW v_productos AS
SELECT p.id, p.familia_id, f.nombre, f.marca_id, f.departamento_id, f.tipo_venta, f.unidad_medida_id,
       f.controla_inventario, p.presentacion, p.sabor, p.precio_costo_centavos, p.precio_venta_centavos,
       p.precio_mayoreo_centavos, p.cantidad_mayoreo, p.inventario_actual, p.inventario_minimo,
       p.inventario_maximo, p.es_acceso_rapido, p.activo AS variante_activa, f.activo AS familia_activa,
       (p.activo = 1 AND f.activo = 1) AS activo, p.actualizado_en
FROM productos p
JOIN productos_familia f ON f.id = p.familia_id;

CREATE VIEW v_productos_busqueda AS
SELECT p.id AS producto_id,
       p.familia_id,
       trim(COALESCE(m.nombre || ' ', '') || f.nombre || COALESCE(' ' || p.presentacion, '')
            || COALESCE(' · ' || p.sabor, '')) AS nombre_completo,
       m.nombre AS marca,
       f.nombre AS familia,
       p.presentacion,
       p.sabor,
       f.tipo_venta,
       p.precio_venta_centavos,
       p.inventario_actual AS stock,
       p.es_acceso_rapido,
       (p.activo = 1 AND f.activo = 1) AS activo,
       (SELECT c.codigo_barras FROM producto_codigos c
        WHERE c.producto_id = p.id AND c.es_principal = 1) AS codigo_principal,
       (SELECT group_concat(c.codigo_barras, ' ') FROM producto_codigos c
        WHERE c.producto_id = p.id) AS codigos_barras
FROM productos p
JOIN productos_familia f ON f.id = p.familia_id
LEFT JOIN marcas m ON m.id = f.marca_id;
`;

/** Copia consistente del archivo antes de migrar (VACUUM INTO no puede ir dentro de una transaccion). */
function respaldar(db: DB, rutaBd: string, version: number): string {
  const sello = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const destino = `${rutaBd}.antes-v${version}-${sello}.bak`;
  db.exec(`VACUUM INTO '${destino.replace(/'/g, "''")}'`);
  return destino;
}

export function migrarAFamilias(db: DB, rutaBd: string): void {
  respaldar(db, rutaBd, 2);
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      db.exec(SQL_V2);
      const fallas = db.pragma('foreign_key_check') as unknown[];
      if (fallas.length > 0) {
        throw new Error(`La migracion a familias dejo ${fallas.length} referencia(s) rotas; se revirtio sin cambios`);
      }
    })();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

// ---------------------------------------------------------------------
// v2 -> v3: presentacion estructurada (cantidad numerica + unidad)
// ---------------------------------------------------------------------
// Foto congelada del analizador: NO importa src/utils/presentacion.ts para que
// esta migracion no cambie si ese archivo evoluciona.
const UNIDADES_V3: Record<string, string> = {
  g: 'g', gr: 'g', grs: 'g', gramo: 'g', gramos: 'g',
  kg: 'kg', kgs: 'kg', kilo: 'kg', kilos: 'kg',
  ml: 'ml', mililitro: 'ml', mililitros: 'ml',
  l: 'L', lt: 'L', lts: 'L', litro: 'L', litros: 'L',
  pza: 'pza', pzas: 'pza', pz: 'pza', pieza: 'pza', piezas: 'pza',
  paq: 'paq', paquete: 'paq', paquetes: 'paq',
  sobre: 'sobre', sobres: 'sobre',
  lata: 'lata', latas: 'lata',
  botella: 'botella', botellas: 'botella',
  rollo: 'rollo', rollos: 'rollo',
};

function parsearV3(texto: string): { cantidad: number; unidad: string; canonico: string } | null {
  const m = /^\s*(\d+(?:[.,]\d+)?)\s*([A-Za-z]+)\s*$/.exec(texto);
  if (!m) return null;
  const unidad = UNIDADES_V3[m[2].toLowerCase()];
  const cantidad = Math.round(Number(m[1].replace(',', '.')) * 1000) / 1000;
  if (!unidad || !(cantidad > 0) || cantidad > 100000) return null;
  return { cantidad, unidad, canonico: `${cantidad} ${unidad}` };
}

/**
 * Agrega presentacion_cantidad / presentacion_unidad y rellena las existentes
 * cuando `presentacion` es "numero + unidad" ("250 ml" -> 250 + 'ml'; "1 lt" -> 1 + 'L').
 * El texto se reescribe a su forma canonica ("600ML" -> "600 ml") salvo que choque con otra
 * variante de la misma familia (indice unico): en ese caso solo se conserva tal cual.
 * Lo que no cumple el patron ("Familiar", "2 bolillos + leche 1 L") queda como texto libre.
 */
export function migrarPresentacionEstructurada(db: DB, rutaBd: string): void {
  respaldar(db, rutaBd, 3);
  db.transaction(() => {
    db.exec(`
      ALTER TABLE productos ADD COLUMN presentacion_cantidad REAL
          CHECK (presentacion_cantidad IS NULL OR presentacion_cantidad > 0);
      ALTER TABLE productos ADD COLUMN presentacion_unidad TEXT;
    `);
    const filas = db
      .prepare('SELECT id, familia_id, presentacion, sabor FROM productos WHERE presentacion IS NOT NULL ORDER BY id')
      .all() as { id: number; familia_id: number; presentacion: string; sabor: string | null }[];
    const clave = (familia: number, pres: string, sabor: string | null) =>
      `${familia}|${pres.toLowerCase()}|${(sabor ?? '').toLowerCase()}`;
    const usadas = new Set(filas.map((f) => clave(f.familia_id, f.presentacion, f.sabor)));
    const poner = db.prepare('UPDATE productos SET presentacion_cantidad = ?, presentacion_unidad = ?, presentacion = ? WHERE id = ?');
    for (const f of filas) {
      const p = parsearV3(f.presentacion);
      if (!p) continue;
      let texto = f.presentacion;
      if (p.canonico !== f.presentacion) {
        const nueva = clave(f.familia_id, p.canonico, f.sabor);
        const actual = clave(f.familia_id, f.presentacion, f.sabor);
        if (nueva === actual || !usadas.has(nueva)) {
          usadas.delete(actual);
          usadas.add(nueva);
          texto = p.canonico;
        }
      }
      poner.run(p.cantidad, p.unidad, texto, f.id);
    }
  })();
}

// ---------------------------------------------------------------------
// v3 -> v4: preferencias de la tienda (clave-valor)
// ---------------------------------------------------------------------
export function migrarAjustes(db: DB, rutaBd: string): void {
  respaldar(db, rutaBd, 4);
  db.exec('CREATE TABLE ajustes (clave TEXT PRIMARY KEY, valor TEXT NOT NULL)');
}

// ---------------------------------------------------------------------
// v4 -> v5: sincronizacion multi-caja (sin red todavia)
// ---------------------------------------------------------------------
// Foto congelada: ids globales, borrado logico en catalogo (`eliminado`), folios por serie, conteo fisico en el
// kardex y la cola local de cambios (sync_*) con sus triggers de captura. Las bases existentes siguen siendo la
// terminal 0 / serie 'A': ningun id cambia.
const SQL_V5_ESTRUCTURA = `
-- Catalogo: borrado logico
ALTER TABLE departamentos     ADD COLUMN eliminado INTEGER NOT NULL DEFAULT 0 CHECK (eliminado IN (0,1));
ALTER TABLE marcas            ADD COLUMN eliminado INTEGER NOT NULL DEFAULT 0 CHECK (eliminado IN (0,1));
ALTER TABLE proveedores       ADD COLUMN eliminado INTEGER NOT NULL DEFAULT 0 CHECK (eliminado IN (0,1));
ALTER TABLE productos_familia ADD COLUMN eliminado INTEGER NOT NULL DEFAULT 0 CHECK (eliminado IN (0,1));
ALTER TABLE productos         ADD COLUMN eliminado INTEGER NOT NULL DEFAULT 0 CHECK (eliminado IN (0,1));
ALTER TABLE historial_inventario ADD COLUMN conteo REAL;

DROP INDEX uq_productos_variante;
CREATE UNIQUE INDEX uq_productos_variante
    ON productos(familia_id, COALESCE(lower(presentacion), ''), COALESCE(lower(sabor), '')) WHERE eliminado = 0;

-- producto_codigos: el UNIQUE de columna pasa a indice parcial (las lapidas no estorban)
CREATE TABLE producto_codigos_v5 (
    id                       INTEGER PRIMARY KEY AUTOINCREMENT,
    producto_id              INTEGER NOT NULL REFERENCES productos(id) ON DELETE CASCADE ON UPDATE CASCADE,
    codigo_barras            TEXT    NOT NULL,
    descripcion_presentacion TEXT,
    factor_conversion        REAL    NOT NULL DEFAULT 1 CHECK (factor_conversion > 0),
    precio_venta_centavos    INTEGER CHECK (precio_venta_centavos >= 0),
    es_principal             INTEGER NOT NULL DEFAULT 0 CHECK (es_principal IN (0,1)),
    eliminado                INTEGER NOT NULL DEFAULT 0 CHECK (eliminado IN (0,1))
);
INSERT INTO producto_codigos_v5 (id, producto_id, codigo_barras, descripcion_presentacion, factor_conversion,
                                 precio_venta_centavos, es_principal, eliminado)
SELECT id, producto_id, codigo_barras, descripcion_presentacion, factor_conversion, precio_venta_centavos, es_principal, 0
FROM producto_codigos;
DROP TABLE producto_codigos;
ALTER TABLE producto_codigos_v5 RENAME TO producto_codigos;
CREATE UNIQUE INDEX uq_codigo_barras ON producto_codigos(codigo_barras) WHERE eliminado = 0;
CREATE UNIQUE INDEX uq_producto_codigo_principal ON producto_codigos(producto_id) WHERE es_principal = 1 AND eliminado = 0;
CREATE INDEX idx_codigos_producto ON producto_codigos(producto_id);

-- tickets: folio consecutivo POR serie (UNIQUE(serie, folio)); los existentes son de la serie 'A'
CREATE TABLE tickets_v5 (
    id                    INTEGER PRIMARY KEY AUTOINCREMENT,
    folio                 INTEGER,
    serie                 TEXT    NOT NULL DEFAULT 'A',
    turno_id              INTEGER NOT NULL REFERENCES turnos_caja(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    cajero_id             INTEGER NOT NULL REFERENCES usuarios(id)    ON DELETE RESTRICT ON UPDATE CASCADE,
    cliente_id            INTEGER REFERENCES clientes(id)             ON DELETE RESTRICT ON UPDATE CASCADE,
    alias_espera          TEXT,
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
INSERT INTO tickets_v5 (id, folio, serie, turno_id, cajero_id, cliente_id, alias_espera, estado, creado_en,
                        cerrado_en, cancelado_en, cancelado_por_id, motivo_cancelacion, notas)
SELECT id, folio, 'A', turno_id, cajero_id, cliente_id, alias_espera, estado, creado_en,
       cerrado_en, cancelado_en, cancelado_por_id, motivo_cancelacion, notas
FROM tickets;
DROP TABLE tickets;
ALTER TABLE tickets_v5 RENAME TO tickets;
CREATE INDEX idx_tickets_abiertos ON tickets(turno_id) WHERE estado = 'abierto';
CREATE INDEX idx_tickets_turno    ON tickets(turno_id, estado);
CREATE INDEX idx_tickets_cliente  ON tickets(cliente_id) WHERE cliente_id IS NOT NULL;
CREATE INDEX idx_tickets_creado   ON tickets(creado_en);
`;

const SQL_V5_ARTICULO_COMUN = `
-- Articulo comun interno con ids reservados (-1) solo si la base aun no lo tiene (una base existente conserva el suyo)
INSERT INTO productos_familia (id, nombre, tipo_venta, unidad_medida_id, controla_inventario, activo)
SELECT -1, 'Articulo comun', 'unidad', (SELECT id FROM unidades_medida WHERE clave = 'PZA'), 0, 0
WHERE NOT EXISTS (SELECT 1 FROM producto_codigos WHERE codigo_barras = '__ARTICULO_COMUN__');
INSERT INTO productos (id, familia_id, activo)
SELECT -1, -1, 0 WHERE NOT EXISTS (SELECT 1 FROM producto_codigos WHERE codigo_barras = '__ARTICULO_COMUN__');
INSERT INTO producto_codigos (id, producto_id, codigo_barras, descripcion_presentacion, es_principal)
SELECT -1, -1, '__ARTICULO_COMUN__', 'Pieza', 1 WHERE NOT EXISTS (SELECT 1 FROM producto_codigos WHERE codigo_barras = '__ARTICULO_COMUN__');
`;

const SQL_V5_VISTAS_PRODUCTOS = `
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
`;

const SQL_V5_SINCRONIZACION = `
-- Estado de sincronizacion de ESTA base (una sola fila). \`aplicando\` = 1 mientras se aplican cambios bajados
-- de la nube: los triggers de captura no encolan lo que no escribio esta terminal. \`epoca\` cambia al restaurar un
-- respaldo (el servidor sabe que los contadores pudieron retroceder).
CREATE TABLE sync_estado (
    id          INTEGER PRIMARY KEY CHECK (id = 1),
    aplicando   INTEGER NOT NULL DEFAULT 0 CHECK (aplicando IN (0,1)),
    ultimo_seq  INTEGER NOT NULL DEFAULT 0,
    epoca       TEXT    NOT NULL,
    ultimo_ok   TEXT
);
INSERT INTO sync_estado (id, epoca) VALUES (1, lower(hex(randomblob(8))));

-- Cola de cambios por subir: una fila por (tabla, fila). \`alcance\` solo distingue en \`productos\` los cambios de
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
-- La existencia (\`inventario_actual\`) nunca se sube como valor: viaja el delta del kardex.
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
WHEN (SELECT aplicando FROM sync_estado) = 0 AND NEW.clave LIKE 'negocio\\_%' ESCAPE '\\'
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id) VALUES ('ajustes', NEW.rowid) ON CONFLICT (tabla, fila_id) DO NOTHING;
END;

CREATE TRIGGER trg_sync_ajustes_upd AFTER UPDATE ON ajustes
WHEN (SELECT aplicando FROM sync_estado) = 0 AND NEW.clave LIKE 'negocio\\_%' ESCAPE '\\'
BEGIN
    INSERT INTO sync_pendiente (tabla, fila_id) VALUES ('ajustes', NEW.rowid) ON CONFLICT (tabla, fila_id) DO NOTHING;
END;
`;

/** Vistas que v5 reemplaza (el resto de vistas y triggers se vuelve a crear tal cual estaban). */
const VISTAS_REEMPLAZADAS_V5 = new Set(['v_productos', 'v_productos_busqueda']);

/**
 * Reconstruye `tickets` y `producto_codigos` (un UNIQUE de columna no se puede quitar) con el procedimiento oficial
 * de SQLite: foreign_keys OFF, tabla nueva, copia, DROP + RENAME, foreign_key_check y COMMIT. Antes de tocar nada
 * se guarda el SQL de todas las vistas y triggers y se descartan: al final se recrean sin cambios (salvo las dos
 * vistas de productos, que ahora conocen `eliminado`).
 */
export function migrarSincronizacion(db: DB, rutaBd: string): void {
  respaldar(db, rutaBd, 5);
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      const objetos = db
        .prepare("SELECT type, name, sql FROM sqlite_master WHERE type IN ('view','trigger') AND sql IS NOT NULL ORDER BY rowid")
        .all() as { type: 'view' | 'trigger'; name: string; sql: string }[];
      for (const o of objetos) db.exec(`DROP ${o.type === 'view' ? 'VIEW' : 'TRIGGER'} IF EXISTS "${o.name}"`);

      db.exec(SQL_V5_ESTRUCTURA);
      db.exec(SQL_V5_ARTICULO_COMUN);
      db.exec(SQL_V5_VISTAS_PRODUCTOS);
      for (const o of objetos) if (o.type === 'view' && !VISTAS_REEMPLAZADAS_V5.has(o.name)) db.exec(o.sql);
      for (const o of objetos) if (o.type === 'trigger') db.exec(o.sql);
      db.exec(SQL_V5_SINCRONIZACION);

      const fallas = db.pragma('foreign_key_check') as unknown[];
      if (fallas.length > 0) {
        throw new Error(`La migracion a v5 dejo ${fallas.length} referencia(s) rotas; se revirtio sin cambios`);
      }
    })();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}


// ---------------------------------------------------------------------
// v6: la nube puede entregar datos que la regla de integridad de otra caja ya valido (ticket de un turno que ya
// cerro, devolucion de una linea vendida en otra PC, ...). Los triggers de integridad se omiten solo mientras
// `sync_estado.aplicando = 1`; para las ediciones normales del cajero siguen igual. El texto es identico al de schema.sql.
// ---------------------------------------------------------------------
const TRIGGERS_V6 = `
CREATE TRIGGER trg_ticket_turno_abierto BEFORE INSERT ON tickets
WHEN (SELECT aplicando FROM sync_estado) = 0 AND (SELECT estado FROM turnos_caja WHERE id = NEW.turno_id) <> 'abierto'
BEGIN SELECT RAISE(ABORT, 'El turno no esta abierto'); END;

CREATE TRIGGER trg_det_lock_ins BEFORE INSERT ON ticket_detalles
WHEN (SELECT aplicando FROM sync_estado) = 0 AND (SELECT estado FROM tickets WHERE id = NEW.ticket_id) <> 'abierto'
BEGIN SELECT RAISE(ABORT, 'Ticket no editable'); END;

CREATE TRIGGER trg_detimp_lock_ins BEFORE INSERT ON ticket_detalle_impuestos
WHEN (SELECT aplicando FROM sync_estado) = 0 AND (SELECT t.estado FROM ticket_detalles d JOIN tickets t ON t.id = d.ticket_id WHERE d.id = NEW.ticket_detalle_id) <> 'abierto'
BEGIN SELECT RAISE(ABORT, 'Ticket no editable'); END;

CREATE TRIGGER trg_pago_lock_ins BEFORE INSERT ON ticket_pagos
WHEN (SELECT aplicando FROM sync_estado) = 0 AND (SELECT estado FROM tickets WHERE id = NEW.ticket_id) <> 'abierto'
BEGIN SELECT RAISE(ABORT, 'Ticket no editable'); END;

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

CREATE TRIGGER trg_mov_turno_abierto BEFORE INSERT ON movimientos_caja
WHEN (SELECT aplicando FROM sync_estado) = 0 AND (SELECT estado FROM turnos_caja WHERE id = NEW.turno_id) <> 'abierto'
BEGIN SELECT RAISE(ABORT, 'El turno no esta abierto'); END;

CREATE TRIGGER trg_abono_turno_abierto BEFORE INSERT ON abonos_clientes
WHEN (SELECT aplicando FROM sync_estado) = 0 AND NEW.turno_id IS NOT NULL AND (SELECT estado FROM turnos_caja WHERE id = NEW.turno_id) <> 'abierto'
BEGIN SELECT RAISE(ABORT, 'El turno no esta abierto'); END;
`;

const NOMBRES_TRIGGERS_V6 = ['trg_ticket_turno_abierto', 'trg_det_lock_ins', 'trg_detimp_lock_ins', 'trg_pago_lock_ins', 'trg_devolucion_ticket_cerrado', 'trg_devolucion_detalle_valida', 'trg_mov_turno_abierto', 'trg_abono_turno_abierto'];

/** v5 -> v6: triggers de integridad con la guarda `aplicando` y columnas de estado del `sync_pull` en `sync_estado`. */
export function migrarAplicacionRemota(db: DB, rutaBd: string): void {
  respaldar(db, rutaBd, 6);
  db.transaction(() => {
    for (const n of NOMBRES_TRIGGERS_V6) db.exec(`DROP TRIGGER IF EXISTS "${n}"`);
    db.exec(TRIGGERS_V6);
    const columnas = (db.pragma('table_info(sync_estado)') as { name: string }[]).map((c) => c.name);
    const nuevas: [string, string][] = [
      ['ultimo_pull', 'TEXT'],
      ['ultimo_pull_cambios', 'INTEGER NOT NULL DEFAULT 0'],
      ['bajados_total', 'INTEGER NOT NULL DEFAULT 0'],
      ['aviso', 'TEXT'],
    ];
    for (const [nombre, tipo] of nuevas) if (!columnas.includes(nombre)) db.exec(`ALTER TABLE sync_estado ADD COLUMN ${nombre} ${tipo}`);
  })();
}
