import { CANAL } from '../../canales';
import { entero, manejar, texto } from './registro';
import {
  abrirTurno,
  cerrarTurno,
  movimientosTurno,
  registrarMovimientoCaja,
  resumenTurno,
  turnoAbierto,
} from '../../db/repositories/turnos';
import { requiereCaja, requierePermiso, requiereTurno, sesionActual } from '../session';
import { imprimirCorte } from '../impresion';
import type { Sesion, TipoMovimientoCaja } from '../../../src/types/pos';

export function registrarTurnos(): void {
  manejar(CANAL.turnoAbrir, (fondo: unknown): Sesion => {
    const u = requierePermiso('caja.turno');
    abrirTurno(requiereCaja().id, u.id, entero(fondo, 'Fondo inicial'));
    return sesionActual() as Sesion;
  });

  manejar(CANAL.turnoResumen, () => {
    const turno = turnoAbierto(requiereCaja().id);
    return turno ? resumenTurno(turno.id) : null;
  });

  manejar(CANAL.turnoMovimientos, () => movimientosTurno(requiereTurno().id));

  manejar(CANAL.turnoRegistrarMovimiento, (tipo: unknown, monto: unknown, concepto: unknown) => {
    const u = requierePermiso('caja.movimientos');
    const turno = requiereTurno();
    registrarMovimientoCaja(
      turno.id,
      u.id,
      texto(tipo, 'Tipo', 20) as TipoMovimientoCaja,
      entero(monto, 'Monto'),
      texto(concepto, 'Concepto', 200),
    );
    return resumenTurno(turno.id);
  });

  manejar(CANAL.turnoCerrar, async (contado: unknown) => {
    const u = requierePermiso('caja.corte');
    const turno = requiereTurno();
    const resumen = cerrarTurno(turno.id, u.id, entero(contado, 'Efectivo contado'));
    try {
      await imprimirCorte(turno.id);
    } catch (error) {
      console.error('[corte] impresion fallida', error);
    }
    return resumen;
  });
}
