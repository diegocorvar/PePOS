// =====================================================================
// Devoluciones sobre tickets cerrados. El reembolso sale del turno vigente
// (v_turno_resumen descuenta las devoluciones en efectivo) y la mercancia
// regresa al kardex como 'devolucion'. Los triggers del esquema validan que
// el ticket este cerrado y que no se devuelva mas de lo vendido.
// =====================================================================
import { sql, transaccion } from '../connection';
import { nuevoId } from '../identidad';
import { ErrorNegocio, bool, esEntero, redondear6, textoONulo } from './comun';
import { registrarMovimiento } from './inventario';
import { efectivoDisponible } from './corteGrupo';
import { admiteDecimalesDevolucion, cantidadADevolver } from '../../../src/utils/cantidades';
import type { ContextoCaja } from './tickets';
import type { DevolucionInput, DevolucionResultado, LineaDevolvible, MetodoReembolso, TipoVenta } from '../../../src/types/pos';

const METODOS: MetodoReembolso[] = ['efectivo', 'tarjeta', 'transferencia', 'credito'];

export function lineasDevolvibles(ticketId: number): LineaDevolvible[] {
  // Sin JOIN a v_detalle_devuelto: esa vista agrupa y SQLite la materializa con todo el historial
  const filas = sql(
    `SELECT d.id, d.descripcion_snapshot, p.tipo_venta, u.clave AS unidad_clave, u.permite_decimales,
            d.cantidad, vt.total_centavos,
            d.cantidad - COALESCE((SELECT SUM(dd.cantidad) FROM devolucion_detalles dd WHERE dd.ticket_detalle_id = d.id), 0)
              AS cantidad_disponible
     FROM ticket_detalles d
     JOIN v_detalle_totales vt ON vt.ticket_detalle_id = d.id
     JOIN v_productos p ON p.id = d.producto_id
     JOIN unidades_medida u ON u.id = p.unidad_medida_id
     WHERE d.ticket_id = ?
     ORDER BY d.id`,
  ).all(ticketId) as {
    id: number;
    descripcion_snapshot: string;
    tipo_venta: TipoVenta;
    unidad_clave: string;
    permite_decimales: number;
    cantidad: number;
    cantidad_disponible: number;
    total_centavos: number;
  }[];
  return filas.map((f) => ({
    lineaId: f.id,
    descripcion: f.descripcion_snapshot,
    tipoVenta: f.tipo_venta,
    unidadClave: f.unidad_clave,
    permiteDecimales: admiteDecimalesDevolucion(bool(f.permite_decimales), f.cantidad, redondear6(f.cantidad_disponible)),
    cantidadVendida: f.cantidad,
    cantidadDisponible: redondear6(f.cantidad_disponible),
    importeCentavos: f.total_centavos,
  }));
}

