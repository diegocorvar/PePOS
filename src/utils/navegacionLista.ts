// Navegacion con ↑/↓ en las listas de F3 y F4 (sin DOM, para poder probarla).
// Las filas se recorren en el orden en que se ven: un producto de una sola variante es una fila; un producto base con
// varias es su fila de familia y, solo si esta desplegado, sus variantes debajo. Las variantes ocultas se saltan.

export type FilaNav = { tipo: 'familia' | 'variante'; id: number };

export interface FamiliaNav {
  familiaId: number;
  variantes: readonly { id: number }[];
}

export function filasVisibles(familias: readonly FamiliaNav[], expandidas: ReadonlySet<number>): FilaNav[] {
  const filas: FilaNav[] = [];
  for (const f of familias) {
    if (f.variantes.length === 1) {
      filas.push({ tipo: 'variante', id: f.variantes[0].id });
      continue;
    }
    filas.push({ tipo: 'familia', id: f.familiaId });
    if (expandidas.has(f.familiaId)) for (const v of f.variantes) filas.push({ tipo: 'variante', id: v.id });
  }
  return filas;
}

/** Valor de `data-nav` de la fila: «f:12» (familia) o «v:34» (variante) */
export function claveFila(f: FilaNav): string {
  return `${f.tipo === 'familia' ? 'f' : 'v'}:${f.id}`;
}

export type DestinoNav = { tipo: 'fila'; indice: number } | { tipo: 'buscador' } | { tipo: 'ninguno' };

/**
 * A donde lleva una flecha. `actual` es el indice de la fila con el foco, o null si el foco esta en el buscador.
 * ↓ desde el buscador va a la primera fila; ↑ en la primera fila regresa al buscador; en los extremos no se mueve.
 */
export function destinoFlecha(total: number, actual: number | null, delta: 1 | -1): DestinoNav {
  if (actual === null) return delta === 1 && total > 0 ? { tipo: 'fila', indice: 0 } : { tipo: 'ninguno' };
  if (actual < 0 || actual >= total) return { tipo: 'ninguno' };
  const siguiente = actual + delta;
  if (siguiente < 0) return { tipo: 'buscador' };
  if (siguiente >= total) return { tipo: 'ninguno' };
  return { tipo: 'fila', indice: siguiente };
}

/** Donde esta el foco al pulsar la flecha; null = en otra parte (ficha, filtros, un boton...) */
export type OrigenFlecha = { tipo: 'buscador' } | { tipo: 'fila'; clave: string } | null;

export type AccionFlecha =
  /** No es para la lista: la tecla hace lo suyo (mover el cursor, desplazar) */
  | { tipo: 'libre' }
  /** Es de la lista pero no hay a donde ir */
  | { tipo: 'consumir' }
  | { tipo: 'buscador' }
  /** `abrir`: la fila es un producto distinto del abierto; `preguntar`: antes hay que confirmar el descarte */
  | { tipo: 'fila'; fila: FilaNav; abrir: boolean; preguntar: boolean };

/** Que hace una flecha en las listas de F3 y F4. Los modales y dialogos las cortan antes, en el bus de atajos. */
export function accionFlecha(e: {
  filas: readonly FilaNav[];
  delta: 1 | -1;
  origen: OrigenFlecha;
  panelFiltros: boolean;
  /** Ya hay una pregunta de descarte en curso */
  preguntando: boolean;
  abiertoId: number | null;
  sucio: boolean;
}): AccionFlecha {
  if (e.panelFiltros || e.origen === null) return { tipo: 'libre' };
  if (e.preguntando) return { tipo: 'consumir' };
  const origen = e.origen;
  const actual = origen.tipo === 'buscador' ? null : e.filas.findIndex((f) => claveFila(f) === origen.clave);
  const destino = destinoFlecha(e.filas.length, actual, e.delta);
  if (destino.tipo === 'ninguno') return { tipo: actual === null ? 'libre' : 'consumir' };
  if (destino.tipo === 'buscador') return { tipo: 'buscador' };
  const fila = e.filas[destino.indice];
  const abrir = fila.tipo === 'variante' && fila.id !== e.abiertoId;
  return { tipo: 'fila', fila, abrir, preguntar: abrir && e.sucio };
}
