import { CANAL } from '../../canales';
import { entero, enteroONulo, manejar, objeto, texto } from './registro';
import {
  abrirTurno,
  cerrarTurno,
  detalleCorteCerrado,
  listarCortesCerrados,
  movimientosTurno,
  resumenTurno,
  turnoAbierto,
  ultimoCorteCerrado,
} from '../../db/repositories/turnos';
import { requiereCaja, requierePermiso, requiereTurno, sesionActual } from '../session';
import { impresoraConfigurada, imprimirCorte } from '../impresion';
import { registrarMovimientoConCajon } from '../cajonMovimiento';
import type { OrdenCortes, ResultadoMovimiento, Sesion, TipoMovimientoCaja } from '../../../src/types/pos';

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

  manejar(CANAL.turnoRegistrarMovimiento, async (tipo: unknown, monto: unknown, concepto: unknown, proveedorId: unknown): Promise<ResultadoMovimiento> => {
    const u = requierePermiso('caja.movimientos');
    const turno = requiereTurno();
    const avisoCajon = await registrarMovimientoConCajon(
      turno.id,
      u.id,
      texto(tipo, 'Tipo', 20) as TipoMovimientoCaja,
      entero(monto, 'Monto'),
      texto(concepto, 'Concepto', 200),
      enteroONulo(proveedorId, 'Proveedor'),
    );
    return { ...resumenTurno(turno.id), avisoCajon };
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

  manejar(CANAL.turnoUltimoCerrado, () => {
    requierePermiso('caja.turno');
    return ultimoCorteCerrado(requiereCaja().id);
  });

  manejar(CANAL.turnoListarCerrados, (filtro: unknown) => {
    requierePermiso('caja.corte');
    const f = objeto<Record<string, unknown>>(filtro ?? {}, 'Filtro');
    const orden = f.orden === undefined ? undefined : (texto(f.orden, 'Orden', 20) as OrdenCortes);
    return listarCortesCerrados(requiereCaja().id, {
      desde: f.desde === undefined || f.desde === null ? null : texto(f.desde, 'Desde', 10),
      hasta: f.hasta === undefined || f.hasta === null ? null : texto(f.hasta, 'Hasta', 10),
      orden,
      limite: enteroONulo(f.limite ?? null, 'Limite') ?? undefined,
    });
  });

  manejar(CANAL.turnoDetalleCerrado, (turnoId: unknown) => {
    requierePermiso('caja.corte');
    return detalleCorteCerrado(requiereCaja().id, entero(turnoId, 'Turno'));
  });

  manejar(CANAL.turnoReimprimirCorte, async (turnoId: unknown) => {
    requierePermiso('caja.corte');
    if (!impresoraConfigurada()) throw new Error('No hay impresora configurada (Configuración → Impresora y cajón)');
    const id = entero(turnoId, 'Turno');
    detalleCorteCerrado(requiereCaja().id, id); // valida que sea un corte cerrado de esta caja
    await imprimirCorte(id);
  });
}
