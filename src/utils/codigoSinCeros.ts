// =====================================================================
// Respaldo del escaner: el mismo codigo con o sin ceros a la izquierda.
//
// Los codigos UPC-A de Eleventa se capturaron sin el 0 inicial ('11848455570'), y un lector configurado para
// mandar UPC-A completo o como EAN-13 manda '011848455570' o '0011848455570'. Solo se considera equivalente
// un codigo que difiere UNICAMENTE en ceros a la izquierda; nunca hay coincidencia aproximada.
// Lo usan main (busqueda y correccion) y el renderer (resaltar los ceros en el modal).
// =====================================================================

/** Lo escaneado debe tener al menos estos digitos: los codigos internos cortos ('01' vs '1') nunca se confunden. */
export const MIN_DIGITOS_ESCANEADOS = 6;
/** Sin los ceros, al menos estos digitos: '000001' no debe encontrar al producto interno '1'. */
export const MIN_DIGITOS_SIGNIFICATIVOS = 5;
/** Largo maximo de un codigo de barras (mismo limite que la ficha del producto). */
export const MAX_LARGO_CODIGO = 40;

/** Digitos sin los ceros iniciales, o null si el codigo no califica para el respaldo. */
export function claveSinCeros(codigo: string): string | null {
  if (!/^\d+$/.test(codigo) || codigo.length < MIN_DIGITOS_ESCANEADOS || codigo.length > MAX_LARGO_CODIGO) return null;
  const clave = codigo.replace(/^0+/, '');
  return clave.length >= MIN_DIGITOS_SIGNIFICATIVOS ? clave : null;
}

/**
 * Todas las formas del codigo que solo difieren en ceros a la izquierda, sin el propio codigo.
 * Se buscan con `codigo_barras IN (...)`, que usa el indice UNIQUE: no recorre la tabla.
 */
export function variantesConCeros(codigo: string): string[] {
  const clave = claveSinCeros(codigo);
  if (clave === null) return [];
  const formas: string[] = [];
  for (let n = 0; clave.length + n <= MAX_LARGO_CODIGO; n++) {
    const forma = '0'.repeat(n) + clave;
    if (forma !== codigo) formas.push(forma);
  }
  return formas;
}

/** '0012345' -> { ceros: '00', resto: '12345' } (para resaltar la diferencia). */
export function separarCeros(codigo: string): { ceros: string; resto: string } {
  const ceros = /^0*/.exec(codigo)?.[0] ?? '';
  return { ceros, resto: codigo.slice(ceros.length) };
}
