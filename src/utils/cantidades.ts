// Reglas de cantidad segun tipo de venta y unidad, compartidas por main y renderer.
// Un producto "a granel" abre la ventana de cantidad en caja. Con KG o LT se vende por peso/volumen
// (decimales y unidad a la vista); con PZA se cuenta por piezas enteras y se muestra como cualquier pieza.

import { cantidadATexto, centavosATexto, formatoCantidad, pesosACentavos, textoACantidad } from './format';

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

/**
 * Cantidad que de verdad se devuelve. La pantalla muestra y acepta 3 decimales, pero una venta por importe guarda 6
 * ($20 a $30/KG = 0.666667): si lo pedido se ve igual que lo disponible, es todo lo disponible.
 */
export function cantidadADevolver(pedida: number, disponible: number): number {
  return !Number.isInteger(disponible) && Math.round(pedida * 1000) === Math.round(disponible * 1000) ? disponible : pedida;
}

/** Lo que "Devolver todo" escribe en el campo: lo disponible como se ve, con 3 decimales a lo mas. */
export function textoDevolverTodo(disponible: number): string {
  return String(Math.round(disponible * 1000) / 1000);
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

/** Tope de una sola captura en la ventana de cantidad (kg, litros o piezas): frena un codigo escaneado dentro del campo */
export const MAXIMO_CAPTURA_GRANEL = 1000;

/** Campo que el cajero escribio al ultimo en la ventana de peso; el otro se calcula a partir de el. */
export type CampoGranel = 'cantidad' | 'importe';

export interface CapturaPeso {
  campo: CampoGranel;
  texto: string;
}

export const CAPTURA_PESO_VACIA: CapturaPeso = { campo: 'cantidad', texto: '' };

/** Peso o volumen hasta 3 decimales, importe hasta 2; sin signos. */
const FORMATO_CAMPO: Record<CampoGranel, RegExp> = { cantidad: /^\d*(?:[.,]\d{0,3})?$/, importe: /^\d*(?:[.,]\d{0,2})?$/ };

/** Siguiente estado al escribir en uno de los dos campos. Siempre es un objeto nuevo para que el input se repinte. */
export function editarCapturaPeso(anterior: CapturaPeso, campo: CampoGranel, texto: string): CapturaPeso {
  return FORMATO_CAMPO[campo].test(texto) ? { campo, texto } : { ...anterior };
}

/**
 * Los dos campos de la ventana de peso y lo que se agregaria al ticket. Desde el importe la cantidad conserva
 * 6 decimales (aunque el campo muestre 3) para que ROUND(cantidad x precio) reproduzca exactamente lo pedido.
 */
export function calcularCapturaPeso({ campo, texto }: CapturaPeso, precioCentavos: number) {
  let cantidad: number | null;
  let importeCentavos: number | null;
  if (campo === 'cantidad') {
    cantidad = textoACantidad(texto);
    importeCentavos = cantidad === null ? null : Math.round(cantidad * precioCentavos);
  } else {
    importeCentavos = pesosACentavos(texto);
    cantidad = importeCentavos === null || precioCentavos <= 0 ? null : Math.round((importeCentavos / precioCentavos) * 1e6) / 1e6;
  }
  return {
    cantidad,
    importeCentavos,
    textoCantidad: campo === 'cantidad' ? texto : cantidad === null ? '' : cantidadATexto(cantidad),
    textoImporte: campo === 'importe' ? texto : Number.isSafeInteger(importeCentavos) ? centavosATexto(importeCentavos as number) : '',
    /** Se ve al menos 0.001 y no pasa del tope */
    valida: cantidad !== null && Math.round(cantidad * 1000) >= 1 && cantidad <= MAXIMO_CAPTURA_GRANEL,
  };
}
