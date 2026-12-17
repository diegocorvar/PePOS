// Turnos de caja, movimientos de efectivo y corte (vista v_turno_resumen).
import { sql, transaccion } from '../connection';
import { nuevoId } from '../identidad';
import { ErrorNegocio, textoONulo } from './comun';
import type {
  CorteListado,
  DetalleCorte,
  FiltroCortes,
  MovimientoCaja,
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
  if (!Number.isSafeInteger(fondoInicialCentavos) || fondoInicialCentavos < 0) {
    throw new ErrorNegocio('Fondo inicial invalido');
  }
  return transaccion(() => {
    if (turnoAbierto(cajaId)) throw new ErrorNegocio('Ya hay un turno abierto en esta caja');
    sql('INSERT INTO turnos_caja (id, caja_id, usuario_apertura_id, fondo_inicial_centavos) VALUES (?, ?, ?, ?)').run(
      nuevoId('turnos_caja'),
      cajaId,
      usuarioId,
      fondoInicialCentavos,
    );
    const turno = turnoAbierto(cajaId);
    if (!turno) throw new ErrorNegocio('No fue posible abrir el turno');
    return turno;
  });
}

export function resumenTurno(turnoId: number): ResumenTurno {
  const r = sql('SELECT * FROM v_turno_resumen WHERE turno_id = ?').get(turnoId) as
    | {
        turno_id: number;
        estado: 'abierto' | 'cerrado';
        abierto_en: string;
        cerrado_en: string | null;
        fondo_inicial_centavos: number;
        ventas_efectivo_centavos: number;
        ventas_tarjeta_centavos: number;
        ventas_transferencia_centavos: number;
        ventas_vales_centavos: number;
        ventas_credito_centavos: number;
        abonos_efectivo_centavos: number;
        entradas_centavos: number;
        salidas_centavos: number;
        devoluciones_efectivo_centavos: number;
        efectivo_esperado_centavos: number;
        efectivo_contado_centavos: number | null;
        diferencia_centavos: number | null;
      }
    | undefined;
  if (!r) throw new ErrorNegocio('Turno no encontrado');

  const numeroTickets = sql("SELECT COUNT(*) FROM tickets WHERE turno_id = ? AND estado = 'cerrado'").pluck().get(turnoId) as number;
  const ticketsEnEspera = sql(
    `SELECT COUNT(*) FROM tickets t WHERE t.turno_id = ? AND t.estado = 'abierto'
       AND EXISTS (SELECT 1 FROM ticket_detalles d WHERE d.ticket_id = t.id)`,
  )
    .pluck()
    .get(turnoId) as number;

  return {
    turnoId: r.turno_id,
    estado: r.estado,
    abiertoEn: r.abierto_en,
    cerradoEn: r.cerrado_en,
    fondoInicialCentavos: r.fondo_inicial_centavos,
    ventasEfectivoCentavos: r.ventas_efectivo_centavos,
    ventasTarjetaCentavos: r.ventas_tarjeta_centavos,
    ventasTransferenciaCentavos: r.ventas_transferencia_centavos,
    ventasValesCentavos: r.ventas_vales_centavos,
    ventasCreditoCentavos: r.ventas_credito_centavos,
    abonosEfectivoCentavos: r.abonos_efectivo_centavos,
    entradasCentavos: r.entradas_centavos,
    salidasCentavos: r.salidas_centavos,
    devolucionesEfectivoCentavos: r.devoluciones_efectivo_centavos,
    efectivoEsperadoCentavos: r.efectivo_esperado_centavos,
    efectivoContadoCentavos: r.efectivo_contado_centavos,
    diferenciaCentavos: r.diferencia_centavos,
    numeroTickets,
    totalVentasCentavos:
      r.ventas_efectivo_centavos +
      r.ventas_tarjeta_centavos +
      r.ventas_transferencia_centavos +
      r.ventas_vales_centavos +
      r.ventas_credito_centavos,
    ticketsEnEspera,
  };
}

export function movimientosTurno(turnoId: number): MovimientoCaja[] {
  const filas = sql(
    `SELECT m.id, m.tipo, m.monto_centavos, m.concepto, m.creado_en, m.proveedor_id, p.nombre AS proveedor_nombre
     FROM movimientos_caja m
     LEFT JOIN proveedores p ON p.id = m.proveedor_id
     WHERE m.turno_id = ? ORDER BY m.creado_en, m.id`,
  ).all(turnoId) as {
    id: number;
    tipo: MovimientoCaja['tipo'];
    monto_centavos: number;
    concepto: string;
    creado_en: string;
    proveedor_id: number | null;
    proveedor_nombre: string | null;
  }[];
  return filas.map((f) => ({
    id: f.id,
    tipo: f.tipo,
    montoCentavos: f.monto_centavos,
    concepto: f.concepto,
    creadoEn: f.creado_en,
    proveedorId: f.proveedor_id,
    proveedorNombre: f.proveedor_nombre,
  }));
}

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
      const { efectivoEsperadoCentavos } = resumenTurno(turnoId);
      if (montoCentavos > efectivoEsperadoCentavos) {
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
  return resumenTurno(turnoId);
}

/** Ultimo corte cerrado de la caja (null si es el primer turno de su historia). */
export function ultimoCorteCerrado(cajaId: number): UltimoCorte | null {
  const f = sql(
    `SELECT r.turno_id, r.cerrado_en, uc.nombre_completo AS usuario_cierre_nombre,
            r.efectivo_esperado_centavos, r.efectivo_contado_centavos, r.diferencia_centavos
     FROM turnos_caja t
     JOIN v_turno_resumen r ON r.turno_id = t.id
     LEFT JOIN usuarios uc ON uc.id = t.usuario_cierre_id
     WHERE t.caja_id = ? AND t.estado = 'cerrado'
     ORDER BY t.cerrado_en DESC, t.id DESC LIMIT 1`,
  ).get(cajaId) as
    | {
        turno_id: number;
        cerrado_en: string;
        usuario_cierre_nombre: string | null;
        efectivo_esperado_centavos: number;
        efectivo_contado_centavos: number | null;
        diferencia_centavos: number | null;
      }
    | undefined;
  if (!f) return null;
  return {
    turnoId: f.turno_id,
    cerradoEn: f.cerrado_en,
    usuarioCierreNombre: f.usuario_cierre_nombre,
    efectivoEsperadoCentavos: f.efectivo_esperado_centavos,
    efectivoContadoCentavos: f.efectivo_contado_centavos,
    diferenciaCentavos: f.diferencia_centavos,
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

/** Detalle de un turno cerrado de la caja: resumen completo y movimientos de efectivo. */
export function detalleCorteCerrado(cajaId: number, turnoId: number): DetalleCorte {
  const f = sql(
    `SELECT ua.nombre_completo AS apertura, uc.nombre_completo AS cierre
     FROM turnos_caja t
     JOIN usuarios ua ON ua.id = t.usuario_apertura_id
     LEFT JOIN usuarios uc ON uc.id = t.usuario_cierre_id
     WHERE t.id = ? AND t.caja_id = ? AND t.estado = 'cerrado'`,
  ).get(turnoId, cajaId) as { apertura: string; cierre: string | null } | undefined;
  if (!f) throw new ErrorNegocio('Corte no encontrado');
  return {
    resumen: resumenTurno(turnoId),
    usuarioAperturaNombre: f.apertura,
    usuarioCierreNombre: f.cierre,
    movimientos: movimientosTurno(turnoId),
  };
}
