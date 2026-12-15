// Utilidades compartidas por los repositorios.

/** Error con mensaje apto para mostrarse al cajero. */
export class ErrorNegocio extends Error {
  constructor(mensaje: string) {
    super(mensaje);
    this.name = 'ErrorNegocio';
  }
}

/** Codigo reservado del producto interno "Articulo comun" (no se escanea ni se lista). */
export const CODIGO_ARTICULO_COMUN = '__ARTICULO_COMUN__';

/** Cantidades REAL: se redondean a 6 decimales para no acumular ruido binario. */
export function redondear6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

export function esEntero(n: number): boolean {
  return Math.abs(n - Math.round(n)) < 1e-9;
}

export function bool(n: unknown): boolean {
  return n === 1 || n === true;
}

export function textoONulo(valor: string | null | undefined): string | null {
  const t = (valor ?? '').trim();
  return t === '' ? null : t;
}
