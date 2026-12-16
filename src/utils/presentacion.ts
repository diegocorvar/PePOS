// =====================================================================
// Presentacion estructurada: cantidad numerica + unidad estandarizada.
// El texto canonico ("600 ml", "1.5 L") se construye SIEMPRE desde aqui, para
// que "600ml", "600 ml" y "600 ML" no existan como valores distintos.
// Sin Intl ni toFixed: es el valor que se guarda en SQLite (punto decimal fijo).
// Lo usan el proceso main (repositorio) y el renderer (vista previa).
// =====================================================================

/** Unidades permitidas, con su escritura canonica (nota la "L" mayuscula). */
export const UNIDADES_PRESENTACION = ['g', 'kg', 'ml', 'L', 'pza', 'paq', 'sobre', 'lata', 'botella', 'rollo'] as const;
export type UnidadPresentacion = (typeof UNIDADES_PRESENTACION)[number];

/** Valor del selector de unidad cuando la presentacion es una descripcion ("Familiar", "Chico") */
export const UNIDAD_TEXTO_LIBRE = '__texto__';

export const MAX_CANTIDAD_PRESENTACION = 100000;

const SINONIMOS: Record<string, UnidadPresentacion> = {
  g: 'g', gr: 'g', grs: 'g', gramo: 'g', gramos: 'g',
  kg: 'kg', kgs: 'kg', kilo: 'kg', kilos: 'kg',
  ml: 'ml', mililitro: 'ml', mililitros: 'ml',
  l: 'L', lt: 'L', lts: 'L', litro: 'L', litros: 'L',
  pza: 'pza', pzas: 'pza', pz: 'pza', pieza: 'pza', piezas: 'pza',
  paq: 'paq', paquete: 'paq', paquetes: 'paq',
  sobre: 'sobre', sobres: 'sobre',
  lata: 'lata', latas: 'lata',
  botella: 'botella', botellas: 'botella',
  rollo: 'rollo', rollos: 'rollo',
};

export function unidadCanonica(texto: string): UnidadPresentacion | null {
  return SINONIMOS[texto.trim().toLowerCase()] ?? null;
}

/** Cantidad con a lo mas 3 decimales; 0 o invalida -> null. */
export function redondearCantidadPresentacion(n: number): number | null {
  if (!Number.isFinite(n)) return null;
  const r = Math.round(n * 1000) / 1000;
  return r > 0 && r <= MAX_CANTIDAD_PRESENTACION ? r : null;
}

/** 600 -> "600", 1.5 -> "1.5" */
export function textoCantidadPresentacion(cantidad: number): string {
  return String(cantidad);
}

/** (600, 'ml') -> "600 ml". Devuelve null si la cantidad o la unidad no son validas. */
export function construirPresentacion(cantidad: number, unidad: string): string | null {
  const c = redondearCantidadPresentacion(cantidad);
  const u = unidadCanonica(unidad);
  return c === null || u === null ? null : `${textoCantidadPresentacion(c)} ${u}`;
}

/** "600ml", "1,5 LT", "60 GR" -> { cantidad, unidad }; cualquier otro texto -> null. */
export function parsearPresentacion(texto: string): { cantidad: number; unidad: UnidadPresentacion } | null {
  const m = /^\s*(\d+(?:[.,]\d+)?)\s*([A-Za-z]+)\s*$/.exec(texto);
  if (!m) return null;
  const unidad = unidadCanonica(m[2]);
  const cantidad = redondearCantidadPresentacion(Number(m[1].replace(',', '.')));
  return unidad && cantidad !== null ? { cantidad, unidad } : null;
}
