// Series financieras del modulo Corte > Graficas. Todo sale de las vistas v_* y de los libros de caja;
// nada se guarda precalculado.
import { sql } from '../connection';
import { ErrorNegocio } from './comun';
import { fechaFiltro } from './turnos';
import type { GranularidadReporte, PuntoReporte, ReporteFinanzas } from '../../../src/types/pos';

/** Expresion SQLite que agrupa un timestamp 'YYYY-MM-DD HH:MM:SS' en la clave del punto. */
export const CLAVE: Record<GranularidadReporte, (col: string) => string> = {
  hora: (col) => `substr(${col}, 12, 2)`,
  dia: (col) => `substr(${col}, 1, 10)`,
  mes: (col) => `substr(${col}, 1, 7)`,
};

const vacio = (clave: string): PuntoReporte => ({
  clave,
  ventasCentavos: 0,
  gananciaCentavos: 0,
  ingresosCentavos: 0,
  proveedoresCentavos: 0,
  gastosCentavos: 0,
  tickets: 0,
});

/**
 * Ventas y ganancia: tickets cerrados (v_tickets_totales) por fecha de cierre.
 * Ingresos: ventas cobradas (sin credito/fiado) + abonos de clientes.
 * Proveedores y gastos: movimientos_caja 'pago_proveedor' y 'salida'.
 * Metodos de pago: ticket_pagos de los tickets cerrados del intervalo.
 * Los puntos devueltos son solo los que tienen datos; el renderer rellena con ceros el resto del intervalo.
 */
export function reporteFinanzas(desde: string, hasta: string, granularidad: GranularidadReporte): ReporteFinanzas {
  const d = fechaFiltro(desde, 'Desde');
  const h = fechaFiltro(hasta, 'Hasta');
  if (!d || !h) throw new ErrorNegocio('Indica el intervalo');
  if (d > h) throw new ErrorNegocio('"Desde" no puede ser posterior a "Hasta"');
  const clave = CLAVE[granularidad];
  if (!clave) throw new ErrorNegocio('Granularidad invalida');

  const puntos = new Map<string, PuntoReporte>();
  const punto = (k: string): PuntoReporte => {
    let p = puntos.get(k);
    if (!p) puntos.set(k, (p = vacio(k)));
    return p;
  };

  const ventas = sql(
    `SELECT ${clave('t.cerrado_en')} AS k, COUNT(*) AS tickets,
            SUM(v.total_centavos) AS ventas, SUM(v.ganancia_centavos) AS ganancia
     FROM tickets t JOIN v_tickets_totales v ON v.ticket_id = t.id
     WHERE t.estado = 'cerrado' AND date(t.cerrado_en) BETWEEN ? AND ?
     GROUP BY k`,
  ).all(d, h) as { k: string; tickets: number; ventas: number; ganancia: number }[];
  for (const f of ventas) {
    const p = punto(f.k);
    p.tickets = f.tickets;
    p.ventasCentavos = f.ventas;
    p.gananciaCentavos = f.ganancia;
  }

  const cobrado = sql(
    `SELECT ${clave('t.cerrado_en')} AS k, SUM(p.monto_centavos) AS monto
     FROM ticket_pagos p JOIN tickets t ON t.id = p.ticket_id
     WHERE t.estado = 'cerrado' AND p.metodo <> 'credito' AND date(t.cerrado_en) BETWEEN ? AND ?
     GROUP BY k`,
  ).all(d, h) as { k: string; monto: number }[];
  for (const f of cobrado) punto(f.k).ingresosCentavos += f.monto;

  const abonos = sql(
    `SELECT ${clave('creado_en')} AS k, SUM(monto_centavos) AS monto
     FROM abonos_clientes WHERE date(creado_en) BETWEEN ? AND ? GROUP BY k`,
  ).all(d, h) as { k: string; monto: number }[];
  for (const f of abonos) punto(f.k).ingresosCentavos += f.monto;

  const salidas = sql(
    `SELECT ${clave('creado_en')} AS k, tipo, SUM(monto_centavos) AS monto
     FROM movimientos_caja WHERE tipo IN ('salida','pago_proveedor') AND date(creado_en) BETWEEN ? AND ?
     GROUP BY k, tipo`,
  ).all(d, h) as { k: string; tipo: 'salida' | 'pago_proveedor'; monto: number }[];
  for (const f of salidas) {
    if (f.tipo === 'salida') punto(f.k).gastosCentavos = f.monto;
    else punto(f.k).proveedoresCentavos = f.monto;
  }

  const metodos = { efectivo: 0, tarjeta: 0, transferencia: 0, vales: 0, credito: 0 };
  const filasMetodo = sql(
    `SELECT p.metodo, SUM(p.monto_centavos) AS monto
     FROM ticket_pagos p JOIN tickets t ON t.id = p.ticket_id
     WHERE t.estado = 'cerrado' AND date(t.cerrado_en) BETWEEN ? AND ?
     GROUP BY p.metodo`,
  ).all(d, h) as { metodo: keyof typeof metodos; monto: number }[];
  for (const f of filasMetodo) if (f.metodo in metodos) metodos[f.metodo] = f.monto;

  const lista = [...puntos.values()].sort((a, b) => (a.clave < b.clave ? -1 : 1));
  const totales: Omit<PuntoReporte, 'clave'> = {
    ventasCentavos: 0,
    gananciaCentavos: 0,
    ingresosCentavos: 0,
    proveedoresCentavos: 0,
    gastosCentavos: 0,
    tickets: 0,
  };
  for (const p of lista) {
    totales.ventasCentavos += p.ventasCentavos;
    totales.gananciaCentavos += p.gananciaCentavos;
    totales.ingresosCentavos += p.ingresosCentavos;
    totales.proveedoresCentavos += p.proveedoresCentavos;
    totales.gastosCentavos += p.gastosCentavos;
    totales.tickets += p.tickets;
  }
  return { granularidad, puntos: lista, totales, metodos };
}
