// =====================================================================
// Identificadores globales: id = terminal_id * 2^40 + n.
//
// Cada terminal numera sus filas dentro de su propio rango, asi dos cajas sin
// internet nunca generan el mismo id. La terminal 0 (la primera PC) conserva
// los ids que ya existian: todos son menores que 2^40.
//
// NUNCA usar `id >> 40` ni `|`, `&`: en JavaScript los operadores de bits
// truncan a 32 bits y destruyen el id. Todo calculo pasa por este archivo
// (misma aritmetica que `Math.floor(id / 2 ** 40)`). En SQLite y Postgres, que
// manejan enteros de 64 bits, si aplica `id >> 40`.
//
// Ids negativos: reservados al sistema (p. ej. el articulo comun interno);
// no pertenecen a ninguna terminal.
// =====================================================================

/** Bits del contador local de cada terminal. */
export const BITS_CONTADOR = 40;
/** 2^40: tamano del rango de cada terminal. */
export const TAMANO_RANGO = 2 ** BITS_CONTADOR;
/** Mayor contador local (n) de una terminal. */
export const CONTADOR_MAXIMO = TAMANO_RANGO - 1;
/** El ultimo id de la terminal 8191 es 2^53 - 1: las terminales 0 a 8191 caben en un Number sin perder precision. */
export const TERMINAL_MAXIMA = 8191;

export function esTerminalValida(terminalId: unknown): terminalId is number {
  return typeof terminalId === 'number' && Number.isInteger(terminalId) && terminalId >= 0 && terminalId <= TERMINAL_MAXIMA;
}

/** terminal_id * 2^40 + n. `n` va de 1 a 2^40 - 1. */
export function construirId(terminalId: number, n: number): number {
  if (!esTerminalValida(terminalId)) throw new RangeError(`terminal_id fuera de rango: ${terminalId}`);
  if (!Number.isInteger(n) || n < 1 || n > CONTADOR_MAXIMO) throw new RangeError(`contador fuera de rango: ${n}`);
  return terminalId * TAMANO_RANGO + n;
}

/** Terminal que emitio el id (parte entera de id / 2^40). Los ids negativos del sistema devuelven -1. */
export function terminalDeId(id: number): number {
  if (!Number.isSafeInteger(id)) throw new RangeError(`id invalido: ${id}`);
  return Math.floor(id / TAMANO_RANGO);
}

/** Parte local `n` del id (lo que queda dentro del rango de su terminal). */
export function contadorDeId(id: number): number {
  return id - terminalDeId(id) * TAMANO_RANGO;
}

/** Primer id posible (incluido) y primero fuera (excluido) del rango de una terminal. */
export function rangoDeTerminal(terminalId: number): { desde: number; hasta: number } {
  if (!esTerminalValida(terminalId)) throw new RangeError(`terminal_id fuera de rango: ${terminalId}`);
  return { desde: terminalId * TAMANO_RANGO, hasta: (terminalId + 1) * TAMANO_RANGO };
}

/** Serie de folios: 1 a 3 caracteres (letras mayusculas o digitos), empezando por letra. Ej. 'A', 'B', 'W1'. */
export const PATRON_SERIE = /^[A-Z][A-Z0-9]{0,2}$/;

export function esSerieValida(serie: unknown): serie is string {
  return typeof serie === 'string' && PATRON_SERIE.test(serie);
}
