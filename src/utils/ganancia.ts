// Ganancia sobre el costo ("+$4.50 · 33.3% ganancia") compartida por F3 y los modales de F4.
import { formatoMoneda, formatoPorcentaje } from './format';

export interface Ganancia {
  /** Vende al costo o por debajo (solo con costo capturado) */
  perdida: boolean;
  sinCosto: boolean;
  /** "+$4.50" / "−$1.00" */
  texto: string;
  /** Sobre el costo; null sin costo */
  porcentaje: string | null;
}

/** null mientras falte el precio de venta o alguno de los importes sea invalido. Costo vacio (null) cuenta como 0. */
export function calcularGanancia(costoCentavos: number | null, ventaCentavos: number | null): Ganancia | null {
  if (ventaCentavos === null) return null;
  const costo = costoCentavos ?? 0;
  const g = ventaCentavos - costo;
  return {
    perdida: costo > 0 && ventaCentavos <= costo,
    sinCosto: costo === 0,
    texto: `${g < 0 ? '−' : '+'}${formatoMoneda(Math.abs(g))}`,
    porcentaje: costo > 0 ? formatoPorcentaje((g / costo) * 100) : null,
  };
}
