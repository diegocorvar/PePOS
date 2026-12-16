// =====================================================================
// Consulta de ventas cerradas y canceladas para "Ventas del Dia /
// Reembolsos": detalle completo de un ticket. Las lineas y los importes
// salen de las mismas funciones que arman el ticket impreso, asi la vista
// previa y el papel coinciden.
// =====================================================================
import { sql } from '../connection';
import { CODIGO_ARTICULO_COMUN, ErrorNegocio, redondear6 } from './comun';
import { datosImpresion, obtenerTicket } from './tickets';
import type { DetalleVenta, DevolucionRegistrada, MetodoReembolso, TipoVenta } from '../../../src/types/pos';

/** Un ticket cancelado o abierto no tiene comprobante que reimprimir. */
export function exigirCobrado(ticketId: number): void {
  const estado = sql('SELECT estado FROM tickets WHERE id = ?').pluck().get(ticketId) as string | undefined;
  if (estado !== 'cerrado') throw new ErrorNegocio('Solo se reimprimen tickets cobrados');
}

function devolucionesDeTicket(ticketId: number): DevolucionRegistrada[] {
  const cabeceras = sql(
    `SELECT dv.id, dv.creado_en AS fecha, u.nombre_completo AS usuario, dv.metodo_reembolso AS metodo, dv.motivo
     FROM devoluciones dv JOIN usuarios u ON u.id = dv.usuario_id
     WHERE dv.ticket_id = ? ORDER BY dv.id`,
  ).all(ticketId) as { id: number; fecha: string; usuario: string; metodo: MetodoReembolso; motivo: string | null }[];

  return cabeceras.map((c) => {
    const lineas = sql(
      `SELECT d.descripcion_snapshot AS descripcion, dd.cantidad, dd.monto_reembolso_centavos AS monto, f.tipo_venta
       FROM devolucion_detalles dd
       JOIN ticket_detalles d    ON d.id = dd.ticket_detalle_id
       JOIN productos p          ON p.id = d.producto_id
       JOIN productos_familia f  ON f.id = p.familia_id
       WHERE dd.devolucion_id = ? ORDER BY dd.id`,
    ).all(c.id) as { descripcion: string; cantidad: number; monto: number; tipo_venta: TipoVenta }[];
    return {
      ...c,
      totalCentavos: lineas.reduce((s, l) => s + l.monto, 0),
      lineas: lineas.map((l) => ({
        descripcion: l.descripcion,
        cantidad: l.cantidad,
        granel: l.tipo_venta === 'granel',
        montoCentavos: l.monto,
      })),
    };
  });
}

export function detalleVenta(ticketId: number): DetalleVenta {
  const cab = sql(
    `SELECT t.folio, t.estado, t.turno_id, t.motivo_cancelacion, COALESCE(t.cerrado_en, t.cancelado_en) AS fecha
     FROM tickets t WHERE t.id = ? AND t.estado <> 'abierto'`,
  ).get(ticketId) as
    | { folio: number | null; estado: 'cerrado' | 'cancelado'; turno_id: number; motivo_cancelacion: string | null; fecha: string }
    | undefined;
  if (!cab) throw new ErrorNegocio('Venta no encontrada');

  const vista = obtenerTicket(ticketId);
  const impreso = datosImpresion(ticketId); // mismas lineas y en el mismo orden que `vista`
  const comunes = new Set(
    sql(
      `SELECT d.id FROM ticket_detalles d
       JOIN producto_codigos c ON c.producto_id = d.producto_id AND c.codigo_barras = ?
       WHERE d.ticket_id = ?`,
    )
      .pluck()
      .all(CODIGO_ARTICULO_COMUN, ticketId) as number[],
  );
  const devuelto = new Map(
    (
      sql(
        `SELECT dd.ticket_detalle_id AS id, SUM(dd.cantidad) AS cantidad
         FROM devoluciones dv JOIN devolucion_detalles dd ON dd.devolucion_id = dv.id
         WHERE dv.ticket_id = ? GROUP BY dd.ticket_detalle_id`,
      ).all(ticketId) as { id: number; cantidad: number }[]
    ).map((f) => [f.id, f.cantidad]),
  );
  const referencias = sql('SELECT referencia FROM ticket_pagos WHERE ticket_id = ? ORDER BY id').pluck().all(ticketId) as (
    | string
    | null
  )[];

  return {
    ticketId,
    folio: cab.folio,
    estado: cab.estado,
    fecha: cab.fecha,
    turnoId: cab.turno_id,
    cajero: impreso.cajero,
    cliente: impreso.cliente,
    motivoCancelacion: cab.motivo_cancelacion,
    lineas: vista.lineas.map((l, i) => {
      const cantidadDevuelta = redondear6(devuelto.get(l.id) ?? 0);
      return {
        lineaId: l.id,
        descripcion: impreso.lineas[i].descripcion,
        codigo: l.codigo,
        comun: comunes.has(l.id),
        tipoPrecio: l.tipoPrecio,
        granel: impreso.lineas[i].granel,
        unidadClave: l.unidadClave,
        factor: l.factor,
        cantidad: impreso.lineas[i].cantidad,
        precioCentavos: impreso.lineas[i].precioCentavos,
        descuentoCentavos: l.descuentoCentavos,
        importeCentavos: l.importeCentavos,
        cantidadDevuelta,
        cantidadDisponible: redondear6(l.cantidad - cantidadDevuelta),
      };
    }),
    subtotalCentavos: impreso.subtotalCentavos,
    descuentoCentavos: vista.lineas.reduce((s, l) => s + l.descuentoCentavos, 0),
    impuestos: impreso.impuestos,
    totalCentavos: impreso.totalCentavos,
    pagos: impreso.pagos.map((p, i) => ({ ...p, referencia: referencias[i] ?? null })),
    cambioCentavos: impreso.cambioCentavos,
    devoluciones: devolucionesDeTicket(ticketId),
  };
}
