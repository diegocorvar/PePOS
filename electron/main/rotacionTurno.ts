// =====================================================================
// Rotacion automatica del turno en un corte compartido. Cuando OTRA caja del grupo hace el corte (o esta caja vuelve a
// corte propio), el turno abierto de esta caja se cierra sin conteo y se abre otro con fondo 0 (ver corteGrupo.ts).
//
// Nunca se rota con trabajo a medias: si hay un cobro en curso, un ticket con productos (activo o en espera) o el
// borrador de Ventas sigue vivo, la rotacion se APLAZA y se avisa a Ventas, que suelta su borrador vacio en cuanto
// esta libre (`liberarRotacion`). Se reintenta al iniciar sesion, al bajar cambios de caja/ajustes y al cerrar el cobro.
// Sin dependencias de Electron: el aviso a la ventana se inyecta con `fijarEmisorRotacion` (asi se prueba en Node).
// =====================================================================
import { sql } from '../db/connection';
import { identidadActual } from '../db/identidad';
import { motivoRotacion, rotarTurnoPorCorte, ticketsConLineas } from '../db/repositories/corteGrupo';
import { turnoAbierto } from '../db/repositories/turnos';
import type { EventoRotacionTurno } from '../../src/types/pos';

let borradorActivo: number | null = null;
let cobroAbierto = false;
let emisor: (e: EventoRotacionTurno) => void = () => undefined;

export function fijarEmisorRotacion(fn: (e: EventoRotacionTurno) => void): void {
  emisor = fn;
}

/** Ventas informa el ticket que tiene en pantalla (null = ninguno). */
export function fijarBorradorActivo(ticketId: number | null): void {
  borradorActivo = ticketId;
}

/** El modal de cobro se abrio o se cerro (mismo aviso que pausa la sincronizacion). */
export function marcarCobro(abierto: boolean): void {
  cobroAbierto = abierto;
  if (!abierto) evaluarRotacion();
}

/** Al cerrar sesion: Ventas se desmonta, su borrador ya no esta en pantalla. */
export function reiniciarRotacion(): void {
  borradorActivo = null;
  cobroAbierto = false;
}

function borradorVivo(turnoId: number): boolean {
  if (borradorActivo === null) return false;
  return sql("SELECT 1 FROM tickets WHERE id = ? AND turno_id = ? AND estado = 'abierto'").pluck().get(borradorActivo, turnoId) === 1;
}

function emitir(e: EventoRotacionTurno): EventoRotacionTurno {
  try {
    emisor(e);
  } catch {
    // la ventana es opcional (pruebas, cierre): el estado ya quedo en la base
  }
  return e;
}

/** Que impide rotar ahora (null = nada). `ignorarBorrador`: Ventas ya solto su borrador vacio. */
function bloqueo(turnoId: number, ignorarBorrador: boolean): string | null {
  if (cobroAbierto) return 'cobro en curso';
  if (ticketsConLineas(turnoId) > 0) return 'tickets con productos';
  if (!ignorarBorrador && borradorVivo(turnoId)) return 'borrador de Ventas activo';
  return null;
}

/**
 * Revisa si el turno de esta caja debe rotar y, si nada lo impide, lo rota. Devuelve lo que paso (null = nada que
 * hacer). Nunca lanza: un fallo se registra y se reintenta en la siguiente ocasion.
 */
export function evaluarRotacion(): EventoRotacionTurno | null {
  return intentar(false);
}

/** Ventas suelta su borrador vacio: se rota si ya nada lo impide (el borrador se descarta junto con la rotacion). */
export function liberarRotacion(ticketId: number | null): EventoRotacionTurno | null {
  if (ticketId !== null && ticketId !== borradorActivo) return intentar(false);
  return intentar(true);
}

function intentar(ignorarBorrador: boolean): EventoRotacionTurno | null {
  try {
    const identidad = identidadActual();
    if (!identidad) return null;
    const turno = turnoAbierto(identidad.cajaId);
    if (!turno) return null;
    const motivo = motivoRotacion(turno.id);
    if (!motivo) return null;
    if (bloqueo(turno.id, ignorarBorrador)) return emitir({ estado: 'aplazada', motivo });
    const r = rotarTurnoPorCorte(turno.id);
    if (!r) return null;
    borradorActivo = null;
    return emitir({ estado: 'rotada', motivo });
  } catch (error) {
    console.error('[corte] rotacion de turno', error);
    return null;
  }
}
