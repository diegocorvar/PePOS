// Turnos de caja, movimientos de efectivo y corte (vista v_turno_resumen).
import { sql, transaccion } from '../connection';
import { identidadActual, nuevoId } from '../identidad';
import { ErrorNegocio, textoONulo } from './comun';
import { movimientosTurno, resumenTurno } from './turnosBase';
import {
  contexto,
  cortesDelHistorial,
  efectivoDisponible,
  etiquetaDeTurno,
  fondoYaRegistrado,
  resumenCorte,
  ultimoCorteGrupo,
  type ContextoCorte,
} from './corteGrupo';
import { formatoHora } from '../../../src/utils/format';
import { terminalDeId } from '../../../src/utils/idsGlobales';
import type {
  CorteListado,
  DetalleCorte,
  FiltroCortes,
  ResumenTurno,
  TipoMovimientoCaja,
  Turno,
  UltimoCorte,
} from '../../../src/types/pos';

interface FilaTurno {
  id: number;
  caja_id: number;
  usuario_apertura_id: number;
  fondo_inicial_centavos: number;
  abierto_en: string;
  estado: 'abierto' | 'cerrado';
}

function aTurno(f: FilaTurno): Turno {
  return {
    id: f.id,
    cajaId: f.caja_id,
    usuarioAperturaId: f.usuario_apertura_id,
    fondoInicialCentavos: f.fondo_inicial_centavos,
    abiertoEn: f.abierto_en,
    estado: f.estado,
  };
}

export function turnoAbierto(cajaId: number): Turno | null {
  const f = sql(
    `SELECT id, caja_id, usuario_apertura_id, fondo_inicial_centavos, abierto_en, estado
     FROM turnos_caja WHERE caja_id = ? AND estado = 'abierto'`,
  ).get(cajaId) as FilaTurno | undefined;
  return f ? aTurno(f) : null;
}

export function abrirTurno(cajaId: number, usuarioId: number, fondoInicialCentavos: number): Turno {
  return abrirTurnoConAviso(cajaId, usuarioId, fondoInicialCentavos).turno;
}

/**
 * Abre el turno. En un corte compartido el fondo es UNO por periodo: si otra caja del grupo ya lo registro, este
 * turno abre con fondo 0 y vuelve el aviso «El fondo ya lo registro B a las 08:05».
 */
export function abrirTurnoConAviso(cajaId: number, usuarioId: number, fondoInicialCentavos: number): { turno: Turno; avisoFondo: string | null } {
  if (!Number.isSafeInteger(fondoInicialCentavos) || fondoInicialCentavos < 0) {
    throw new ErrorNegocio('Fondo inicial invalido');
  }
  return transaccion(() => {
    if (turnoAbierto(cajaId)) throw new ErrorNegocio('Ya hay un turno abierto en esta caja');
    let fondo = fondoInicialCentavos;
    let avisoFondo: string | null = null;
    const terminal = identidadActual()?.terminalId;
    if (fondo > 0 && terminal !== undefined) {
      const previo = fondoYaRegistrado(terminal);
      if (previo) {
        fondo = 0;
        avisoFondo = `El fondo ya lo registró la caja ${previo.caja} a las ${formatoHora(previo.abiertoEn)}; este turno abre con fondo $0.`;
      }
    }
    sql('INSERT INTO turnos_caja (id, caja_id, usuario_apertura_id, fondo_inicial_centavos) VALUES (?, ?, ?, ?)').run(
      nuevoId('turnos_caja'),
      cajaId,
      usuarioId,
      fondo,
    );
    const turno = turnoAbierto(cajaId);
    if (!turno) throw new ErrorNegocio('No fue posible abrir el turno');
    return { turno, avisoFondo };
  });
}

export { movimientosTurno, resumenTurno };

/**
 * Entrada, salida o pago a proveedor del turno. El pago a proveedor exige un proveedor activo
 * (CHECK de movimientos_caja) y su concepto es opcional: sin texto queda "Pago a proveedor".
 */