export function registrarDevolucion(input: DevolucionInput, ctx: ContextoCaja): DevolucionResultado {
  if (!METODOS.includes(input.metodo)) throw new ErrorNegocio('Metodo de reembolso invalido');
  const pedidas = input.lineas.filter((l) => l.cantidad > 0);
  if (pedidas.length === 0) throw new ErrorNegocio('Indica la cantidad a devolver');

  return transaccion(() => {
    const ticket = sql('SELECT estado FROM tickets WHERE id = ?').get(input.ticketId) as { estado: string } | undefined;
    if (!ticket) throw new ErrorNegocio('Ese ticket aún no está en esta caja: todavía no se sincroniza. Inténtalo cuando haya conexión.');
    if (ticket.estado !== 'cerrado') throw new ErrorNegocio('Solo se devuelve sobre tickets cobrados');
    // Efectivo en caja ANTES de este reembolso (en un corte compartido, el del periodo de todo el grupo)
    const disponible = input.metodo === 'efectivo' ? efectivoDisponible(ctx.turnoId) : 0;

    const devolucionId = nuevoId('devoluciones');
    sql(
      'INSERT INTO devoluciones (id, ticket_id, turno_id, usuario_id, metodo_reembolso, motivo) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(devolucionId, input.ticketId, ctx.turnoId, ctx.usuarioId, input.metodo, textoONulo(input.motivo));

    const disponibles = new Map(lineasDevolvibles(input.ticketId).map((l) => [l.lineaId, l]));
    let reembolso = 0;
    for (const pedida of pedidas) {
      const linea = disponibles.get(pedida.lineaId);
      if (!linea) throw new ErrorNegocio('La linea no pertenece al ticket');
      const cantidad = cantidadADevolver(redondear6(pedida.cantidad), linea.cantidadDisponible);
      if (cantidad > linea.cantidadDisponible) throw new ErrorNegocio(`${linea.descripcion}: excede lo vendido`);
      if (!linea.permiteDecimales && !esEntero(cantidad)) {
        throw new ErrorNegocio(`${linea.descripcion}: la cantidad debe ser entera`);
      }
      // La ultima fraccion devuelve el remanente exacto para no perder centavos por redondeo
      const previo = sql(
        'SELECT COALESCE(SUM(monto_reembolso_centavos), 0) FROM devolucion_detalles WHERE ticket_detalle_id = ? AND devolucion_id <> ?',
      )
        .pluck()
        .get(linea.lineaId, devolucionId) as number;
      const esElResto = cantidad === linea.cantidadDisponible;
      const monto = esElResto
        ? linea.importeCentavos - previo
        : Math.round((linea.importeCentavos * cantidad) / linea.cantidadVendida);
      // El trigger compara contra la resta sin redondear (0.3 - 0.1 = 0.19999999999999998): el resto no puede pasarla.
      // Nunca se guarda mas que la cantidad redondeada, o la nube anotaria una devolucion excedida.
      const guardada = esElResto
        ? Math.min(cantidad, sql('SELECT cantidad_disponible FROM v_detalle_devuelto WHERE ticket_detalle_id = ?').pluck().get(linea.lineaId) as number)
        : cantidad;
      sql(
        'INSERT INTO devolucion_detalles (id, devolucion_id, ticket_detalle_id, cantidad, monto_reembolso_centavos) VALUES (?, ?, ?, ?, ?)',
      ).run(nuevoId('devolucion_detalles'), devolucionId, linea.lineaId, guardada, monto);
      reembolso += monto;

      // Mercancia de regreso al inventario (los paquetes regresan sus componentes)
      const productoId = (sql('SELECT producto_id FROM ticket_detalles WHERE id = ?').pluck().get(linea.lineaId) as number);
      if (linea.tipoVenta === 'paquete') {
        const comps = sql(
          `SELECT c.producto_id, c.cantidad_por_paquete, p.controla_inventario
           FROM ticket_detalle_componentes c JOIN v_productos p ON p.id = c.producto_id WHERE c.ticket_detalle_id = ?`,
        ).all(linea.lineaId) as { producto_id: number; cantidad_por_paquete: number; controla_inventario: number }[];
        for (const c of comps) {
          if (bool(c.controla_inventario)) {
            registrarMovimiento({
              productoId: c.producto_id,
              usuarioId: ctx.usuarioId,
              tipo: 'devolucion',
              cantidad: cantidad * c.cantidad_por_paquete,
              ticketId: input.ticketId,
              devolucionId,
              nota: 'Devolucion de paquete',
            });
          }
        }
      } else {
        const controla = sql('SELECT controla_inventario FROM v_productos WHERE id = ?').pluck().get(productoId) as number;
        if (bool(controla)) {
          registrarMovimiento({
            productoId,
            usuarioId: ctx.usuarioId,
            tipo: 'devolucion',
            cantidad,
            ticketId: input.ticketId,
            devolucionId,
            nota: textoONulo(input.motivo) ?? 'Devolucion',
          });
        }
      }
    }

    if (input.metodo === 'efectivo' && reembolso > disponible) {
      throw new ErrorNegocio('El reembolso excede el efectivo disponible en caja');
    }
    return { devolucionId, reembolsoCentavos: reembolso };
  });
}
