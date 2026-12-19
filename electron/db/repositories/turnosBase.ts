// Resumen de UN turno (vista v_turno_resumen) y sus movimientos de efectivo, sin logica de corte compartido.
// Vive aparte para que corteGrupo.ts y turnos.ts lo usen sin importarse entre si.
import { sql } from '../connection';
import { ErrorNegocio } from './comun';
import type { MovimientoCaja, ResumenTurno } from '../../../src/types/pos';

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
