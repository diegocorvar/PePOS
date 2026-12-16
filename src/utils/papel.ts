// Geometria del papel termico: la usan el proceso main (al imprimir) y Configuracion.

export const MINIMO_COLUMNAS = 24;
export const MAXIMO_COLUMNAS = 64;

export const FUENTES_TICKET = ['Consolas', 'Courier New', 'Lucida Console', 'Cascadia Mono'] as const;

/** Columnas con la fuente A de la impresora (12 puntos por caracter) */
export function columnasFuenteA(anchoPapel: 58 | 80): number {
  return anchoPapel === 80 ? 48 : 32;
}

/** Columnas con la fuente B (9 puntos por caracter) */
export function columnasFuenteB(anchoPapel: 58 | 80): number {
  return anchoPapel === 80 ? 64 : 42;
}

export function anchoImprimibleMm(anchoPapel: 58 | 80): number {
  return anchoPapel === 80 ? 72 : 48;
}
