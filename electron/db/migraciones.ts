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
