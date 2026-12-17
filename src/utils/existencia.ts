/**
 * La existencia es informativa: PePOS nunca bloquea una venta por ella (puede quedar en 0 o negativa).
 * Color en las listas: negativa en rojo; en el minimo o por debajo, en ambar.
 */
export function claseExistencia(existencia: number, minimo: number): string {
  return existencia < 0 ? ' error-texto' : existencia <= minimo ? ' aviso-texto' : '';
}

/** Existencia antes de sumar una entrada, sin residuos de coma flotante (ni "-0"). */
export function existenciaPrevia(resultante: number, entrada: number): number {
  return Math.round((resultante - entrada) * 1e6) / 1e6 || 0;
}
