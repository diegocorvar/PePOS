// Ganancia sobre el costo ("+$4.50 · 33.3% ganancia") compartida por F3 y los modales de F4.
// Con impuesto incluido en el precio, la ganancia es sobre el precio neto (igual que v_detalle_totales).
import { formatoMoneda, formatoPorcentaje } from './format';
import { porcentajeDesdePrecio, precioNeto } from './precioPorcentaje';

export interface Ganancia {
  /** Vende al costo o por debajo (solo con costo capturado) */
  perdida: boolean;
  sinCosto: boolean;
  /** "+$4.50" / "−$1.00" */
  texto: string;
  /** Sobre el costo; null sin costo */
  porcentaje: string | null;
  /** Margen sobre la venta neta; null sin costo */
  margen: string | null;
}

/** null mientras falte el precio de venta o alguno de los importes sea invalido. Costo vacio (null) cuenta como 0. */
export function calcularGanancia(costoCentavos: number | null, ventaCentavos: number | null, tasaIncluidaBp = 0): Ganancia | null {
  if (ventaCentavos === null) return null;
  const costo = costoCentavos ?? 0;
  const g = Math.round(precioNeto(ventaCentavos, tasaIncluidaBp)) - costo;
  const sobreCosto = porcentajeDesdePrecio(costo, ventaCentavos, 'costo', tasaIncluidaBp);
  const margen = porcentajeDesdePrecio(costo, ventaCentavos, 'margen', tasaIncluidaBp);
  return {
    perdida: costo > 0 && g <= 0,
    sinCosto: costo === 0,
    texto: `${g < 0 ? '−' : '+'}${formatoMoneda(Math.abs(g))}`,
    porcentaje: sobreCosto === null ? null : formatoPorcentaje(sobreCosto),
    margen: margen === null ? null : formatoPorcentaje(margen),
  };
}
