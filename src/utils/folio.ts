// Busqueda de tickets por folio: el cajero puede teclear el numero ("94207") o el folio completo con su serie ("A-94207").
import { formatoFolio } from './format';

/**
 * `termino` ya viene normalizado (minusculas, sin acentos ni '#'). Coincide por prefijo, igual que antes con el
 * numero solo: "942" encuentra "A-94207" y "a-942" tambien. Un ticket sin folio (cancelado antes de cobrarse) no coincide.
 */
export function coincideFolio(serie: string, folio: number | null, termino: string): boolean {
  if (folio === null) return false;
  return String(folio).startsWith(termino) || formatoFolio(serie, folio).toLowerCase().startsWith(termino);
}
