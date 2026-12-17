// =====================================================================
// Fase 4 · Recuperacion de contadores tras restaurar un respaldo viejo (`sync_estado_terminal`).
//
// Un respaldo conserva los contadores de ids y el ultimo folio de ESE dia. Si la nube ya recibio ventas posteriores de
// esta terminal, seguir con el contador del respaldo repetiria ids (la nube lo detecta como `id_duplicado_hash_distinto`
// y detiene la sincronizacion). Aqui el contador local se adelanta al de la nube, y NUNCA retrocede.
// =====================================================================
import type Database from 'better-sqlite3';
import { contadorDeId, rangoDeTerminal } from '../../../src/utils/idsGlobales';
import { TABLAS_CON_ID_GLOBAL } from '../../db/identidad';

type DB = Database.Database;

export interface MaximoNube {
  max_id: number | null;
  contador: number | null;
}

export interface EstadoTerminalNube {
  terminal_id: number;
  epoca: string | null;
  ahora?: string;
  maximos: Record<string, MaximoNube>;
}

export interface Adelanto {
  tabla: string;
  /** Contador local antes de adelantarlo */
  antes: number;
  /** Contador de la nube (al que quedo) */
  despues: number;
}

/** Mayor contador local usado en una tabla dentro del rango de la terminal (el mayor entre la fila de sync_contadores y los datos). */
export function contadorLocal(db: DB, tabla: string, terminalId: number): number {
  const fila = db.prepare('SELECT terminal_id, ultimo FROM sync_contadores WHERE tabla = ?').get(tabla) as { terminal_id: number; ultimo: number } | undefined;
  const { desde, hasta } = rangoDeTerminal(terminalId);
  const max = db.prepare(`SELECT MAX(id) FROM ${tabla} WHERE id >= ? AND id < ?`).pluck().get(desde, hasta) as number | null;
  const enDatos = max === null ? 0 : contadorDeId(max);
  const enContador = fila && fila.terminal_id === terminalId ? fila.ultimo : 0;
  return Math.max(enDatos, enContador);
}

/**
 * Adelanta `sync_contadores` hasta el contador que la nube ya vio de esta terminal. Devuelve lo que cambio.
 * La actualizacion es `MAX(...)`: un contador nunca retrocede, ni siquiera si la nube respondiera algo menor.
 */
export function adelantarContadores(db: DB, terminalId: number, maximos: EstadoTerminalNube['maximos']): Adelanto[] {
  const adelantos: Adelanto[] = [];
  const poner = db.prepare(
    `INSERT INTO sync_contadores (tabla, terminal_id, ultimo) VALUES (?, ?, ?)
     ON CONFLICT(tabla) DO UPDATE SET terminal_id = excluded.terminal_id,
       ultimo = CASE WHEN sync_contadores.terminal_id = excluded.terminal_id THEN MAX(sync_contadores.ultimo, excluded.ultimo) ELSE excluded.ultimo END`,
  );
  db.transaction(() => {
    for (const tabla of TABLAS_CON_ID_GLOBAL) {
      const nube = maximos[tabla]?.contador;
      if (typeof nube !== 'number' || !Number.isFinite(nube) || nube <= 0) continue;
      const local = contadorLocal(db, tabla, terminalId);
      if (nube <= local) continue;
      poner.run(tabla, terminalId, nube);
      adelantos.push({ tabla, antes: local, despues: nube });
    }
  })();
  return adelantos;
}

/** Mayor folio de una serie ('A' -> 94207), o 0 si no hay ninguno. */
export function folioMaximo(db: DB, serie: string): number {
  return (db.prepare('SELECT COALESCE(MAX(folio), 0) FROM tickets WHERE serie = ?').pluck().get(serie) as number) ?? 0;
}

export function epocaLocal(db: DB): string {
  return db.prepare('SELECT epoca FROM sync_estado WHERE id = 1').pluck().get() as string;
}

export function guardarAviso(db: DB, aviso: string | null): void {
  db.prepare('UPDATE sync_estado SET aviso = ? WHERE id = 1').run(aviso);
}

/** Texto del aviso informativo para la interfaz tras adelantar contadores (o folios). */
export function textoAvisoRecuperacion(serie: string, adelantos: Adelanto[], folioAntes: number, folioDespues: number): string | null {
  const partes: string[] = [];
  if (adelantos.length > 0) {
    const principal = adelantos.find((a) => a.tabla === 'tickets') ?? adelantos[0];
    partes.push(`Se adelantaron ${adelantos.length} contador(es) de ids a lo que la nube ya habia recibido de esta PC (por ejemplo ${principal.tabla}: ${principal.antes} → ${principal.despues}).`);
  }
  if (folioDespues > folioAntes) partes.push(`El folio de la serie ${serie} paso de ${serie}-${folioAntes} a ${serie}-${folioDespues}: la siguiente venta sera ${serie}-${folioDespues + 1}.`);
  if (partes.length === 0) return null;
  return `${partes.join(' ')} Esto ocurre al restaurar un respaldo anterior; no se perdio ninguna venta.`;
}
