import { CANAL } from '../../canales';
import { entero, enteroONulo, manejar, objeto, texto } from './registro';
import {
  abrirTurnoConAviso,
  cerrarTurno,
  detalleCorteCerrado,
  listarCortesCerrados,
  turnoAbierto,
  ultimoCorteCerrado,
} from '../../db/repositories/turnos';
import {
  configurarCorteGrupo,
  contexto,
  estadoCorteGrupo,
  fondoYaRegistrado,
  movimientosActuales,
  resumenActual,
} from '../../db/repositories/corteGrupo';
import { identidadActual } from '../../db/identidad';
import { requiereCaja, requierePermiso, requiereTurno, requiereUsuario, sesionActual } from '../session';
import { impresoraConfigurada, imprimirCorte } from '../impresion';
import { registrarMovimientoConCajon } from '../cajonMovimiento';
import { evaluarRotacion, fijarBorradorActivo, fijarEmisorRotacion, liberarRotacion } from '../rotacionTurno';
import { estadoSync, sincronizarAhoraSync } from '../sync/servicio';
import { ventanaPrincipal } from '../ventanaPrincipal';
import type { AperturaTurno, OrdenCortes, PreparacionCorte, ResultadoMovimiento, Sesion, TipoMovimientoCaja } from '../../../src/types/pos';

/** Cuanto espera el corte a que termine "Sincronizar ahora" antes de seguir sin ella (offline-first). */
const ESPERA_SYNC_CORTE_MS = 8000;

/** ¿Esta caja comparte corte (o lo compartio y el periodo aun no se cierra)? */
function enGrupo(): boolean {
  const ctx = contexto();
  const t = identidadActual()?.terminalId;
  return ctx !== null && t !== undefined && ctx.calc.participa(t);
}

async function prepararCorte(): Promise<PreparacionCorte> {
  if (!enGrupo()) return { grupo: false, avisos: [] };
  const avisos: string[] = [];
  let estado;
  try {
    const intento = sincronizarAhoraSync().then(
      () => 'ok' as const,
      () => 'error' as const,
    );
    const espera = new Promise<'tiempo'>((r) => setTimeout(() => r('tiempo'), ESPERA_SYNC_CORTE_MS));
    if ((await Promise.race([intento, espera])) === 'tiempo') avisos.push('La sincronización tardó demasiado; el corte se hará con lo que esta PC ya tiene.');
    estado = estadoSync();
  } catch {
    estado = null;
  }
  if (!estado || !estado.habilitado) avisos.push('La sincronización está apagada: esta PC no ve las ventas recientes de las otras cajas.');
  else if (!estado.tieneSesion) avisos.push('Sin sesión en la nube: esta PC no ve las ventas recientes de las otras cajas.');
  else {
    if (estado.fase === 'sin_red' || estado.fase === 'error' || estado.fase === 'bloqueado') {
      avisos.push(`Esta PC no está al día con la nube (${estado.mensaje ?? estado.fase}). Las ventas que lleguen después se sumarán a este corte al consultarlo.`);
    }
    if (estado.pendientes > 0) avisos.push(`Quedan ${estado.pendientes} cambio(s) de esta caja sin subir.`);
    if (estado.relojDesfasado) avisos.push('El reloj de esta PC está desfasado respecto al servidor: revisa la hora de Windows.');
  }
  return { grupo: true, avisos };
}

export function registrarTurnos(): void {
  fijarEmisorRotacion((e) => {
    const v = ventanaPrincipal();
    if (v && !v.isDestroyed()) v.webContents.send(CANAL.turnoRotacion, e);
  });

  manejar(CANAL.turnoAbrir, (fondo: unknown): AperturaTurno => {
    const u = requierePermiso('caja.turno');
    const { avisoFondo } = abrirTurnoConAviso(requiereCaja().id, u.id, entero(fondo, 'Fondo inicial'));
    return { ...(sesionActual() as Sesion), avisoFondo };
  });

  manejar(CANAL.turnoResumen, () => {
    const turno = turnoAbierto(requiereCaja().id);
    return turno ? resumenActual(turno.id) : null;
  });

  manejar(CANAL.turnoMovimientos, () => movimientosActuales(requiereTurno().id));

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
    return { ...resumenActual(turno.id), avisoCajon };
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
    detalleCorteCerrado(requiereCaja().id, id); // valida que sea un corte cerrado de esta caja o de su grupo
    await imprimirCorte(id);
  });

  manejar(CANAL.turnoImprimirCorte, async (turnoId: unknown) => {
    requierePermiso('caja.corte');
    if (!impresoraConfigurada()) throw new Error('No hay impresora configurada (Configuración → Impresora y cajón)');
    const id = entero(turnoId, 'Turno');
    detalleCorteCerrado(requiereCaja().id, id);
    await imprimirCorte(id);
  });

  manejar(CANAL.turnoPrepararCorte, () => {
    requierePermiso('caja.corte');
    return prepararCorte();
  });

  manejar(CANAL.turnoFondoRegistrado, () => {
    requierePermiso('caja.turno');
    const t = identidadActual()?.terminalId;
    return t === undefined ? null : fondoYaRegistrado(t);
  });

  manejar(CANAL.turnoBorradorActivo, (ticketId: unknown) => {
    requiereUsuario();
    fijarBorradorActivo(enteroONulo(ticketId, 'Ticket'));
  });

  manejar(CANAL.turnoLiberarRotacion, (ticketId: unknown) => {
    requiereUsuario();
    return liberarRotacion(enteroONulo(ticketId, 'Ticket'));
  });

  manejar(CANAL.corteEstado, () => {
    requierePermiso('config.editar');
    return estadoCorteGrupo();
  });

  manejar(CANAL.corteConfigurar, (lider: unknown) => {
    requierePermiso('config.editar');
    const estado = configurarCorteGrupo(enteroONulo(lider, 'Caja líder'));
    // Volver a corte propio rota el turno (lo anterior queda en el grupo, lo nuevo es propio)
    evaluarRotacion();
    return estado;
  });
}
