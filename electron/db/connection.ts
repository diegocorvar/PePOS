// =====================================================================
// Singleton better-sqlite3 + PRAGMAs + migrador inicial.
// =====================================================================
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { migrarAFamilias, migrarAjustes, migrarPresentacionEstructurada, migrarSincronizacion, migrarAplicacionRemota } from './migraciones';

export type DB = Database.Database;

/**
 * Version del esquema que esta app sabe manejar (PRAGMA user_version).
 * v1: productos plano. v2: productos_familia + variantes (presentacion + sabor).
 * v3: presentacion estructurada. v4: tabla ajustes (preferencias del cajon).
 * v5: sincronizacion multi-caja (ids globales, serie de folios, borrado logico, cola sync_*).
 */
export const VERSION_ESQUEMA = 6;

let instancia: DB | null = null;
let rutaActual = '';

export interface OpcionesConexion {
  /** Ruta absoluta del archivo .db */
  rutaBd: string;
  /** Carpeta donde viven schema.sql, seed.sql y demo.sql */
  carpetaSql: string;
  /** Cargar productos de prueba si la base es nueva */
  cargarDemo: boolean;
  /**
   * Base semilla (empaquetado): si `rutaBd` aun no existe y este archivo si, se copia
   * como base inicial. Nunca se sobrescribe una base existente.
   */
  rutaSemilla?: string;
}

/**
 * Copia la base semilla a `rutaBd` solo si esta no existe. La copia va a un archivo
 * temporal y se renombra al terminar: un corte a medias nunca deja un pos.db truncado.
 * Devuelve true si se copio. Los triggers e indices viajan dentro del archivo .db.
 */
function instalarSemilla(rutaBd: string, rutaSemilla?: string): boolean {
  if (!rutaSemilla || fs.existsSync(rutaBd) || !fs.existsSync(rutaSemilla)) return false;
  const temporal = `${rutaBd}.semilla.tmp`;
  fs.copyFileSync(rutaSemilla, temporal);
  fs.renameSync(temporal, rutaBd);
  return true;
}

export function hayBaseAbierta(): boolean {
  return instancia !== null;
}

export function getDb(): DB {
  if (!instancia) throw new Error('La base de datos no esta inicializada');
  return instancia;
}

// Cache de sentencias preparadas: preparar SQL en cada llamada cuesta CPU
// que en un Core 2 Duo se nota al escanear rapido.
const cacheSentencias = new Map<string, Database.Statement>();

export function sql(texto: string): Database.Statement {
  let sentencia = cacheSentencias.get(texto);
  if (!sentencia) {
    sentencia = getDb().prepare(texto);
    cacheSentencias.set(texto, sentencia);
  }
  return sentencia;
}

/** Ejecuta fn dentro de una transaccion ACID (BEGIN IMMEDIATE). */
export function transaccion<T>(fn: () => T): T {
  return getDb().transaction(fn).immediate();
}

/** Minusculas y sin acentos: "JAMÓN" -> "jamon". Usada como funcion SQL. */
export function normalizarTexto(texto: string): string {
  return texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

export function rutaBaseDatos(): string {
  return rutaActual;
}

/** Los PRAGMA se aplican aqui, en CADA conexion (foreign_keys no persiste). */
function aplicarPragmas(db: DB): void {
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('synchronous = NORMAL'); // seguro con WAL; reduce fsync en discos lentos
  db.pragma('busy_timeout = 5000');
  db.pragma('temp_store = MEMORY');
  db.pragma('cache_size = -8000'); // ~8 MB de cache de paginas (equipo con 4 GB)

  if (db.pragma('foreign_keys', { simple: true }) !== 1) {
    throw new Error('No fue posible activar PRAGMA foreign_keys');
  }
}

function leerSql(carpeta: string, archivo: string): string {
  const ruta = path.join(carpeta, archivo);
  // Las lineas PRAGMA se omiten: journal_mode no puede cambiar dentro de una
  // transaccion y los PRAGMA ya se aplicaron en aplicarPragmas().
  return fs.readFileSync(ruta, 'utf8').replace(/^\s*PRAGMA\s+[^;]*;\s*$/gim, '');
}

function migrar(db: DB, opciones: OpcionesConexion): void {
  const version = db.pragma('user_version', { simple: true }) as number;
  if (version === VERSION_ESQUEMA) return;
  if (version > VERSION_ESQUEMA) {
    throw new Error(
      `La base de datos (esquema v${version}) es mas nueva que esta version de la aplicacion (v${VERSION_ESQUEMA}).`,
    );
  }

  const existeEsquema = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'productos'")
    .pluck()
    .get();

  if (existeEsquema) {
    // Base existente (v1, o creada por el ETL de Eleventa con schema.sql sin
    // user_version): se lleva a la version actual sin volver a sembrar.
    const tieneFamilias = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'productos_familia'")
      .pluck()
      .get();
    if (!tieneFamilias) migrarAFamilias(db, opciones.rutaBd);
    const tienePresentacion = (db.pragma('table_info(productos)') as { name: string }[]).some(
      (c) => c.name === 'presentacion_cantidad',
    );
    if (!tienePresentacion) migrarPresentacionEstructurada(db, opciones.rutaBd);
    const tieneAjustes = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ajustes'").pluck().get();
    if (!tieneAjustes) migrarAjustes(db, opciones.rutaBd);
    const tieneSync = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sync_estado'").pluck().get();
    if (!tieneSync) migrarSincronizacion(db, opciones.rutaBd);
    if (version < 6) migrarAplicacionRemota(db, opciones.rutaBd);
    db.pragma(`user_version = ${VERSION_ESQUEMA}`);
    return;
  }

  const crear = db.transaction(() => {
    db.exec(leerSql(opciones.carpetaSql, 'schema.sql'));
    db.exec(leerSql(opciones.carpetaSql, 'seed.sql'));
    if (opciones.cargarDemo) db.exec(leerSql(opciones.carpetaSql, 'demo.sql'));
    // Los datos iniciales (semilla y demo) no son cambios del usuario: no van a la cola de sincronizacion
    db.exec('DELETE FROM sync_pendiente');
    db.pragma(`user_version = ${VERSION_ESQUEMA}`);
  });
  crear();
}

export function initDatabase(opciones: OpcionesConexion): DB {
  if (instancia) return instancia;

  fs.mkdirSync(path.dirname(opciones.rutaBd), { recursive: true });
  instalarSemilla(opciones.rutaBd, opciones.rutaSemilla);
  const db = new Database(opciones.rutaBd);
  try {
    aplicarPragmas(db);
    db.function('normalizar', { deterministic: true }, (valor: unknown) =>
      typeof valor === 'string' ? normalizarTexto(valor) : valor,
    );
    migrar(db, opciones);
  } catch (error) {
    db.close();
    throw error;
  }
  instancia = db;
  rutaActual = opciones.rutaBd;
  return db;
}

export function closeDatabase(): void {
  if (!instancia) return;
  cacheSentencias.clear();
  try {
    instancia.pragma('wal_checkpoint(TRUNCATE)');
    instancia.pragma('optimize');
  } finally {
    instancia.close();
    instancia = null;
  }
}
