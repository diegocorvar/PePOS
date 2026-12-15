// Turnos de caja, movimientos de efectivo y corte (vista v_turno_resumen).
import { sql, transaccion } from '../connection';
import { ErrorNegocio, textoONulo } from './comun';
import type { MovimientoCaja, ResumenTurno, TipoMovimientoCaja, Turno } from '../../../src/types/pos';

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
    sql('INSERT INTO turnos_caja (caja_id, usuario_apertura_id, fondo_inicial_centavos) VALUES (?, ?, ?)').run(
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
    'SELECT id, tipo, monto_centavos, concepto, creado_en FROM movimientos_caja WHERE turno_id = ? ORDER BY id',
  ).all(turnoId) as { id: number; tipo: MovimientoCaja['tipo']; monto_centavos: number; concepto: string; creado_en: string }[];
  return filas.map((f) => ({ id: f.id, tipo: f.tipo, montoCentavos: f.monto_centavos, concepto: f.concepto, creadoEn: f.creado_en }));
}

export function registrarMovimientoCaja(
  turnoId: number,
  usuarioId: number,
  tipo: TipoMovimientoCaja,
  montoCentavos: number,
  concepto: string,
): void {
  if (tipo !== 'entrada' && tipo !== 'salida' && tipo !== 'pago_proveedor') throw new ErrorNegocio('Tipo de movimiento invalido');
  if (!Number.isSafeInteger(montoCentavos) || montoCentavos <= 0) throw new ErrorNegocio('Monto invalido');
  const texto = textoONulo(concepto);
  if (!texto) throw new ErrorNegocio('Escribe el concepto del movimiento');
  transaccion(() => {
    if (tipo !== 'entrada') {
      const { efectivoEsperadoCentavos } = resumenTurno(turnoId);
      if (montoCentavos > efectivoEsperadoCentavos) {
        throw new ErrorNegocio('La salida excede el efectivo disponible en caja');
      }
    }
    sql('INSERT INTO movimientos_caja (turno_id, usuario_id, tipo, monto_centavos, concepto) VALUES (?, ?, ?, ?, ?)').run(
      turnoId,
      usuarioId,
      tipo,
      montoCentavos,
      texto,
    );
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