export function registrarMovimientoCaja(
  turnoId: number,
  usuarioId: number,
  tipo: TipoMovimientoCaja,
  montoCentavos: number,
  concepto: string,
  proveedorId: number | null = null,
): void {
  if (tipo !== 'entrada' && tipo !== 'salida' && tipo !== 'pago_proveedor') throw new ErrorNegocio('Tipo de movimiento invalido');
  if (!Number.isSafeInteger(montoCentavos) || montoCentavos <= 0) throw new ErrorNegocio('Monto invalido');
  const pago = tipo === 'pago_proveedor';
  const texto = textoONulo(concepto) ?? (pago ? 'Pago a proveedor' : null);
  if (!texto) throw new ErrorNegocio('Escribe el concepto del movimiento');
  if (pago && proveedorId === null) throw new ErrorNegocio('Elige el proveedor al que se le paga');
  transaccion(() => {
    if (pago) {
      const activo = sql('SELECT activo FROM proveedores WHERE id = ?').pluck().get(proveedorId) as number | undefined;
      if (activo === undefined) throw new ErrorNegocio('Proveedor no encontrado');
      if (activo !== 1) throw new ErrorNegocio('El proveedor esta inactivo');
    }
    if (tipo !== 'entrada') {
      // En un corte compartido se valida contra el efectivo del periodo de todo el grupo
      if (montoCentavos > efectivoDisponible(turnoId)) {
        throw new ErrorNegocio('La salida excede el efectivo disponible en caja');
      }
    }
    sql(
      'INSERT INTO movimientos_caja (id, turno_id, usuario_id, tipo, proveedor_id, monto_centavos, concepto) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(nuevoId('movimientos_caja'), turnoId, usuarioId, tipo, pago ? proveedorId : null, montoCentavos, texto);
  });
}

/** Corte: descarta tickets vacios, exige que no haya ventas en espera y cierra. */
export function cerrarTurno(turnoId: number, usuarioId: number, efectivoContadoCentavos: number): ResumenTurno {
  if (!Number.isSafeInteger(efectivoContadoCentavos) || efectivoContadoCentavos < 0) {
    throw new ErrorNegocio('Efectivo contado invalido');
  }
  transaccion(() => {
    sql(
      `DELETE FROM tickets WHERE turno_id = ? AND estado = 'abierto'
         AND NOT EXISTS (SELECT 1 FROM ticket_detalles d WHERE d.ticket_id = tickets.id)
         AND NOT EXISTS (SELECT 1 FROM ticket_pagos p WHERE p.ticket_id = tickets.id)`,
    ).run(turnoId);
    const pendientes = sql("SELECT COUNT(*) FROM tickets WHERE turno_id = ? AND estado = 'abierto'").pluck().get(turnoId) as number;
    if (pendientes > 0) {
      throw new ErrorNegocio(`Hay ${pendientes} ticket(s) en espera. Cobralos o cancelalos antes del corte.`);
    }
    const r = sql(
      `UPDATE turnos_caja SET estado = 'cerrado', cerrado_en = datetime('now','localtime'),
         usuario_cierre_id = ?, efectivo_contado_centavos = ?
       WHERE id = ? AND estado = 'abierto'`,
    ).run(usuarioId, efectivoContadoCentavos, turnoId);
    if (r.changes === 0) throw new ErrorNegocio('El turno ya estaba cerrado');
  });
  return resumenCorte(turnoId);
}

/** Ultimo corte cerrado de la caja (null si es el primer turno de su historia). En un grupo, el ultimo del grupo. */
export function ultimoCorteCerrado(cajaId: number): UltimoCorte | null {
  const ctx = contexto();
  const terminal = identidadActual()?.terminalId;
  const deGrupo = ctx && terminal !== undefined ? ultimoCorteGrupo(ctx, terminal) : null;
  const f = (
    deGrupo !== null
      ? sql(
          `SELECT t.id AS turno_id, t.cerrado_en, uc.nombre_completo AS usuario_cierre_nombre
           FROM turnos_caja t LEFT JOIN usuarios uc ON uc.id = t.usuario_cierre_id WHERE t.id = ?`,
        ).get(deGrupo)
      : sql(
          `SELECT t.id AS turno_id, t.cerrado_en, uc.nombre_completo AS usuario_cierre_nombre
           FROM turnos_caja t
           LEFT JOIN usuarios uc ON uc.id = t.usuario_cierre_id
           WHERE t.caja_id = ? AND t.estado = 'cerrado'
           ORDER BY t.cerrado_en DESC, t.id DESC LIMIT 1`,
        ).get(cajaId)
  ) as { turno_id: number; cerrado_en: string; usuario_cierre_nombre: string | null } | undefined;
  if (!f) return null;
  const r = resumenCorte(f.turno_id, ctx);
  return {
    turnoId: f.turno_id,
    cerradoEn: f.cerrado_en,
    usuarioCierreNombre: f.usuario_cierre_nombre,
    efectivoEsperadoCentavos: r.efectivoEsperadoCentavos,
    efectivoContadoCentavos: r.efectivoContadoCentavos,
    diferenciaCentavos: r.diferenciaCentavos,
    caja: deGrupo !== null ? etiquetaDeTurno(ctx, f.turno_id) : null,
  };
}

const FECHA_ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Valida una fecha 'YYYY-MM-DD' recibida del renderer (null/vacio = sin limite). */
export function fechaFiltro(valor: string | null | undefined, campo: string): string | null {
  if (valor === null || valor === undefined || valor === '') return null;
  if (!FECHA_ISO.test(valor)) throw new ErrorNegocio(`${campo}: fecha invalida`);
  return valor;
}

const TOTAL_VENTAS_SQL =
  '(r.ventas_efectivo_centavos + r.ventas_tarjeta_centavos + r.ventas_transferencia_centavos + r.ventas_vales_centavos + r.ventas_credito_centavos)';

const ORDEN_CORTES: Record<NonNullable<FiltroCortes['orden']>, string> = {
  reciente: 't.cerrado_en DESC, t.id DESC',
  antiguo: 't.cerrado_en ASC, t.id ASC',
  ventas: `${TOTAL_VENTAS_SQL} DESC, t.id DESC`,
  diferencia: 'ABS(r.diferencia_centavos) DESC, t.cerrado_en DESC, t.id DESC',
};

/**
 * Turnos cerrados de la caja con usuarios de apertura/cierre, tickets cobrados y ventas.
 * Filtra por fecha de cierre (rango inclusivo) y ordena; el orden 'diferencia' solo deja
 * los cortes con faltante o sobrante.
 */
export function listarCortesCerrados(cajaId: number, filtro: FiltroCortes = {}): CorteListado[] {
  const limite = filtro.limite ?? 50;
  const tope = Number.isSafeInteger(limite) ? Math.min(Math.max(limite, 1), 1000) : 50;
  const desde = fechaFiltro(filtro.desde, 'Desde');
  const hasta = fechaFiltro(filtro.hasta, 'Hasta');
  const orden = filtro.orden ?? 'reciente';
  if (!(orden in ORDEN_CORTES)) throw new ErrorNegocio('Orden invalido');

  const ctx = contexto();
  const terminal = identidadActual()?.terminalId;
  const ids = ctx && terminal !== undefined ? cortesDelHistorial(ctx, terminal) : null;
  if (ctx && ids) return listarCortesGrupo(ctx, ids, desde, hasta, orden, tope);

  const condiciones = ["t.caja_id = ?", "t.estado = 'cerrado'"];
  const args: (string | number)[] = [cajaId];
  if (desde) {
    condiciones.push('date(t.cerrado_en) >= ?');
    args.push(desde);
  }
  if (hasta) {
    condiciones.push('date(t.cerrado_en) <= ?');
    args.push(hasta);
  }
  if (orden === 'diferencia') condiciones.push('r.diferencia_centavos IS NOT NULL AND r.diferencia_centavos <> 0');
  args.push(tope);

  const filas = sql(
    `SELECT r.turno_id, r.abierto_en, r.cerrado_en,
            ua.nombre_completo AS usuario_apertura_nombre, uc.nombre_completo AS usuario_cierre_nombre,
            r.efectivo_esperado_centavos, r.efectivo_contado_centavos, r.diferencia_centavos,
            ${TOTAL_VENTAS_SQL} AS total_ventas_centavos,
            (SELECT COUNT(*) FROM tickets k WHERE k.turno_id = t.id AND k.estado = 'cerrado') AS numero_tickets
     FROM turnos_caja t
     JOIN v_turno_resumen r ON r.turno_id = t.id
     JOIN usuarios ua ON ua.id = t.usuario_apertura_id
     LEFT JOIN usuarios uc ON uc.id = t.usuario_cierre_id
     WHERE ${condiciones.join(' AND ')}
     ORDER BY ${ORDEN_CORTES[orden]} LIMIT ?`,
  ).all(...args) as {
    turno_id: number;
    abierto_en: string;
    cerrado_en: string;
    usuario_apertura_nombre: string;
    usuario_cierre_nombre: string | null;
    efectivo_esperado_centavos: number;
    efectivo_contado_centavos: number | null;
    diferencia_centavos: number | null;
    total_ventas_centavos: number;
    numero_tickets: number;
  }[];
  return filas.map((f) => ({
    turnoId: f.turno_id,
    abiertoEn: f.abierto_en,
    cerradoEn: f.cerrado_en,
    usuarioAperturaNombre: f.usuario_apertura_nombre,
    usuarioCierreNombre: f.usuario_cierre_nombre,
    efectivoEsperadoCentavos: f.efectivo_esperado_centavos,
    efectivoContadoCentavos: f.efectivo_contado_centavos,
    diferenciaCentavos: f.diferencia_centavos,
    numeroTickets: f.numero_tickets,
    totalVentasCentavos: f.total_ventas_centavos,
  }));
}

/**
 * Historial de una caja que comparte (o compartio) corte: los cortes del grupo de cualquier caja y los propios, cada
 * uno con el resumen de SU periodo. Las rotaciones automaticas (cierres sin conteo) no se listan.
 */
function listarCortesGrupo(
  ctx: ContextoCorte,
  ids: Set<number>,
  desde: string | null,
  hasta: string | null,
  orden: NonNullable<FiltroCortes['orden']>,
  tope: number,
): CorteListado[] {
  const condiciones = ["t.id IN (SELECT value FROM json_each(?))", "t.estado = 'cerrado'"];
  const args: (string | number)[] = [JSON.stringify([...ids])];
  if (desde) {
    condiciones.push('date(t.cerrado_en) >= ?');
    args.push(desde);
  }
  if (hasta) {
    condiciones.push('date(t.cerrado_en) <= ?');
    args.push(hasta);
  }
  const filas = sql(
    `SELECT t.id, t.cerrado_en, ua.nombre_completo AS apertura, uc.nombre_completo AS cierre
     FROM turnos_caja t
     JOIN usuarios ua ON ua.id = t.usuario_apertura_id
     LEFT JOIN usuarios uc ON uc.id = t.usuario_cierre_id
     WHERE ${condiciones.join(' AND ')}
     ORDER BY t.cerrado_en DESC, t.id DESC`,
  ).all(...args) as { id: number; cerrado_en: string; apertura: string; cierre: string | null }[];
  // 'reciente' solo necesita resumir los primeros `tope`; los demas ordenes miran todo el rango filtrado
  const candidatas = orden === 'reciente' ? filas.slice(0, tope) : filas;
  let lista: CorteListado[] = candidatas.map((f) => {
    const r = resumenCorte(f.id, ctx);
    return {
      turnoId: f.id,
      abiertoEn: r.abiertoEn,
      cerradoEn: f.cerrado_en,
      usuarioAperturaNombre: f.apertura,
      usuarioCierreNombre: f.cierre,
      efectivoEsperadoCentavos: r.efectivoEsperadoCentavos,
      efectivoContadoCentavos: r.efectivoContadoCentavos,
      diferenciaCentavos: r.diferenciaCentavos,
      numeroTickets: r.numeroTickets,
      totalVentasCentavos: r.totalVentasCentavos,
      caja: ctx.etiqueta(terminalDeId(f.id)),
    };
  });
  const porCierre = (a: CorteListado, b: CorteListado) => (a.cerradoEn < b.cerradoEn ? -1 : a.cerradoEn > b.cerradoEn ? 1 : a.turnoId - b.turnoId);
  if (orden === 'antiguo') lista.sort(porCierre);
  else if (orden === 'ventas') lista.sort((a, b) => b.totalVentasCentavos - a.totalVentasCentavos || b.turnoId - a.turnoId);
  else if (orden === 'diferencia') {
    lista = lista.filter((c) => c.diferenciaCentavos !== null && c.diferenciaCentavos !== 0);
    lista.sort((a, b) => Math.abs(b.diferenciaCentavos!) - Math.abs(a.diferenciaCentavos!) || porCierre(b, a));
  }
  return lista.slice(0, tope);
}

/** Detalle de un corte cerrado de la caja (o de su grupo): resumen completo y movimientos de efectivo. */
export function detalleCorteCerrado(cajaId: number, turnoId: number): DetalleCorte {
  const ctx = contexto();
  const terminal = identidadActual()?.terminalId;
  const delGrupo = ctx !== null && terminal !== undefined && (cortesDelHistorial(ctx, terminal)?.has(turnoId) ?? false);
  const f = sql(
    `SELECT t.caja_id, ua.nombre_completo AS apertura, uc.nombre_completo AS cierre
     FROM turnos_caja t
     JOIN usuarios ua ON ua.id = t.usuario_apertura_id
     LEFT JOIN usuarios uc ON uc.id = t.usuario_cierre_id
     WHERE t.id = ? AND t.estado = 'cerrado'`,
  ).get(turnoId) as { caja_id: number; apertura: string; cierre: string | null } | undefined;
  if (!f || (f.caja_id !== cajaId && !delGrupo)) throw new ErrorNegocio('Corte no encontrado');
  const resumen = resumenCorte(turnoId, ctx);
  return {
    resumen,
    usuarioAperturaNombre: f.apertura,
    usuarioCierreNombre: f.cierre,
    movimientos: resumen.grupo?.movimientos ?? movimientosTurno(turnoId),
  };
}
