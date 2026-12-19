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
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { comboDeEvento } from './atajoCajon';
import { crearPila, esTeclaDeFuncion, nombreAtajo, type ManejadorDe, type MapaDe, type ResultadoDespacho } from './pilaAtajos';

export type Manejador = ManejadorDe<KeyboardEvent>;
export type MapaAtajos = MapaDe<KeyboardEvent>;
export { nombreAtajo, type ResultadoDespacho };

const pila = crearPila<KeyboardEvent>();

export function despachar(nombre: string, evento: KeyboardEvent | null): ResultadoDespacho {
  return pila.despachar(nombre, evento);
}

/** Hay algun modal (manejador bloqueante) abierto. */
export function hayModalAbierto(): boolean {
  return pila.hayModal();
}

// Atajo configurable del cajon: llega a los mapas como 'Cajon', sin importar la tecla elegida
let atajoCajon: string | null = null;
const observadores = new Set<() => void>();

export function fijarAtajoCajon(combo: string | null): void {
  atajoCajon = combo;
  observadores.forEach((avisar) => avisar());
}

/** El atajo vigente; re-renderiza cuando cambia en Configuracion. */
export function usarAtajoCajon(): string | null {
  return useSyncExternalStore(
    (avisar) => {
      observadores.add(avisar);
      return () => observadores.delete(avisar);
    },
    () => atajoCajon,
  );
}

// Grabador de atajos: mientras escucha, el bus queda en pausa y recibe todas las teclas
let captura: ((e: KeyboardEvent) => void) | null = null;

export function capturarTeclado(fn: (e: KeyboardEvent) => void): () => void {
  captura = fn;
  return () => {
    if (captura === fn) captura = null;
  };
}

// Cierre en curso: sin vuelta atras, ninguna tecla vuelve a llegar a la interfaz
let bloqueado = false;

export function bloquearEntrada(): void {
  bloqueado = true;
}

/**
 * Instala el listener global del DOM y la suscripcion a los atajos que
 * reenvia el proceso main. Devuelve la funcion de limpieza.
 */
export function instalarAtajos(): () => void {
  const alTeclear = (e: KeyboardEvent) => {
    if (bloqueado) {
      // Este listener es el primero: corta tambien los de dialogos y pantallas
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (captura) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) captura(e);
      return;
    }
    const nombre = atajoCajon !== null && comboDeEvento(e) === atajoCajon ? 'Cajon' : nombreAtajo(e);
    if (!nombre) return;
    const esFuncion = esTeclaDeFuncion(nombre) || nombre === 'Ctrl+P' || nombre === 'Cajon';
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
  // Espacio activa un boton al soltarlo: tambien se frena mientras se graba
  const alSoltar = (e: KeyboardEvent) => {
    if (captura || bloqueado) e.preventDefault();
  };
  window.addEventListener('keydown', alTeclear, true);
  window.addEventListener('keyup', alSoltar, true);
  const desuscribir = window.posAPI?.atajos.suscribir((nombre) => {
    if (!captura && !bloqueado) despachar(nombre, null);
  });
  return () => {
    window.removeEventListener('keydown', alTeclear, true);
    window.removeEventListener('keyup', alSoltar, true);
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
    return pila.registrar(ref, nivel, bloquea);
  }, [nivel, bloquea, activo]);
}
