// =====================================================================
// Eventos de sincronizacion: lee de SQLite una fila raiz con su agregado y la deja como la espera `sync_push`
// (`datos` = columnas como SELECT *, `hijos` = agregado). Lo usan el worker de subida y el script de carga
// inicial, asi el `payload_hash` de lo que se siembra es el mismo que calcularia el servidor al recibirlo.
// Recibe la conexion como parametro (el seed abre su propia copia en solo lectura).
// =====================================================================
import type Database from 'better-sqlite3';

type DB = Database.Database;
type Fila = Record<string, unknown>;

export interface EventoSync {
  tabla: string;
  /** Id de la fila raiz; `ajustes` usa `clave` */
  id?: number;
  clave?: string;
  /** Solo `productos`: 'precios' | 'ficha' */
  alcance?: 'ficha' | 'precios';
  datos: Fila;
  hijos?: Record<string, unknown>;
}

/** Orden de subida por dependencias (el servidor no tiene FK entre agregados, pero asi llega primero el catalogo). */
export const ORDEN_SUBIDA = [
  'ajustes',
  'usuarios',
  'marcas',
  'departamentos',
  'proveedores',
  'productos_familia',
  'productos',
  'clientes',
  'turnos_caja',
  'movimientos_caja',
  'abonos_clientes',
  'tickets',
  'devoluciones',
  'historial_inventario',
] as const;

export type ResultadoLectura =
  | { tipo: 'eventos'; eventos: EventoSync[] }
  /** Nada que subir (la fila ya no existe, es un borrador o una clave local): la entrada de la cola sobra */
  | { tipo: 'omitir'; motivo: string };

// Sentencias preparadas por conexion
const cache = new WeakMap<DB, Map<string, Database.Statement>>();
function sentencia(db: DB, texto: string): Database.Statement {
  let m = cache.get(db);
  if (!m) cache.set(db, (m = new Map()));
  let s = m.get(texto);
  if (!s) m.set(texto, (s = db.prepare(texto)));
  return s;
}
const todas = (db: DB, texto: string, ...args: unknown[]) => sentencia(db, texto).all(...args) as Fila[];
const una = (db: DB, texto: string, ...args: unknown[]) => sentencia(db, texto).get(...args) as Fila | undefined;

function agruparPor(filas: Fila[], clave: string): Map<number, Fila[]> {
  const m = new Map<number, Fila[]>();
  for (const f of filas) {
    const k = f[clave] as number;
    const l = m.get(k);
    if (l) l.push(f);
    else m.set(k, [f]);
  }
  return m;
}

/** Ticket cerrado/cancelado con lineas (impuestos, componentes) y pagos. Un borrador abierto no se sube nunca. */
export function eventoTicket(db: DB, id: number): ResultadoLectura {
  const datos = una(db, 'SELECT * FROM tickets WHERE id = ?', id);
  if (!datos) return { tipo: 'omitir', motivo: 'el ticket ya no existe' };
  if (datos.estado !== 'cerrado' && datos.estado !== 'cancelado') return { tipo: 'omitir', motivo: 'ticket abierto (borrador local)' };
  const detalles = todas(db, 'SELECT * FROM ticket_detalles WHERE ticket_id = ? ORDER BY id', id);
  const impuestos = agruparPor(
    todas(db, 'SELECT i.* FROM ticket_detalle_impuestos i JOIN ticket_detalles d ON d.id = i.ticket_detalle_id WHERE d.ticket_id = ? ORDER BY i.ticket_detalle_id, i.impuesto_id', id),
    'ticket_detalle_id',
  );
  const componentes = agruparPor(
    todas(db, 'SELECT c.* FROM ticket_detalle_componentes c JOIN ticket_detalles d ON d.id = c.ticket_detalle_id WHERE d.ticket_id = ? ORDER BY c.ticket_detalle_id, c.producto_id', id),
    'ticket_detalle_id',
  );
  const pagos = todas(db, 'SELECT * FROM ticket_pagos WHERE ticket_id = ? ORDER BY id', id);
  return {
    tipo: 'eventos',
    eventos: [
      {
        tabla: 'tickets',
        id,
        datos,
        hijos: {
          detalles: detalles.map((d) => ({
            ...d,
            impuestos: impuestos.get(d.id as number) ?? [],
            componentes: componentes.get(d.id as number) ?? [],
          })),
          pagos,
        },
      },
    ],
  };
}

export function eventoDevolucion(db: DB, id: number): ResultadoLectura {
  const datos = una(db, 'SELECT * FROM devoluciones WHERE id = ?', id);
  if (!datos) return { tipo: 'omitir', motivo: 'la devolucion ya no existe' };
  return {
    tipo: 'eventos',
    eventos: [{ tabla: 'devoluciones', id, datos, hijos: { detalles: todas(db, 'SELECT * FROM devolucion_detalles WHERE devolucion_id = ? ORDER BY id', id) } }],
  };
}

