// Reglas de cantidad segun tipo de venta y unidad, compartidas por main y renderer.
// Un producto "a granel" abre la ventana de cantidad en caja. Con KG o LT se vende por peso/volumen
// (decimales y unidad a la vista); con PZA se cuenta por piezas enteras y se muestra como cualquier pieza.

import { formatoCantidad } from './format';

export const UNIDAD_PIEZA = 'PZA';

/** Unidades con las que se puede vender a granel: las que admiten decimales y la pieza. */
export function unidadValidaGranel(u: { clave: string; permiteDecimales: boolean }): boolean {
  return u.permiteDecimales || u.clave === UNIDAD_PIEZA;
}

/** La cantidad se muestra con 3 decimales y su unidad (kg, lt). */
export function esPorPeso(tipoVenta: string, unidadClave: string): boolean {
  return tipoVenta === 'granel' && unidadClave !== UNIDAD_PIEZA;
}

/**
 * Lo que suman o restan las teclas + y -, en lo que muestra la columna Cant.: medio kilo o litro en lo pesado,
 * una pieza (o presentacion) en lo demas.
 */
export function pasoDeTecla(tipoVenta: string, unidadClave: string): number {
  return esPorPeso(tipoVenta, unidadClave) ? 0.5 : 1;
}

const fraccionaria = (n: number): boolean => Math.abs(n - Math.round(n)) > 1e-9;

/**
 * Cuanto suma una linea al contador de articulos: las presentaciones vendidas (3 piezas = 3; una caja de 24 = 1).
 * Lo pesado cuenta 1 por linea; tambien una cantidad fraccionaria a granel, que solo queda de una venta por peso
 * de un producto que despues paso a PZA.
 */
export function articulosDeLinea(tipoVenta: string, unidadClave: string, presentaciones: number): number {
  const pesada = esPorPeso(tipoVenta, unidadClave) || (tipoVenta === 'granel' && fraccionaria(presentaciones));
  return pesada ? 1 : presentaciones;
}

/** Columna Cant. de la venta: '0.350 KG', '2 × 24' (presentacion) o '3'. */
export function textoCantidadLinea(l: { tipoVenta: string; unidadClave: string; cantidad: number; factor: number }): string {
  if (esPorPeso(l.tipoVenta, l.unidadClave)) return `${formatoCantidad(l.cantidad, true)} ${l.unidadClave}`;
  if (l.factor !== 1) return `${formatoCantidad(l.cantidad / l.factor)} × ${l.factor}`;
  return formatoCantidad(l.cantidad);
}

/**
 * Si una devolucion de la linea admite decimales. Ademas de las unidades fraccionables, una linea cuya cantidad
 * ya es fraccionaria (se vendio por peso y el producto paso despues a PZA) se puede seguir devolviendo.
 */
export function admiteDecimalesDevolucion(unidadFraccionable: boolean, vendida: number, disponible: number): boolean {
  return unidadFraccionable || fraccionaria(vendida) || fraccionaria(disponible);
}

/** Cantidad de piezas capturada: entero de 1 en adelante, sin signos ni separadores. */
export function textoAPiezas(texto: string): number | null {
  if (!/^\d+$/.test(texto)) return null;
  const n = Number(texto);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

export interface CapturaPiezas {
  texto: string;
  /** Se intento un decimal despues de unos digitos: no se admiten mas hasta borrar ("2.5" no se vuelve 25) */
  bloqueada: boolean;
  /** Se rechazo lo ultimo que se escribio o pego */
  rechazo: boolean;
}

export const CAPTURA_PIEZAS_VACIA: CapturaPiezas = { texto: '', bloqueada: false, rechazo: false };

/** Siguiente estado del campo de piezas ante el valor que quedaria al escribir, pegar o borrar. */
export function editarPiezas(anterior: CapturaPiezas, nuevo: string): CapturaPiezas {
  const agrega = nuevo.length > anterior.texto.length && nuevo.startsWith(anterior.texto);
  if (anterior.bloqueada && agrega) return { ...anterior, rechazo: true };
  if (/^\d*$/.test(nuevo)) return { texto: nuevo, bloqueada: false, rechazo: false };
  return { texto: anterior.texto, bloqueada: anterior.texto !== '' && /[.,]/.test(nuevo), rechazo: true };
}
