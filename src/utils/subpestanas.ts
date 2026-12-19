// Sub-pestanas de Productos (F3) y Corte, en su orden de izquierda a derecha, y su atajo Ctrl+1..N (sin React).

export type SubPestanaProductos = 'catalogo' | 'promociones' | 'catalogos' | 'graficas';
export type PestanaCorte = 'turno' | 'historial' | 'proveedores' | 'graficas';

const PRODUCTOS: { id: SubPestanaProductos; etiqueta: string }[] = [
  { id: 'catalogo', etiqueta: 'Catálogo' },
  { id: 'promociones', etiqueta: 'Promociones' },
  { id: 'catalogos', etiqueta: 'Marcas, Deptos. y Proveedores' },
  { id: 'graficas', etiqueta: 'Gráficas y análisis' },
];

const CORTE: { id: PestanaCorte; etiqueta: string }[] = [
  { id: 'turno', etiqueta: 'Turno actual' },
  { id: 'historial', etiqueta: 'Historial de cortes' },
  { id: 'proveedores', etiqueta: 'Proveedores y pagos' },
  { id: 'graficas', etiqueta: 'Gráficas' },
];

/** Las graficas de Productos incluyen costos y ganancia: piden `caja.corte` o `reportes.ver` */
export function pestanasProductos(verAnalitica: boolean) {
  return PRODUCTOS.filter((p) => p.id !== 'graficas' || verAnalitica);
}

/** Sin `caja.corte` solo queda el turno actual */
export function pestanasCorte(verCorte: boolean) {
  return CORTE.filter((p) => p.id === 'turno' || verCorte);
}

export const tituloPestana = (etiqueta: string, indice: number): string => `${etiqueta} (Ctrl+${indice + 1})`;

/** Mapa para usarAtajos: un Ctrl+N por pestana visible; un numero de mas no esta en el mapa y no hace nada. */
export function mapaPestanas<T>(pestanas: readonly { id: T }[], ir: (id: T) => void): Record<string, () => void> {
  return Object.fromEntries(pestanas.map((p, i) => [`Ctrl+${i + 1}`, () => ir(p.id)]));
}

/** `sePierde`: al salir de la pestana actual se desmonta algo capturado sin guardar */
export function accionCambioPestana<T>(actual: T, destino: T, sePierde: boolean): 'nada' | 'preguntar' | 'cambiar' {
  if (actual === destino) return 'nada';
  return sePierde ? 'preguntar' : 'cambiar';
}
