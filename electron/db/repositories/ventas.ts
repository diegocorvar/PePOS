// =====================================================================
// Consulta de ventas cerradas y canceladas para "Ventas del Dia /
// Reembolsos": listado y detalle completo de un ticket. Las lineas y los
// importes del detalle salen de las mismas funciones que arman el ticket
// impreso, asi la vista previa y el papel coinciden.
// =====================================================================
import { normalizarTexto, sql } from '../connection';
import { CODIGO_ARTICULO_COMUN, ErrorNegocio, redondear6 } from './comun';
import { datosImpresion, obtenerTicket } from './tickets';
import { articulosDeLinea, esPorPeso } from '../../../src/utils/cantidades';
import type {
  DetalleVenta,
  DevolucionRegistrada,
  ListaVentas,
  MetodoPago,
  MetodoReembolso,
  TipoVenta,
  VentaDia,
} from '../../../src/types/pos';

/** Tope de filas: un dia normal no llega; un turno abierto varios dias podria. */
const MAXIMO = 1000;

interface FilaVenta {
  id: number;
  folio: number | null;
  serie: string;
  estado: 'cerrado' | 'cancelado';
  fecha: string;
  cliente: string | null;
  total_centavos: number;
  metodos: string | null;
  devuelto_centavos: number;
}

/** Cobradas y canceladas con productos. `donde` es un texto fijo de este archivo, nunca del usuario. */
function filasVentas(donde: string, ...valores: (string | number)[]): FilaVenta[] {
  return sql(
    `SELECT t.id, t.folio, t.serie, t.estado, COALESCE(t.cerrado_en, t.cancelado_en) AS fecha, c.nombre AS cliente,
            (SELECT COALESCE(SUM(total_centavos), 0) FROM v_detalle_totales WHERE ticket_id = t.id) AS total_centavos,
            (SELECT group_concat(DISTINCT p.metodo) FROM ticket_pagos p WHERE p.ticket_id = t.id) AS metodos,
            (SELECT COALESCE(SUM(dd.monto_reembolso_centavos), 0) FROM devoluciones dv
               JOIN devolucion_detalles dd ON dd.devolucion_id = dv.id WHERE dv.ticket_id = t.id) AS devuelto_centavos
     FROM tickets t
     LEFT JOIN clientes c ON c.id = t.cliente_id
     WHERE ${donde}
       AND (t.estado = 'cerrado'
            OR (t.estado = 'cancelado' AND EXISTS (SELECT 1 FROM ticket_detalles d WHERE d.ticket_id = t.id)))
     ORDER BY fecha DESC, t.id DESC LIMIT ${MAXIMO + 1}`,
  ).all(...valores) as FilaVenta[];
}

/** Articulos, avance de la devolucion y texto de busqueda de un ticket del listado. */
function resumenLineas(ticketId: number): Pick<VentaDia, 'articulos' | 'devolucion' | 'descripciones' | 'codigos'> {
  const lineas = sql(
    `SELECT d.descripcion_snapshot AS descripcion, d.cantidad, f.tipo_venta, u.clave AS unidad_clave,
            COALESCE(c.factor_conversion, 1) AS factor,
            COALESCE((SELECT SUM(dd.cantidad) FROM devolucion_detalles dd WHERE dd.ticket_detalle_id = d.id), 0) AS devuelta,
            (SELECT group_concat(x.codigo_barras, ' ') FROM producto_codigos x
             WHERE x.producto_id = d.producto_id AND x.eliminado = 0 AND x.codigo_barras <> ?) AS codigos
     FROM ticket_detalles d
     JOIN productos p         ON p.id = d.producto_id
     JOIN productos_familia f ON f.id = p.familia_id
     JOIN unidades_medida u   ON u.id = f.unidad_medida_id
     LEFT JOIN producto_codigos c ON c.id = d.codigo_id
     WHERE d.ticket_id = ?`,
  ).all(CODIGO_ARTICULO_COMUN, ticketId) as {
    descripcion: string;
    cantidad: number;
    tipo_venta: TipoVenta;
    unidad_clave: string;
    factor: number;
    devuelta: number;
    codigos: string | null;
  }[];

  const algo = lineas.some((l) => l.devuelta > 0);
  const todo = algo && lineas.every((l) => redondear6(l.cantidad - l.devuelta) <= 0);
  return {
    // Igual que en caja: una caja de 24 cuenta 1 y cada linea pesada cuenta 1
    articulos: redondear6(lineas.reduce((s, l) => s + articulosDeLinea(l.tipo_venta, l.unidad_clave, l.cantidad / l.factor), 0)),
    devolucion: todo ? 'total' : algo ? 'parcial' : 'ninguna',
    descripciones: normalizarTexto(lineas.map((l) => l.descripcion).join(' | ')),
    codigos: lineas.map((l) => l.codigos ?? '').join(' '),
  };
}

