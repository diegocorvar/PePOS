// =====================================================================
// Bus de atajos de teclado del renderer.
//
// Un unico listener global (fase de captura) traduce cada tecla a un nombre
// de atajo ("F12", "Ctrl+P", "Delete"...) y lo entrega a la pila de
// manejadores registrados con usarAtajos():
//   nivel 0 = aplicacion (F1-F4), nivel 1 = pantalla (caja), nivel 2 = modal.
// Se atiende de mayor a menor nivel. Un manejador "bloqueante" (modal) corta
// la cadena aunque no tenga la tecla: las pantallas de abajo quedan inertes
// mientras haya un modal abierto.
//
// F5, F11, F12 y Ctrl+P las intercepta el proceso main (before-input-event)
// y llegan por IPC con el mismo nombre; el resto llega por el DOM.
// =====================================================================
import { useEffect, useRef } from 'react';

/** Devolver false = "no lo atiendo": no se cancela el comportamiento normal de la tecla. */
export type Manejador = (evento: KeyboardEvent | null) => void | false;
export type MapaAtajos = Record<string, Manejador | undefined>;

interface Entrada {
  nivel: number;
  bloquea: boolean;
  mapa: { current: MapaAtajos };
  orden: number;
}

const pila: Entrada[] = [];
let contador = 0;

const RE_FUNCION = /^F(?:[1-9]|1[0-2])$/;

/** Nombre normalizado del atajo, o null si la tecla no es un atajo del sistema. */
export function nombreAtajo(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>): string | null {
  if (e.altKey || e.metaKey) return null;
  if (e.ctrlKey) return !e.shiftKey && e.key.toLowerCase() === 'p' ? 'Ctrl+P' : null;
  if (RE_FUNCION.test(e.key)) return e.shiftKey ? null : e.key;
  switch (e.key) {
    case 'Insert':
    case 'Delete':
    case 'Escape':
    case 'ArrowUp':
    case 'ArrowDown':
    case 'Enter':
    case '+':
    case '-':
      return e.key;
    default:
      return null;
  }
}

export type ResultadoDespacho = 'manejado' | 'ignorado' | 'bloqueado' | 'libre';

export function despachar(nombre: string, evento: KeyboardEvent | null): ResultadoDespacho {
  const ordenadas = [...pila].sort((a, b) => b.nivel - a.nivel || b.orden - a.orden);
  for (const entrada of ordenadas) {
    const fn = entrada.mapa.current[nombre];
    if (fn) return fn(evento) === false ? 'ignorado' : 'manejado';
    if (entrada.bloquea) return 'bloqueado';
  }
  return 'libre';
}

/** Hay algun modal (manejador bloqueante) abierto. */
export function hayModalAbierto(): boolean {
  return pila.some((e) => e.bloquea);
}

/**
 * Instala el listener global del DOM y la suscripcion a los atajos que
 * reenvia el proceso main. Devuelve la funcion de limpieza.
 */
export function instalarAtajos(): () => void {
  const alTeclear = (e: KeyboardEvent) => {
    const nombre = nombreAtajo(e);
    if (!nombre) return;
    const esFuncion = RE_FUNCION.test(nombre) || nombre === 'Ctrl+P';
    if (e.repeat && esFuncion) {
      e.preventDefault(); // un dedo pesado no debe cobrar dos veces
      return;
    }
    const r = despachar(nombre, e);
    if (r === 'manejado') {
      e.preventDefault();
      e.stopPropagation();
    } else if (esFuncion) {
      e.preventDefault(); // F-teclas sin funcion: que Chromium no haga nada
    }
  };
  window.addEventListener('keydown', alTeclear, true);
  const desuscribir = window.posAPI?.atajos.suscribir((nombre) => {
    despachar(nombre, null);
  });
  return () => {
    window.removeEventListener('keydown', alTeclear, true);
    desuscribir?.();
  };
}

interface Opciones {
  nivel?: number;
  bloquea?: boolean;
  activo?: boolean;
}

/** Registra un mapa de atajos mientras el componente esta montado (y `activo`). */
export function usarAtajos(mapa: MapaAtajos, { nivel = 1, bloquea = false, activo = true }: Opciones = {}): void {
  const ref = useRef(mapa);
  ref.current = mapa; // siempre la version mas reciente: sin re-suscribirse por render
  useEffect(() => {
    if (!activo) return;
    const entrada: Entrada = { nivel, bloquea, mapa: ref, orden: ++contador };
    pila.push(entrada);
    return () => {
      pila.splice(pila.indexOf(entrada), 1);
    };
  }, [nivel, bloquea, activo]);
}
