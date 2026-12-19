// Reglas de navegacion del editor de productos (F3) e inventario (F4), sin React para poder probarlas.
import type { FiltrosFamilias } from '../types/pos';
import { sinFiltros } from './filtrosProductos';

export const PREGUNTA_DESCARTAR = {
  titulo: 'Cambios sin guardar',
  mensaje: 'Tienes cambios sin guardar, ¿descartar?',
  confirmar: 'Descartar',
  cancelar: 'Seguir editando',
  peligro: true,
} as const;

export interface EstadoEscape {
  /** El foco esta en un <select> o en un campo con sugerencias: puede haber un desplegable abierto */
  enDesplegable: boolean;
  busqueda: string;
  hayProducto: boolean;
  sucio: boolean;
  /** El panel de filtros esta desplegado */
  panelFiltros?: boolean;
}

export type AccionEscape = 'soltar-foco' | 'cerrar-filtros' | 'limpiar-busqueda' | 'preguntar' | 'cerrar' | 'nada';

/**
 * Jerarquia de Escape en la pantalla (los modales y dialogos lo consumen antes, en su nivel del bus):
 * desplegable → panel de filtros → texto del buscador → producto abierto.
 */
export function accionEscape(e: EstadoEscape): AccionEscape {
  if (e.enDesplegable) return 'soltar-foco';
  if (e.panelFiltros) return 'cerrar-filtros';
  if (e.busqueda !== '') return 'limpiar-busqueda';
  if (!e.hayProducto) return 'nada';
  return e.sucio ? 'preguntar' : 'cerrar';
}

export function enDesplegable(el: { tagName: string; hasAttribute(nombre: string): boolean } | null): boolean {
  return el?.tagName === 'SELECT' || (el?.tagName === 'INPUT' && el.hasAttribute('list'));
}

export type DestinoCancelar = { tipo: 'recargar'; id: number } | { tipo: 'vacio' };

/**
 * «Cancelar cambios»: un producto guardado vuelve a lo ultimo guardado; una variante nueva sin guardar regresa a la
 * variante de la que salio; un producto nuevo deja la pantalla vacia.
 */
export function destinoCancelar(form: { id?: number; familiaId?: number }, origen: { id: number; familiaId: number } | null): DestinoCancelar {
  if (form.id !== undefined) return { tipo: 'recargar', id: form.id };
  if (origen && form.familiaId === origen.familiaId) return { tipo: 'recargar', id: origen.id };
  return { tipo: 'vacio' };
}

/**
 * `Ctrl+Enter` en F3 hace lo mismo que el boton Guardar: hace falta que el boton exista (ficha y permiso) y que no
 * este deshabilitado (guardando). Con un modal o dialogo abierto el bus ya no lo entrega; `repetida` evita dos
 * guardados con la tecla sostenida.
 */
export function puedeGuardarConAtajo(e: { hayFicha: boolean; puedeEditar: boolean; guardando: boolean; repetida: boolean }): boolean {
  return e.hayFicha && e.puedeEditar && !e.guardando && !e.repetida;
}

/** Campos (data-campo) que viven dentro del bloque Identidad */
const CAMPOS_IDENTIDAD: ReadonlySet<string> = new Set(['nombre', 'unidad']);

/** Un error en uno de estos campos obliga a desplegar Identidad antes de enfocarlo */
export const estaEnIdentidad = (campo: string | undefined): boolean => campo !== undefined && CAMPOS_IDENTIDAD.has(campo);

/**
 * Identidad al cargar una ficha: un alta (sin id) la muestra desplegada y un producto existente, plegada. Recargar el
 * mismo producto (guardar, «Cancelar cambios», ajustar existencia) la deja como estaba.
 */
export function identidadAlCargar(id: number | undefined, idPrevio: number | undefined, abierta: boolean): boolean {
  if (id === undefined) return true;
  return id === idPrevio && abierta;
}

/** Linea que resume Identidad plegada: «Abarrotes · Sabritas · PZA · IVA 16%» (el nombre ya va en el encabezado) */
export function resumenIdentidad(d: {
  departamento: string | null;
  marca: string | null;
  tipoVenta: string;
  unidad: string;
  impuestos: { nombre: string; tasaBp: number }[];
}): string {
  const tipo = d.tipoVenta === 'granel' ? 'Granel' : d.tipoVenta === 'paquete' ? 'Paquete' : null;
  return [d.departamento ?? 'Sin depto.', d.marca ?? 'Sin marca', tipo, d.unidad, ...d.impuestos.filter((i) => i.tasaBp > 0).map((i) => i.nombre)]
    .filter(Boolean)
    .join(' · ');
}

/** Filtros para que «Ver producto» lo muestre aunque este deshabilitado o fuera de la busqueda actual. */
export function filtrosParaVer(f: FiltrosFamilias, codigo: string, activo: boolean): FiltrosFamilias {
  return { ...sinFiltros(f), texto: codigo, mostrarInactivos: f.mostrarInactivos || !activo };
}
