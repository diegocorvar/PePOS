// Que escribio o escaneo el cajero al no encontrar nada: un codigo de barras o (parte de) un nombre.
// Longitudes de los codigos reales de la tienda: claves cortas de 6 digitos hasta GTIN-14.
import { parsearPresentacion } from './presentacion';
import { normalizarBusqueda } from './texto';

export const DIGITOS_CODIGO = { min: 6, max: 14 };

export type Captura = { tipo: 'codigo'; codigo: string } | { tipo: 'nombre'; nombre: string };

export function detectarCaptura(texto: string): Captura | null {
  const limpio = texto.trim().replace(/\s+/g, ' ');
  if (limpio === '') return null;
  const esCodigo = /^\d+$/.test(limpio) && limpio.length >= DIGITOS_CODIGO.min && limpio.length <= DIGITOS_CODIGO.max;
  return esCodigo ? { tipo: 'codigo', codigo: limpio } : { tipo: 'nombre', nombre: limpio };
}

export interface RestoVariante {
  presentacion: { cantidad: number; unidad: string } | null;
  sabor: string;
}

/**
 * Al crear una variante a partir de un nombre ("coca cola 600 ml cereza" sobre la familia "Coca Cola"): lo que no es
 * del producto base se reparte entre presentacion (si hay "numero unidad") y sabor.
 */
export function restoDeNombre(texto: string, familia: string): RestoVariante {
  const deFamilia = new Set(normalizarBusqueda(familia).split(' '));
  let resto = texto
    .trim()
    .split(/\s+/)
    .filter((p) => p && !deFamilia.has(normalizarBusqueda(p)))
    .join(' ');
  let presentacion: RestoVariante['presentacion'] = null;
  const m = /(^|\s)(\d+(?:[.,]\d+)?\s*[A-Za-z]+)(?=\s|$)/.exec(resto);
  if (m) {
    presentacion = parsearPresentacion(m[2]);
    if (presentacion) resto = `${resto.slice(0, m.index)} ${resto.slice(m.index + m[0].length)}`.trim().replace(/\s+/g, ' ');
  }
  return { presentacion, sabor: resto };
}
