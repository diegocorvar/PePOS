// =====================================================================
// Alineacion de `sync_pendiente` despues de la carga inicial (`--marcar-baseline`).
//
// El seed siembra desde una COPIA tomada en un instante T1 y anota en un manifiesto (huellas) lo que habia en la
// cola de esa copia. Esta funcion actua sobre la base REAL (con PePOS cerrado) y quita de su cola solo las
// entradas cuyo contenido sigue siendo exactamente el sembrado:
//   * lo que existia hasta T1 y no cambio            -> se quita (ya esta en la nube; no se resube)
//   * lo que cambio despues de T1 (otra venta, otra edicion, aunque la entrada ya existiera) -> se queda
//   * lo creado despues de T1 (no esta en el manifiesto) -> se queda
// El conteo de cola de una base que se vendio entre la copia y la alineacion es, por tanto, solo lo posterior.
// =====================================================================
import type Database from 'better-sqlite3';
import { leerEventos } from '../../electron/main/sync/agregados';
import { huellaEvento } from '../../electron/main/sync/hashPayload';
import type { ManifiestoBaseline } from './seedSupabase';

type DB = Database.Database;

export interface ResultadoBaseline {
  quitadas: number;
  /** Estaban en el manifiesto pero cambiaron despues de la copia: siguen en la cola */
  cambiadas: number;
  /** En el manifiesto pero ya no estan en la cola (otra via las subio o se borraron) */
  ausentes: number;
  /** Quedan en la cola despues de alinear */
  restantes: number;
}

export function validarManifiesto(crudo: unknown): ManifiestoBaseline {
  const m = crudo as Partial<ManifiestoBaseline> | null;
  if (!m || m.version !== 1 || !Array.isArray(m.items)) throw new Error('El manifiesto no es valido (version distinta o sin items)');
  for (const i of m.items) {
    if (typeof i.tabla !== 'string' || typeof i.fila_id !== 'number' || typeof i.huella !== 'string') throw new Error('El manifiesto tiene entradas mal formadas');
  }
  return m as ManifiestoBaseline;
}

/** Escribe en `db` (debe estar abierta en escritura y con PePOS cerrado). Una sola transaccion. */
export function marcarBaseline(db: DB, manifiesto: ManifiestoBaseline): ResultadoBaseline {
  const r: ResultadoBaseline = { quitadas: 0, cambiadas: 0, ausentes: 0, restantes: 0 };
  const hacer = db.transaction(() => {
    for (const item of manifiesto.items) {
      const fila = db.prepare('SELECT alcance FROM sync_pendiente WHERE tabla = ? AND fila_id = ?').get(item.tabla, item.fila_id) as
        | { alcance: 'ficha' | 'precios' }
        | undefined;
      if (!fila) {
        r.ausentes++;
        continue;
      }
      const l = leerEventos(db, item.tabla, item.fila_id, fila.alcance);
      const igual = fila.alcance === item.alcance && l.tipo === 'eventos' && huellaEvento(l.eventos) === item.huella;
      if (!igual) {
        r.cambiadas++;
        continue;
      }
      db.prepare('DELETE FROM sync_pendiente WHERE tabla = ? AND fila_id = ? AND alcance = ?').run(item.tabla, item.fila_id, item.alcance);
      r.quitadas++;
    }
    r.restantes = db.prepare('SELECT COUNT(*) FROM sync_pendiente').pluck().get() as number;
  });
  hacer();
  return r;
}
