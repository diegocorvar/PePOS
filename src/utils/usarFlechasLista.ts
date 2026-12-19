// ↑/↓ en una lista de productos (F3 y F4): desde el buscador o desde una fila, en el orden en que se ven. La fila a la
// que se llega se enfoca y se abre; con cambios sin guardar pregunta antes. La decision esta en navegacionLista.ts.
import { useRef, type RefObject } from 'react';
import type { OpcionesConfirmacion } from '../components/ConfirmModal';
import { PREGUNTA_DESCARTAR } from './edicionProducto';
import { accionFlecha, claveFila, type FilaNav, type OrigenFlecha } from './navegacionLista';

interface Opciones {
  filas: readonly FilaNav[];
  /** Selector de la tabla; sus filas navegables llevan data-nav y tabIndex={-1} */
  tabla: string;
  buscador: RefObject<HTMLInputElement | null>;
  panelFiltros: boolean;
  abiertoId: number | null;
  sucio: boolean;
  confirmar: (opciones: OpcionesConfirmacion) => Promise<boolean>;
  abrir: (id: number) => void;
}

/** Devuelve el manejador de cada flecha para usarAtajos. */
export function usarFlechasLista(o: Opciones) {
  const preguntando = useRef(false);
  const filaDom = (f: FilaNav) => document.querySelector<HTMLElement>(`${o.tabla} tr[data-nav="${claveFila(f)}"]`);

  const irAFila = async (fila: FilaNav, abrir: boolean, preguntar: boolean) => {
    if (preguntar) {
      // Al cancelar, el foco vuelve a donde estaba (la fila o el buscador); al descartar, a la fila nueva
      preguntando.current = true;
      const ok = await o
        .confirmar({ ...PREGUNTA_DESCARTAR, foco: (si) => (si ? filaDom(fila) : null) })
        .finally(() => {
          preguntando.current = false;
        });
      if (!ok) return;
    }
    if (abrir) o.abrir(fila.id);
    const el = filaDom(fila);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: 'nearest' });
  };

  return (delta: 1 | -1) =>
    (evento: KeyboardEvent | null): false | void => {
      if (!evento) return false;
      const foco = evento.target instanceof HTMLElement ? evento.target : null;
      const fila = foco?.closest<HTMLElement>(`${o.tabla} tr[data-nav]`) ?? null;
      const origen: OrigenFlecha =
        foco !== null && foco === o.buscador.current
          ? { tipo: 'buscador' }
          : fila
            ? { tipo: 'fila', clave: fila.dataset.nav ?? '' }
            : null;
      const a = accionFlecha({
        filas: o.filas,
        delta,
        origen,
        panelFiltros: o.panelFiltros,
        preguntando: preguntando.current,
        abiertoId: o.abiertoId,
        sucio: o.sucio,
      });
      if (a.tipo === 'libre') return false;
      if (a.tipo === 'buscador') o.buscador.current?.focus();
      else if (a.tipo === 'fila') void irAFila(a.fila, a.abrir, a.preguntar);
    };
}
