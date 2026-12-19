/**
 * La existencia es informativa: PePOS nunca bloquea una venta por ella (puede quedar en 0 o negativa).
 * Color en las listas: negativa en rojo (siempre); ambar = bajo stock con el mismo criterio del contador de la barra:
 * minimo capturado (> 0) y existencia en el minimo o por debajo. Minimo 0 = sin alerta.
 */
export function claseExistencia(existencia: number, minimo: number): string {
  if (existencia < 0) return ' error-texto';
  return minimo > 0 && existencia <= minimo ? ' aviso-texto' : '';
}

/** Existencia antes de sumar una entrada, sin residuos de coma flotante (ni "-0"). */
export function existenciaPrevia(resultante: number, entrada: number): number {
  return Math.round((resultante - entrada) * 1e6) / 1e6 || 0;
}
