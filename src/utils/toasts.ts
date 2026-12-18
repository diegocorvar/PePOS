// Avisos no bloqueantes (esquina superior derecha). El almacen vive fuera de React para que cualquier pantalla avise;
// los dibuja <Toasts /> una sola vez en App. Los errores de un formulario NO van aqui: se quedan junto a Guardar.

export type TipoToast = 'exito' | 'info' | 'aviso' | 'error';

export interface Toast {
  id: number;
  tipo: TipoToast;
  texto: string;
  /** Avisos con la misma clave se reemplazan (varios escaneos fallidos seguidos no se apilan) */
  clave?: string;
  duracionMs: number;
}

export const MAX_TOASTS = 3;
export const DURACION_TOAST: Record<TipoToast, number> = { exito: 3500, info: 3500, aviso: 4000, error: 10000 };

/** Agrega al final; con tope, sale primero el mas viejo que no sea un error. */
export function conToast(lista: readonly Toast[], nuevo: Toast): Toast[] {
  const resto = lista.filter((t) => nuevo.clave === undefined || t.clave !== nuevo.clave);
  const salida = [...resto, nuevo];
  while (salida.length > MAX_TOASTS) {
    const i = salida.findIndex((t) => t.tipo !== 'error');
    salida.splice(i >= 0 && i < salida.length - 1 ? i : 0, 1);
  }
  return salida;
}

let actuales: Toast[] = [];
let contador = 0;
const observadores = new Set<() => void>();

function publicar(lista: Toast[]): void {
  actuales = lista;
  observadores.forEach((avisar) => avisar());
}

export function avisar(tipo: TipoToast, texto: string, clave?: string): void {
  publicar(conToast(actuales, { id: ++contador, tipo, texto, clave, duracionMs: DURACION_TOAST[tipo] }));
}

export function quitarToast(id: number): void {
  if (actuales.some((t) => t.id === id)) publicar(actuales.filter((t) => t.id !== id));
}

/** Sin clave quita todos */
export function limpiarToasts(clave?: string): void {
  const quedan = clave === undefined ? [] : actuales.filter((t) => t.clave !== clave);
  if (quedan.length !== actuales.length) publicar(quedan);
}

export function suscribirToasts(observador: () => void): () => void {
  observadores.add(observador);
  return () => observadores.delete(observador);
}

export const toastsActuales = (): readonly Toast[] => actuales;

/** Error que no pertenece a un campo (base de datos, proceso principal): dice que fallo y que intentar. */
export function avisarFalla(accion: string, error: unknown): void {
  const detalle = (error instanceof Error ? error.message : String(error)).replace(/[.\s]+$/, '');
  avisar('error', `No se pudo ${accion}: ${detalle}. Vuelve a intentarlo; si continúa, cierra y abre PePOS.`);
}
