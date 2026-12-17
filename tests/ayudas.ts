// Utilidades de las pruebas: bases temporales aisladas. Nunca se abre en escritura una base real.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDatabase, getDb, initDatabase, type DB } from '../electron/db/connection';
import { fijarIdentidad, type IdentidadTerminal } from '../electron/db/identidad';

export const RAIZ = path.resolve(__dirname, '..');
export const CARPETA_SQL = path.join(RAIZ, 'electron', 'db');

/** Carpeta temporal propia de la corrida (PEPOS_PRUEBAS_TMP la manda a otro lugar). */
export function carpetaTemporal(): string {
  return fs.mkdtempSync(path.join(process.env.PEPOS_PRUEBAS_TMP ?? os.tmpdir(), 'pepos-prueba-'));
}

/** Copia un archivo .db (solo lectura del origen) a una carpeta temporal y devuelve la ruta de la copia. */
export function copiarBase(origen: string, carpeta: string): string {
  const destino = path.join(carpeta, 'copia.db');
  fs.copyFileSync(origen, destino);
  return destino;
}

export function abrir(rutaBd: string, cargarDemo = false): DB {
  return initDatabase({ rutaBd, carpetaSql: CARPETA_SQL, cargarDemo });
}

/** Base nueva (schema.sql + seed.sql [+ demo.sql]) en una carpeta temporal. */
export function baseNueva(cargarDemo = false): { db: DB; ruta: string; carpeta: string } {
  const carpeta = carpetaTemporal();
  const ruta = path.join(carpeta, 'nueva.db');
  return { db: abrir(ruta, cargarDemo), ruta, carpeta };
}

export function cerrarYBorrar(carpeta: string): void {
  try {
    closeDatabase();
  } catch {
    // ya cerrada
  }
  fs.rmSync(carpeta, { recursive: true, force: true });
}

export const TERMINAL_A: IdentidadTerminal = { terminalId: 0, cajaId: 1, serie: 'A' };
export const TERMINAL_B: IdentidadTerminal = { terminalId: 1, cajaId: 2, serie: 'B' };

export function comoTerminal(i: IdentidadTerminal): void {
  fijarIdentidad(i);
}

export { getDb };
