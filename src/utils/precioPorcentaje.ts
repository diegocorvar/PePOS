// Precio de venta a partir de un porcentaje de ganancia, y al reves (F3 → Precios).
// Convencion de Eleventa (solo guarda costo y precio): el % es sobre el costo ("markup"). PePOS lo respeta por
// defecto y ademas permite el % como margen sobre la venta. El impuesto incluido en el precio no es ganancia:
// el % se calcula sobre el precio NETO (precio / (1 + tasa)), igual que la ganancia de v_detalle_totales.

export type ModoPorcentaje = 'costo' | 'margen';

export const ETIQUETA_MODO: Record<ModoPorcentaje, string> = {
  costo: '% sobre costo',
  margen: '% margen',
};

interface ImpuestoCatalogo {
  id: number;
  tasaBp: number;
  incluidoEnPrecio: boolean;
}

/** Suma de las tasas (puntos base) de los impuestos del producto que ya vienen dentro del precio de venta */
export function tasaIncluidaBp(impuestoIds: readonly number[], impuestos: readonly ImpuestoCatalogo[]): number {
  let total = 0;
  for (const i of impuestos) if (i.incluidoEnPrecio && impuestoIds.includes(i.id)) total += i.tasaBp;
  return total;
}

/** Precio sin el impuesto incluido, en centavos (con decimales: se redondea solo al mostrar o guardar) */
export function precioNeto(ventaCentavos: number, tasaBp: number): number {
  return (ventaCentavos * 10000) / (10000 + Math.max(0, tasaBp));
}

/** Por que no se puede calcular el precio desde el %; null si si se puede */
export function errorPorcentaje(pct: number | null, modo: ModoPorcentaje): string | null {
  if (pct === null || !Number.isFinite(pct)) return 'Escribe un porcentaje valido';
  if (pct < 0) return 'El porcentaje no puede ser negativo';
  if (modo === 'margen' && pct >= 100) return 'El margen debe ser menor a 100%';
  if (pct > 10000) return 'Porcentaje demasiado alto';
  return null;
}

/**
 * Precio de venta (con el impuesto incluido) en centavos, redondeado al centavo.
 * - sobre costo: neto = costo × (1 + pct/100)
 * - margen:      neto = costo ÷ (1 − pct/100)
 * null sin costo (> 0) o con un porcentaje invalido.
 */
export function precioDesdePorcentaje(
  costoCentavos: number | null,
  pct: number | null,
  modo: ModoPorcentaje,
  tasaBp = 0,
): number | null {
  if (costoCentavos === null || costoCentavos <= 0 || errorPorcentaje(pct, modo) !== null) return null;
  // Todo en enteros (% en centesimas) y una sola division: 11000 × 1.4545 debe dar 15999.5 exacto, no 15999.4999…
  const p = Math.round((pct as number) * 100);
  const t = 10000 + Math.max(0, Math.round(tasaBp));
  const exacto = modo === 'costo' ? (costoCentavos * (10000 + p) * t) / 1e8 : (costoCentavos * t) / (10000 - p);
  const venta = Math.round(exacto);
  return Number.isSafeInteger(venta) ? venta : null;
}

/**
 * Porcentaje de ganancia que da un precio. Puede ser negativo (vende abajo del costo).
 * null sin costo (> 0), sin precio, o en modo margen con precio neto en 0.
 */
export function porcentajeDesdePrecio(
  costoCentavos: number | null,
  ventaCentavos: number | null,
  modo: ModoPorcentaje,
  tasaBp = 0,
): number | null {
  if (costoCentavos === null || costoCentavos <= 0 || ventaCentavos === null) return null;
  const neto = precioNeto(ventaCentavos, tasaBp);
  if (modo === 'costo') return ((neto - costoCentavos) / costoCentavos) * 100;
  return neto > 0 ? ((neto - costoCentavos) / neto) * 100 : null;
}