/**
 * Producto: la ficha va con sus hijos y los precios aparte. Con alcance 'ficha' se mandan AMBOS eventos (la
 * cola solo recuerda 'ficha' cuando se tocaron ficha y precios a la vez, o solo la ficha: sin esto el precio
 * editado junto al nombre se quedaria atras). `inventario_actual` nunca sube: la existencia viaja como kardex.
 */
export function eventoProducto(db: DB, id: number, alcance: 'ficha' | 'precios'): ResultadoLectura {
  const fila = una(db, 'SELECT * FROM productos WHERE id = ?', id);
  if (!fila) return { tipo: 'omitir', motivo: 'el producto ya no existe' };
  const { inventario_actual: _existencia, ...datos } = fila;
  void _existencia;
  const precios: EventoSync = { tabla: 'productos', id, alcance: 'precios', datos };
  if (alcance === 'precios') return { tipo: 'eventos', eventos: [precios] };
  const ficha: EventoSync = {
    tabla: 'productos',
    id,
    alcance: 'ficha',
    datos,
    hijos: {
      // Primero las lapidas: el servidor los aplica en este orden y un codigo vigente exige que el retirado ya no lo este
      codigos: todas(db, 'SELECT * FROM producto_codigos WHERE producto_id = ? ORDER BY eliminado DESC, id', id),
      impuestos: todas(db, 'SELECT * FROM producto_impuestos WHERE producto_id = ? ORDER BY impuesto_id', id),
      proveedores: todas(db, 'SELECT * FROM producto_proveedores WHERE producto_id = ? ORDER BY proveedor_id', id),
      componentes: todas(db, 'SELECT * FROM producto_componentes WHERE paquete_id = ? ORDER BY componente_id', id),
      promociones: todas(db, 'SELECT * FROM promociones_cantidad WHERE producto_id = ? ORDER BY id', id),
    },
  };
  return { tipo: 'eventos', eventos: [ficha, precios] };
}

export function eventoUsuario(db: DB, id: number): ResultadoLectura {
  const datos = una(db, 'SELECT * FROM usuarios WHERE id = ?', id);
  if (!datos) return { tipo: 'omitir', motivo: 'el usuario ya no existe' };
  return {
    tipo: 'eventos',
    eventos: [{ tabla: 'usuarios', id, datos, hijos: { permisos: todas(db, 'SELECT * FROM usuario_permisos WHERE usuario_id = ? ORDER BY permiso_id', id) } }],
  };
}

/** Ajuste global (`negocio_*`). `impresora_*` y `cajon_*` son locales de cada PC y jamas suben. */
export function eventoAjuste(db: DB, rowid: number): ResultadoLectura {
  const fila = una(db, 'SELECT clave, valor FROM ajustes WHERE rowid = ?', rowid);
  if (!fila) return { tipo: 'omitir', motivo: 'el ajuste ya no existe' };
  const clave = String(fila.clave);
  if (!/^negocio[_.][A-Za-z0-9_.]+$/.test(clave)) return { tipo: 'omitir', motivo: `el ajuste «${clave}» es local de esta PC` };
  return { tipo: 'eventos', eventos: [{ tabla: 'ajustes', clave, datos: { clave, valor: fila.valor } }] };
}

const SIMPLES = new Set(['turnos_caja', 'movimientos_caja', 'abonos_clientes', 'historial_inventario', 'marcas', 'departamentos', 'proveedores', 'productos_familia', 'clientes']);

/** Lee el evento (o eventos) de una entrada de la cola. */
export function leerEventos(db: DB, tabla: string, filaId: number, alcance: 'ficha' | 'precios' = 'ficha'): ResultadoLectura {
  switch (tabla) {
    case 'tickets':
      return eventoTicket(db, filaId);
    case 'devoluciones':
      return eventoDevolucion(db, filaId);
    case 'productos':
      return eventoProducto(db, filaId, alcance);
    case 'usuarios':
      return eventoUsuario(db, filaId);
    case 'ajustes':
      return eventoAjuste(db, filaId);
    default: {
      if (!SIMPLES.has(tabla)) return { tipo: 'omitir', motivo: `la tabla «${tabla}» no se sincroniza` };
      // `tabla` sale de la lista blanca SIMPLES: es seguro interpolarla
      const datos = una(db, `SELECT * FROM ${tabla} WHERE id = ?`, filaId);
      if (!datos) return { tipo: 'omitir', motivo: 'la fila ya no existe' };
      return { tipo: 'eventos', eventos: [{ tabla, id: filaId, datos }] };
    }
  }
}
