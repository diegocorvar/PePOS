// Migracion v3 -> v4 -> v5 sobre COPIAS de bases reales (data/pos_eleventa.db y, si se indica, otra base en
// user_version 3 con PEPOS_BD_V3_EXTRA=<ruta>) y comparacion contra una base nueva creada con schema.sql.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { closeDatabase, getDb, VERSION_ESQUEMA } from '../electron/db/connection';
import { RAIZ, abrir, baseNueva, carpetaTemporal, cerrarYBorrar, copiarBase } from './ayudas';

const ORIGENES = [path.join(RAIZ, 'data', 'pos_eleventa.db'), process.env.PEPOS_BD_V3_EXTRA ?? ''].filter(
  (r) => r !== '' && fs.existsSync(r),
);

/** Huella por tabla: filas, suma y extremos de id. Si un id cambiara, cambia la huella. */
function huellas(db: Database.Database): Record<string, string> {
  const tablas = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .pluck()
    .all() as string[];
  const r: Record<string, string> = {};
  for (const t of tablas) {
    const cols = (db.pragma(`table_info(${t})`) as { name: string }[]).map((c) => c.name);
    if (!cols.includes('id')) {
      r[t] = String(db.prepare(`SELECT COUNT(*) FROM ${t}`).pluck().get());
      continue;
    }
    const f = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(id),0) s, MIN(id) a, MAX(id) b FROM ${t}`).get() as {
      n: number;
      s: number;
      a: number;
      b: number;
    };
    r[t] = `${f.n}|${f.s}|${f.a}|${f.b}`;
  }
  return r;
}

function totalVentasCentavos(db: Database.Database): number {
  return db
    .prepare("SELECT COALESCE(SUM(v.total_centavos),0) FROM v_tickets_totales v JOIN tickets t ON t.id = v.ticket_id WHERE t.estado = 'cerrado'")
    .pluck()
    .get() as number;
}

for (const origen of ORIGENES) {
  test(`migra ${path.basename(origen)} (user_version 3) a v6 sin perder nada`, () => {
    const carpeta = carpetaTemporal();
    try {
      const ruta = copiarBase(origen, carpeta);
      const antes = new Database(ruta, { readonly: true });
      const versionAntes = antes.pragma('user_version', { simple: true }) as number;
      const huellaAntes = huellas(antes);
      const ventasAntes = totalVentasCentavos(antes);
      const maxFolioAntes = antes.prepare('SELECT MAX(folio) FROM tickets').pluck().get() as number;
      antes.close();
      assert.equal(versionAntes, 3, 'el origen debe estar en user_version 3');

      const db = abrir(ruta);
      assert.equal(db.pragma('user_version', { simple: true }), VERSION_ESQUEMA);
      assert.equal(VERSION_ESQUEMA, 6);
      assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
      assert.deepEqual(db.pragma('foreign_key_check'), []);

      // Respaldos VACUUM INTO previos de cada paso
      const respaldos = fs.readdirSync(carpeta).filter((f) => f.includes('.antes-v'));
      assert.ok(respaldos.some((f) => f.includes('.antes-v4-')), 'respaldo previo a v4');
      assert.ok(respaldos.some((f) => f.includes('.antes-v5-')), 'respaldo previo a v5');
      assert.ok(respaldos.some((f) => f.includes('.antes-v6-')), 'respaldo previo a v6');
      for (const f of respaldos) assert.ok(fs.statSync(path.join(carpeta, f)).size > 0);

      // Ningun id existente cambio y no se perdio ninguna fila
      const huellaDespues = huellas(db);
      for (const [tabla, h] of Object.entries(huellaAntes)) {
        assert.equal(huellaDespues[tabla], h, `huella de ${tabla}`);
      }
      assert.equal(totalVentasCentavos(db), ventasAntes);
      if (path.basename(origen) === 'pos_eleventa.db') assert.equal(totalVentasCentavos(db), 589695547, 'cuadre historico $5,896,955.47');

      // Serie 'A' en todo lo existente y el folio sigue donde iba
      assert.equal(db.prepare("SELECT COUNT(*) FROM tickets WHERE serie <> 'A'").pluck().get(), 0);
      assert.equal(db.prepare("SELECT MAX(folio) FROM tickets WHERE serie = 'A'").pluck().get(), maxFolioAntes);
      assert.throws(
        () => db.prepare("UPDATE tickets SET serie = 'A', folio = ? WHERE id = (SELECT MAX(id) FROM tickets WHERE estado = 'cerrado' AND folio <> ?)").run(maxFolioAntes, maxFolioAntes),
        /UNIQUE/,
      );

      // Infraestructura de sincronizacion lista y vacia
      assert.equal(db.prepare('SELECT COUNT(*) FROM sync_estado').pluck().get(), 1);
      assert.equal(db.prepare('SELECT aplicando FROM sync_estado').pluck().get(), 0);
      assert.match(db.prepare('SELECT epoca FROM sync_estado').pluck().get() as string, /^[0-9a-f]{16}$/);
      assert.equal(db.prepare('SELECT COUNT(*) FROM sync_pendiente').pluck().get(), 0);

      // Articulo comun: conserva el suyo o se crea con el id reservado
      assert.equal(db.prepare("SELECT COUNT(*) FROM producto_codigos WHERE codigo_barras = '__ARTICULO_COMUN__' AND eliminado = 0").pluck().get(), 1);

      // Una segunda apertura no migra de nuevo
      closeDatabase();
      const otra = abrir(ruta);
      assert.equal(otra.pragma('user_version', { simple: true }), 6);
      assert.equal(fs.readdirSync(carpeta).filter((f) => f.includes('.antes-v5-')).length, 1);
    } finally {
      cerrarYBorrar(carpeta);
    }
  });
}

test('la base migrada y la base nueva (schema.sql) tienen la misma estructura', () => {
  if (ORIGENES.length === 0) return; // sin bases de origen no hay migracion que comparar
  const carpeta = carpetaTemporal();
  try {
    const migrada = abrir(copiarBase(ORIGENES[0], carpeta));
    const estructura = (db: Database.Database) => {
      const tablas = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").pluck().all() as string[];
      const cols = Object.fromEntries(
        tablas.map((t) => [
          t,
          (db.pragma(`table_info(${t})`) as { name: string; type: string; notnull: number; pk: number }[]).map(
            (c) => `${c.name}:${c.type}:${c.notnull}:${c.pk}`,
          ),
        ]),
      );
      const objetos = (tipo: string) =>
        db.prepare('SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE ? ORDER BY name').pluck().all(tipo, 'sqlite_%') as string[];
      return { cols, vistas: objetos('view'), triggers: objetos('trigger'), indices: objetos('index') };
    };
    const a = estructura(migrada);
    closeDatabase();
    const { db: nueva } = baseNueva();
    const b = estructura(nueva);
    assert.deepEqual(Object.keys(a.cols), Object.keys(b.cols));
    for (const t of Object.keys(b.cols)) assert.deepEqual(a.cols[t], b.cols[t], `columnas de ${t}`);
    assert.deepEqual(a.vistas, b.vistas);
    assert.deepEqual(a.triggers, b.triggers);
    assert.deepEqual(a.indices, b.indices);
    // Base nueva: articulo comun reservado y cola vacia
    assert.equal(getDb().prepare("SELECT producto_id FROM producto_codigos WHERE codigo_barras = '__ARTICULO_COMUN__'").pluck().get(), -1);
    assert.equal(getDb().prepare('SELECT COUNT(*) FROM sync_pendiente').pluck().get(), 0);
    assert.equal(getDb().pragma('user_version', { simple: true }), 6);
  } finally {
    cerrarYBorrar(carpeta);
  }
});
