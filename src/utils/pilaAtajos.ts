// Nucleo del bus de atajos, sin DOM ni React (lo usa atajos.ts; aparte para poder probarlo en Node).
// Se atiende de mayor a menor nivel; un manejador "bloqueante" (modal) corta la cadena aunque no tenga la tecla.

/** Devolver false = "no lo atiendo": no se cancela el comportamiento normal de la tecla. */
export type ManejadorDe<E> = (evento: E | null) => void | false;
export type MapaDe<E> = Record<string, ManejadorDe<E> | undefined>;

export type ResultadoDespacho = 'manejado' | 'ignorado' | 'bloqueado' | 'libre';

export interface TeclaBasica {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

const RE_FUNCION = /^F(?:[1-9]|1[0-2])$/;

/** Nombre normalizado del atajo, o null si la tecla no es un atajo del sistema. */
export function nombreAtajo(e: TeclaBasica): string | null {
  if (e.altKey || e.metaKey) return null;
  if (e.ctrlKey) {
    if (e.shiftKey) return null;
    if (e.key === 'Enter') return 'Ctrl+Enter';
    // AltGr llega como Ctrl+Alt y ya quedo fuera arriba
    const tecla = e.key.toLowerCase();
    if (tecla === 'p') return 'Ctrl+P';
    if (tecla === 'e') return 'Ctrl+E';
    return /^[1-9]$/.test(tecla) ? `Ctrl+${tecla}` : null;
  }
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

export function esTeclaDeFuncion(nombre: string): boolean {
  return RE_FUNCION.test(nombre);
}

interface Entrada<E> {
  nivel: number;
  bloquea: boolean;
  mapa: { current: MapaDe<E> };
  orden: number;
}

export function crearPila<E>() {
  const pila: Entrada<E>[] = [];
  let contador = 0;
  return {
    /** `mapa` es una referencia: siempre se usa su version mas reciente. Devuelve como quitarlo. */
    registrar(mapa: { current: MapaDe<E> }, nivel: number, bloquea: boolean): () => void {
      const entrada: Entrada<E> = { nivel, bloquea, mapa, orden: ++contador };
      pila.push(entrada);
      return () => {
        const i = pila.indexOf(entrada);
        if (i >= 0) pila.splice(i, 1);
      };
    },
    despachar(nombre: string, evento: E | null): ResultadoDespacho {
      const ordenadas = [...pila].sort((a, b) => b.nivel - a.nivel || b.orden - a.orden);
      for (const entrada of ordenadas) {
        const fn = entrada.mapa.current[nombre];
        if (fn) return fn(evento) === false ? 'ignorado' : 'manejado';
        if (entrada.bloquea) return 'bloqueado';
      }
      return 'libre';
    },
    /** Hay algun modal (manejador bloqueante) abierto. */
    hayModal(): boolean {
      return pila.some((e) => e.bloquea);
    },
  };
}