/** Ventas de un turno o de una fecha local 'YYYY-MM-DD' (hoy si no se indica), la mas reciente primero. */
export function listarVentas(filtro: { turnoId: number } | { fecha: string | null }): ListaVentas {
  let filas: FilaVenta[];
  if ('turnoId' in filtro) {
    filas = filasVentas('t.turno_id = ?', filtro.turnoId);
  } else {
    const dia = filtro.fecha ?? (sql("SELECT date('now', 'localtime')").pluck().get() as string);
    // Comparacion de texto por rango: mas barata que aplicar date() a cada ticket
    filas = filasVentas(
      "COALESCE(t.cerrado_en, t.cancelado_en) >= ? AND COALESCE(t.cerrado_en, t.cancelado_en) < date(?, '+1 day')",
      dia,
      dia,
    );
  }

  return {
    recortada: filas.length > MAXIMO,
    ventas: filas.slice(0, MAXIMO).map((f) => ({
      ticketId: f.id,
      folio: f.folio,
      serie: f.serie,
      estado: f.estado,
      fecha: f.fecha,
      cliente: f.cliente,
      totalCentavos: f.total_centavos,
      metodos: (f.metodos ? f.metodos.split(',') : []) as MetodoPago[],
      devueltoCentavos: f.devuelto_centavos,
      ...resumenLineas(f.id),
    })),
  };
}

/** Un ticket cancelado o abierto no tiene comprobante que reimprimir. */
export function exigirCobrado(ticketId: number): void {
  // .get() como en devoluciones.ts: la sentencia se cachea por texto y .pluck() se la cambiaria
  const estado = (sql('SELECT estado FROM tickets WHERE id = ?').get(ticketId) as { estado: string } | undefined)?.estado;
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
      `SELECT d.descripcion_snapshot AS descripcion, dd.cantidad, dd.monto_reembolso_centavos AS monto, f.tipo_venta,
              u.clave AS unidad_clave
       FROM devolucion_detalles dd
       JOIN ticket_detalles d    ON d.id = dd.ticket_detalle_id
       JOIN productos p          ON p.id = d.producto_id
       JOIN productos_familia f  ON f.id = p.familia_id
       JOIN unidades_medida u    ON u.id = f.unidad_medida_id
       WHERE dd.devolucion_id = ? ORDER BY dd.id`,
    ).all(c.id) as { descripcion: string; cantidad: number; monto: number; tipo_venta: TipoVenta; unidad_clave: string }[];
    return {
      ...c,
      totalCentavos: lineas.reduce((s, l) => s + l.monto, 0),
      lineas: lineas.map((l) => ({
        descripcion: l.descripcion,
        cantidad: l.cantidad,
        porPeso: esPorPeso(l.tipo_venta, l.unidad_clave),
        montoCentavos: l.monto,
      })),
    };
  });
}

export function detalleVenta(ticketId: number): DetalleVenta {
  const cab = sql(
    `SELECT t.folio, t.serie, t.estado, t.turno_id, t.motivo_cancelacion, COALESCE(t.cerrado_en, t.cancelado_en) AS fecha
     FROM tickets t WHERE t.id = ? AND t.estado <> 'abierto'`,
  ).get(ticketId) as
    | { folio: number | null; serie: string; estado: 'cerrado' | 'cancelado'; turno_id: number; motivo_cancelacion: string | null; fecha: string }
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
    serie: cab.serie,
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
        porPeso: impreso.lineas[i].porPeso,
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
