// Reglas de las promociones por cantidad (tabla promociones_cantidad), compartidas por main y renderer.
// Un rango es [desde, hasta] inclusivo en unidades base; hasta = null significa «en adelante».
// En piezas solo se aceptan enteros; en lo que se vende por peso o volumen (KG/LT), hasta 3 decimales.

export interface RangoPromocion {
  id?: number;
  desde: number;
  hasta: number | null;
}

export interface DatosPromocion extends RangoPromocion {
  nombre: string;
  precioCentavos: number;
}

export type CampoPromocion = 'nombre' | 'producto' | 'desde' | 'hasta' | 'precio';

export interface ErrorPromocion {
  campo: CampoPromocion;
  mensaje: string;
}

export const MAX_NOMBRE_PROMOCION = 80;
/** Tope razonable de cantidad: evita errores de captura (un codigo de barras pegado en «Hasta») */
export const MAX_CANTIDAD_PROMOCION = 1_000_000;

export function decimalesPromocion(porPeso: boolean): 0 | 3 {
  return porPeso ? 3 : 0;
}

function decimalesDe(valor: number): number {
  for (let d = 0; d <= 6; d++) {
    const escalado = valor * 10 ** d;
    if (Math.abs(escalado - Math.round(escalado)) < 1e-6) return d;
  }
  return 7;
}

/** null si la cantidad es valida para la unidad del producto */
export function errorCantidad(valor: number, porPeso: boolean): string | null {
  if (!Number.isFinite(valor) || valor <= 0) return 'debe ser mayor que cero';
  if (valor > MAX_CANTIDAD_PROMOCION) return 'es demasiado grande';
  if (decimalesDe(valor) > decimalesPromocion(porPeso)) {
    return porPeso ? 'admite a lo más 3 decimales' : 'debe ser un número entero de piezas';
  }
  return null;
}

/** Dos rangos inclusivos se traslapan si comparten al menos una cantidad (3 y 3–5 se traslapan en 3). */
export function rangosSeTraslapan(a: RangoPromocion, b: RangoPromocion): boolean {
  const finA = a.hasta ?? Number.POSITIVE_INFINITY;
  const finB = b.hasta ?? Number.POSITIVE_INFINITY;
  return a.desde <= finB && b.desde <= finA;
}

export function textoRango(r: RangoPromocion, fmt: (n: number) => string): string {
  return r.hasta === null ? `${fmt(r.desde)} en adelante` : `${fmt(r.desde)} a ${fmt(r.hasta)}`;
}

/**
 * Valida una promocion contra las demas promociones activas del mismo producto (`otras`, sin la que se edita).
 * Devuelve el primer error, con el campo para marcarlo en el formulario.
 */
export function validarPromocion(
  p: DatosPromocion,
  porPeso: boolean,
  otras: readonly RangoPromocion[],
  fmt: (n: number) => string = String,
): ErrorPromocion | null {
  if (p.nombre.trim() === '') return { campo: 'nombre', mensaje: 'Escribe el nombre de la promoción' };
  if (p.nombre.trim().length > MAX_NOMBRE_PROMOCION) return { campo: 'nombre', mensaje: `El nombre admite ${MAX_NOMBRE_PROMOCION} caracteres` };
  const eDesde = errorCantidad(p.desde, porPeso);
  if (eDesde) return { campo: 'desde', mensaje: `«Desde» ${eDesde}` };
  if (p.hasta !== null) {
    const eHasta = errorCantidad(p.hasta, porPeso);
    if (eHasta) return { campo: 'hasta', mensaje: `«Hasta» ${eHasta}` };
    if (p.hasta < p.desde) return { campo: 'hasta', mensaje: '«Hasta» no puede ser menor que «Desde»' };
  }
  if (!Number.isSafeInteger(p.precioCentavos) || p.precioCentavos <= 0) {
    return { campo: 'precio', mensaje: 'El precio de promoción debe ser mayor que cero' };
  }
  const choque = otras.find((o) => o.id !== p.id && rangosSeTraslapan(p, o));
  if (choque) {
    return {
      campo: 'desde',
      mensaje: `Se traslapa con otra promoción del mismo producto (${textoRango(choque, fmt)}). Ajusta «Desde» o «Hasta».`,
    };
  }
  return null;
}

/** El precio de promocion queda por debajo del costo: se avisa, pero no se impide guardar. */
export function promocionBajoCosto(precioCentavos: number, costoCentavos: number): boolean {
  return costoCentavos > 0 && precioCentavos < costoCentavos;
}
