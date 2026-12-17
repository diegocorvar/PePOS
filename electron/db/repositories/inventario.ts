// =====================================================================
// Kardex. productos.inventario_actual es el saldo del kardex: SOLO se
// modifica aqui y siempre junto con su fila en historial_inventario.
// Debe llamarse dentro de una transaccion abierta por el llamador.
// =====================================================================
import { sql } from '../connection';
import { nuevoId } from '../identidad';
import { ErrorNegocio, redondear6 } from './comun';
import type { MovimientoKardex } from '../../../src/types/pos';

export type TipoMovimientoInventario =
  | 'inventario_inicial'
  | 'entrada_compra'
  | 'venta'
  | 'cancelacion_venta'
  | 'devolucion'
  | 'ajuste_manual'
  | 'merma';

export interface Movimiento {
  productoId: number;
  usuarioId: number;
  tipo: TipoMovimientoInventario;
  /** Con signo: + entra, - sale */
  cantidad: number;
  ticketId?: number | null;
  devolucionId?: number | null;
  nota?: string | null;
  /** Solo ajustes manuales: existencia contada fisicamente (el servidor la reconcilia con los deltas de otras cajas) */
  conteo?: number | null;
}

/** Aplica el movimiento y devuelve la existencia resultante. */
export function registrarMovimiento(m: Movimiento): number {
  const cantidad = redondear6(m.cantidad);
  const fila = sql(
    'UPDATE productos SET inventario_actual = ROUND(inventario_actual + ?, 6) WHERE id = ? RETURNING inventario_actual',
  ).get(cantidad, m.productoId) as { inventario_actual: number } | undefined;
  if (!fila) throw new ErrorNegocio(`Producto ${m.productoId} inexistente`);
  if (cantidad === 0) return fila.inventario_actual;

  sql(
    `INSERT INTO historial_inventario
       (id, producto_id, usuario_id, tipo_movimiento, cantidad, stock_resultante, ticket_id, devolucion_id, nota, conteo)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    nuevoId('historial_inventario'),
    m.productoId,
    m.usuarioId,
    m.tipo,
    cantidad,
    fila.inventario_actual,
    m.ticketId ?? null,
    m.devolucionId ?? null,
    m.nota ?? null,
    m.conteo === undefined || m.conteo === null ? null : redondear6(m.conteo),
  );
  return fila.inventario_actual;
}

export function kardexProducto(productoId: number, limite = 200): MovimientoKardex[] {
  const filas = sql(
    `SELECT h.id, h.tipo_movimiento, h.cantidad, h.stock_resultante, h.nota, h.ticket_id, u.usuario, h.creado_en
     FROM historial_inventario h
     JOIN usuarios u ON u.id = h.usuario_id
     WHERE h.producto_id = ?
     ORDER BY h.creado_en DESC, h.id DESC   -- los ids de cada terminal viven en rangos distintos: no ordenan por tiempo
     LIMIT ?`,
  ).all(productoId, limite) as {
    id: number;
    tipo_movimiento: string;
    cantidad: number;
    stock_resultante: number;
    nota: string | null;
    ticket_id: number | null;
    usuario: string;
    creado_en: string;
  }[];
  return filas.map((f) => ({
    id: f.id,
    tipoMovimiento: f.tipo_movimiento,
    cantidad: f.cantidad,
    stockResultante: f.stock_resultante,
    nota: f.nota,
    ticketId: f.ticket_id,
    usuario: f.usuario,
    creadoEn: f.creado_en,
  }));
}
