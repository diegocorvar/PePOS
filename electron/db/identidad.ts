// =====================================================================
// Identidad de la terminal para la capa de datos y generador de ids globales.
//
// La identidad (terminal_id, caja_id, serie) vive en userData/terminal.json, FUERA
// de pos.db, para que restaurar un respaldo de otra caja nunca cambie quien es esta
// PC (ver main/terminal.ts). El proceso main la fija al arrancar; aqui solo se usa.
// =====================================================================
import { sql } from './connection';
import { ErrorNegocio } from './repositories/comun';
import { construirId, contadorDeId, rangoDeTerminal } from '../../src/utils/idsGlobales';

export interface IdentidadTerminal {
  terminalId: number;
  cajaId: number;
  serie: string;
}

let identidad: IdentidadTerminal | null = null;

export function fijarIdentidad(nueva: IdentidadTerminal | null): void {
  identidad = nueva ? { ...nueva } : null;
}

export function identidadActual(): IdentidadTerminal | null {
  return identidad ? { ...identidad } : null;
}

export function requiereIdentidad(): IdentidadTerminal {
  if (!identidad) {
    throw new ErrorNegocio('Esta PC no tiene identidad de terminal (terminal.json). Pide al administrador que la configure.');
  }
  return identidad;
}

/** Serie de folios de esta terminal ('A', 'B', ...). */
export function serieActual(): string {
  return requiereIdentidad().serie;
}

/** Tablas cuyo id lo asigna la terminal (lista blanca: el nombre se interpola en SQL). */
export const TABLAS_CON_ID_GLOBAL = [
  'departamentos',
  'marcas',
  'proveedores',
  'productos_familia',
  'productos',
  'producto_codigos',
  'promociones_cantidad',
  'clientes',
  'turnos_caja',
  'movimientos_caja',
  'abonos_clientes',
  'tickets',
  'ticket_detalles',
  'ticket_pagos',
  'devoluciones',
  'devolucion_detalles',
  'historial_inventario',
] as const;

export type TablaConIdGlobal = (typeof TABLAS_CON_ID_GLOBAL)[number];

/** Mayor contador local ya usado en la tabla dentro del rango de la terminal (0 si no hay filas). */
function maximoLocal(tabla: TablaConIdGlobal, terminalId: number): number {
  const { desde, hasta } = rangoDeTerminal(terminalId);
  const max = sql(`SELECT MAX(id) FROM ${tabla} WHERE id >= ? AND id < ?`).pluck().get(desde, hasta) as number | null;
  return max === null ? 0 : contadorDeId(max);
}

/**
 * Siguiente id de la terminal para `tabla`. Usa sync_contadores y, si el contador es de otra terminal
 * (p. ej. una copia de la base de la caja principal) o no existe, parte del mayor id ya usado en su rango.
 * Se llama dentro de la transaccion que hace el INSERT: si esta se revierte, el contador tambien.
 */
export function nuevoId(tabla: TablaConIdGlobal): number {
  if (!(TABLAS_CON_ID_GLOBAL as readonly string[]).includes(tabla)) throw new Error(`Tabla sin ids globales: ${tabla}`);
  const { terminalId } = requiereIdentidad();
  const fila = sql('SELECT terminal_id, ultimo FROM sync_contadores WHERE tabla = ?').get(tabla) as
    | { terminal_id: number; ultimo: number }
    | undefined;
  // Con el contador vigente se verifica contra la tabla: un respaldo restaurado o filas bajadas nunca lo dejan atras
  const base = fila && fila.terminal_id === terminalId ? Math.max(fila.ultimo, maximoLocal(tabla, terminalId)) : maximoLocal(tabla, terminalId);
  const n = base + 1;
  sql(
    `INSERT INTO sync_contadores (tabla, terminal_id, ultimo) VALUES (?, ?, ?)
     ON CONFLICT(tabla) DO UPDATE SET terminal_id = excluded.terminal_id, ultimo = excluded.ultimo`,
  ).run(tabla, terminalId, n);
  return construirId(terminalId, n);
}
