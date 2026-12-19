// =====================================================================
// Fase 4 · Aplica una pagina de `sync_pull` sobre pos.db.
//
//  * UNA transaccion por pagina, junto con el avance del cursor (`sync_estado.ultimo_seq`). Si algo falla,
//    se revierte TODO y el cursor no se mueve (el motor avisa y reintenta con espera).
//  * Anti-eco: `sync_estado.aplicando = 1` mientras corre la transaccion; los triggers `trg_sync_*` no encolan lo que
//    se baja y los de integridad v6 se omiten. El flag se escribe DENTRO de la transaccion: un rollback (o un
//    cierre abrupto) lo deja siempre en 0.
//  * Orden por dependencias dentro de la pagina y claves foraneas apagadas mientras se aplica (un padre puede llegar en
//    la pagina siguiente: el catalogo se entrega en su ULTIMO estado, no en el orden en que se creo).
//  * Lo propio (origen = esta terminal) no se vuelve a aplicar, salvo en recuperacion de un respaldo viejo.
//  * Existencias: nunca se suman deltas ajenos. `inventario_actual = existencia de la nube + movimientos propios aun
//    sin subir` (o, si hay un conteo fisico propio sin subir, ese conteo + lo posterior). Asi converge sin duplicar ni
//    perder ventas hechas sin red.
//  * Ediciones locales sin subir (cola `sync_pendiente`) NO se pisan: se anota el choque en `sync_conflictos`.
//  * Codigos de barras: un codigo vigente de la nube manda sobre cualquier otro vigente local con el mismo numero (su
//    baja puede venir despues en esta pagina o en una posterior); sin esto el producto completo chocaria con UNIQUE.
//  * Jamas toca `impresora_*` ni `cajon_*` (solo `negocio_*`), terminal.json, sync.json ni tokens.
// =====================================================================
import type Database from 'better-sqlite3';

type DB = Database.Database;
type Fila = Record<string, unknown>;

export type CategoriaDatos = 'catalogo' | 'existencias' | 'clientes' | 'tickets' | 'caja' | 'ajustes';

export interface CambioPull {
  servidor_seq: number;
  tabla: string;
  id?: number | null;
  clave?: string | null;
  origen_terminal?: number | null;
  modificado_servidor?: boolean;
  fila: Fila;
  hijos?: Record<string, unknown>;
}

export interface PaginaPull {
  ultimo_seq: number;
  hay_mas?: boolean;
  cambios?: CambioPull[];
  referencia?: Record<string, Fila[]>;
  requiere_resincronizacion_catalogo?: boolean;
  conflictos_pendientes?: unknown[];
}

export interface OpcionesAplicar {
  /** terminal_id de esta PC */
  terminalId: number;
  /** Recuperacion de un respaldo viejo: tambien se aplican (si faltan) los eventos propios y se sacan de la cola */
  recuperacion?: boolean;
  /** Marca de tiempo local para `ultimo_pull` (por pruebas); por omision, ahora */
  ahora?: string;
}

export interface ResumenPagina {
  recibidos: number;
  aplicados: number;
  propios: number;
  omitidos: number;
  protegidos: number;
  conflictos: number;
  categorias: CategoriaDatos[];
  /** Productos cuyo precio de venta cambio por la nube (la caja avisa si estan en el carrito) */
  preciosCambiados: number[];
  ultimoSeq: number;
}

/** La pagina no se pudo aplicar: se revirtio completa. */
export class ErrorAplicarPagina extends Error {
  constructor(
    mensaje: string,
    readonly tabla: string,
    readonly filaId: number | string | null,
    readonly servidorSeq: number | null,
  ) {
    super(mensaje);
    this.name = 'ErrorAplicarPagina';
  }
}

// ---------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------
interface InfoTabla {
  columnas: string[];
  pk: string[];
}
const infoCache = new WeakMap<DB, Map<string, InfoTabla>>();
const sentenciasCache = new WeakMap<DB, Map<string, Database.Statement>>();

function infoTabla(db: DB, tabla: string): InfoTabla {
  let m = infoCache.get(db);
  if (!m) infoCache.set(db, (m = new Map()));
  let i = m.get(tabla);
  if (!i) {
    const cols = db.pragma(`table_info(${tabla})`) as { name: string; pk: number }[];
    if (cols.length === 0) throw new Error(`La tabla local «${tabla}» no existe`);
    i = { columnas: cols.map((c) => c.name), pk: cols.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name) };
    m.set(tabla, i);
  }
  return i;
}

function sentencia(db: DB, texto: string): Database.Statement {
  let m = sentenciasCache.get(db);
  if (!m) sentenciasCache.set(db, (m = new Map()));
  let s = m.get(texto);
  if (!s) m.set(texto, (s = db.prepare(texto)));
  return s;
}

const REGEX_FECHA_HORA = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?$/;

/** Valor de Postgres (jsonb) -> valor de SQLite: booleanos a 0/1 y fechas `…T…` a `YYYY-MM-DD HH:MM:SS`. */
export function valorSqlite(v: unknown): unknown {
  if (v === undefined || v === null) return null;
  if (v === true) return 1;
  if (v === false) return 0;
  if (typeof v === 'string' && REGEX_FECHA_HORA.test(v)) return v.replace('T', ' ').replace(/\.\d+$/, '');
  if (typeof v === 'object') return JSON.stringify(v);
  return v;
}

const VACIO: ReadonlySet<string> = new Set();

/**
 * INSERT de las columnas que existen en ambos lados. `upsert` actualiza la fila por clave primaria;
 * `ignorar` la deja como esta si ya existe. Devuelve cuantas filas cambiaron (0 = ya existia).
 */
function escribir(db: DB, tabla: string, fila: Fila, modo: 'upsert' | 'ignorar', excluir: ReadonlySet<string> = VACIO): number {
  const info = infoTabla(db, tabla);
  const cols = info.columnas.filter((c) => c in fila && !excluir.has(c));
  const noPk = cols.filter((c) => !info.pk.includes(c));
  const destino = info.pk.length ? `ON CONFLICT (${info.pk.join(', ')})` : 'ON CONFLICT';
  const clausula =
    modo === 'ignorar' || noPk.length === 0 ? `${destino} DO NOTHING` : `${destino} DO UPDATE SET ${noPk.map((c) => `${c} = excluded.${c}`).join(', ')}`;
  const texto = `INSERT INTO ${tabla} (${cols.join(', ')}) VALUES (${cols.map((c) => `@${c}`).join(', ')}) ${clausula}`;
  const params: Record<string, unknown> = {};
  for (const c of cols) params[c] = valorSqlite(fila[c]);
  return sentencia(db, texto).run(params).changes;
}

const una = (db: DB, texto: string, ...args: unknown[]) => sentencia(db, texto).get(...args) as Fila | undefined;
const existe = (db: DB, tabla: string, columna: string, valor: unknown): boolean =>
  sentencia(db, `SELECT 1 FROM ${tabla} WHERE ${columna} = ?`).pluck().get(valor) !== undefined;

function registrarConflicto(db: DB, tabla: string, filaId: number | null, tipo: string, detalle: string): boolean {
  const ya = sentencia(db, 'SELECT 1 FROM sync_conflictos WHERE tabla = ? AND fila_id IS ? AND tipo = ? AND detalle = ? AND resuelto = 0').pluck().get(tabla, filaId, tipo, detalle);
  if (ya) return false;
  sentencia(db, 'INSERT INTO sync_conflictos (tabla, fila_id, tipo, detalle) VALUES (?, ?, ?, ?)').run(tabla, filaId, tipo, detalle);
  return true;
}

const ETIQUETA_TABLA: Record<string, string> = {
  marcas: 'La marca',
  departamentos: 'El departamento',
  proveedores: 'El proveedor',
  productos_familia: 'El producto base',
  productos: 'El producto',
  clientes: 'El cliente',
  usuarios: 'El usuario',
  ajustes: 'El ajuste',
};

function nombreDe(db: DB, tabla: string, id: number | string | null): string {
  if (id === null) return '';
  try {
    if (tabla === 'productos') {
      const f = una(db, 'SELECT nombre_completo FROM v_productos_busqueda WHERE producto_id = ?', id);
      if (f?.nombre_completo) return ` «${f.nombre_completo}»`;
    } else if (tabla === 'ajustes') {
      return ` «${id}»`;
    } else if (['marcas', 'departamentos', 'proveedores', 'productos_familia', 'clientes'].includes(tabla)) {
      const f = una(db, `SELECT nombre FROM ${tabla} WHERE id = ?`, id);
      if (f?.nombre) return ` «${f.nombre}»`;
    } else if (tabla === 'usuarios') {
      const f = una(db, 'SELECT usuario FROM usuarios WHERE id = ?', id);
      if (f?.usuario) return ` «${f.usuario}»`;
    }
  } catch {
    // el nombre es solo adorno del mensaje
  }
  return ` ${id}`;
}

// ---------------------------------------------------------------------
// Contexto de una pagina
// ---------------------------------------------------------------------
interface Ctx {
  db: DB;
  terminalId: number;
  recuperacion: boolean;
  resumen: ResumenPagina;
  categorias: Set<CategoriaDatos>;
  /** Productos cuya existencia hay que recalcular al final */
  existencias: Map<number, number>;
}

type Veredicto = 'aplicado' | 'propio' | 'omitido' | 'protegido';

const CATEGORIA: Record<string, CategoriaDatos> = {
  productos: 'catalogo',
  marcas: 'catalogo',
  departamentos: 'catalogo',
  proveedores: 'catalogo',
  productos_familia: 'catalogo',
  usuarios: 'catalogo',
  sync_alias: 'catalogo',
  existencias: 'existencias',
  historial_inventario: 'existencias',
  clientes: 'clientes',
  abonos_clientes: 'clientes',
  tickets: 'tickets',
  devoluciones: 'tickets',
  turnos_caja: 'caja',
  movimientos_caja: 'caja',
  ajustes: 'ajustes',
};

/** Padres antes que hijos (la existencia va al final: se calcula con los movimientos ya recibidos). */
const ORDEN_APLICACION = [
  'usuarios',
  'marcas',
  'departamentos',
  'proveedores',
  'sync_alias',
  'productos_familia',
  'productos',
  'clientes',
  'ajustes',
  'turnos_caja',
  'movimientos_caja',
  'abonos_clientes',
  'tickets',
  'devoluciones',
  'historial_inventario',
  'existencias',
] as const;

const COLUMNAS_PRECIO: ReadonlySet<string> = new Set(['precio_costo_centavos', 'precio_venta_centavos', 'precio_mayoreo_centavos', 'cantidad_mayoreo']);
const SOLO_INVENTARIO_LOCAL: ReadonlySet<string> = new Set(['inventario_actual']);

/** Clave de ajuste que si se sincroniza (las demas, como impresora_* y cajon_*, son de cada PC). */
export const esAjusteGlobal = (clave: string): boolean => /^negocio[_.][A-Za-z0-9_.]+$/.test(clave);

function pendienteDe(db: DB, tabla: string, filaId: number): { alcance: string } | undefined {
  return sentencia(db, 'SELECT alcance FROM sync_pendiente WHERE tabla = ? AND fila_id = ?').get(tabla, filaId) as { alcance: string } | undefined;
}

function quitarPendiente(db: DB, tabla: string, filaId: number): void {
  sentencia(db, 'DELETE FROM sync_pendiente WHERE tabla = ? AND fila_id = ?').run(tabla, filaId);
}

/** Ids bajados como numero (los de terminales altas rozan 2^53 pero siguen siendo exactos). */
function idDe(c: CambioPull): number {
  const id = c.id ?? (c.fila.id as number | undefined);
  if (typeof id !== 'number') throw new ErrorAplicarPagina('El cambio no trae id', c.tabla, null, c.servidor_seq);
  return id;
}

const esPropio = (ctx: Ctx, c: CambioPull): boolean => c.origen_terminal === ctx.terminalId;

// ---------------------------------------------------------------------
// Eventos inmutables (tickets, devoluciones, caja, kardex)
// ---------------------------------------------------------------------
/** Politica comun: lo propio solo se aplica en recuperacion y, si ya existe, solo se saca de la cola. */
function aplicarInmutable(ctx: Ctx, c: CambioPull, insertar: (id: number) => void): Veredicto {
  const propio = esPropio(ctx, c);
  if (propio && !ctx.recuperacion && !c.modificado_servidor) return 'propio';
  const id = idDe(c);
  const yaEsta = existe(ctx.db, c.tabla, 'id', id);
  if (!yaEsta) insertar(id);
  // En recuperacion lo propio pendiente se deja en la cola: el servidor decide por hash (duplicado_ok o id reutilizado)
  return yaEsta ? 'omitido' : 'aplicado';
}

function insertarTicket(ctx: Ctx, c: CambioPull, id: number): void {
  const db = ctx.db;
  const estado = c.fila.estado;
  if (estado !== 'cerrado' && estado !== 'cancelado') throw new ErrorAplicarPagina(`El ticket ${id} llego en estado «${String(estado)}»`, 'tickets', id, c.servidor_seq);
  escribir(db, 'tickets', c.fila, 'ignorar');
  const hijos = (c.hijos ?? {}) as { detalles?: Fila[]; pagos?: Fila[] };
  for (const d of hijos.detalles ?? []) {
    escribir(db, 'ticket_detalles', d, 'ignorar');
    for (const i of (d.impuestos as Fila[] | undefined) ?? []) escribir(db, 'ticket_detalle_impuestos', i, 'ignorar');
    for (const k of (d.componentes as Fila[] | undefined) ?? []) escribir(db, 'ticket_detalle_componentes', k, 'ignorar');
  }
  for (const p of hijos.pagos ?? []) escribir(db, 'ticket_pagos', p, 'ignorar');
}

function insertarDevolucion(ctx: Ctx, c: CambioPull): void {
  escribir(ctx.db, 'devoluciones', c.fila, 'ignorar');
  for (const d of ((c.hijos ?? {}) as { detalles?: Fila[] }).detalles ?? []) escribir(ctx.db, 'devolucion_detalles', d, 'ignorar');
}

/** La caja de un turno ajeno debe existir en `cajas` (FK de turnos_caja); si no, se crea una fila minima. */
function asegurarFilaCaja(db: DB, cajaId: number): void {
  if (existe(db, 'cajas', 'id', cajaId)) return;
  let nombre = `Caja ${cajaId}`;
  if (existe(db, 'cajas', 'nombre', nombre)) nombre = `Caja ${cajaId} (otra PC)`;
  db.prepare('INSERT INTO cajas (id, nombre, activo) VALUES (?, ?, 1)').run(cajaId, nombre);
}

function aplicarTurno(ctx: Ctx, c: CambioPull): Veredicto {
  if (esPropio(ctx, c) && !ctx.recuperacion) return 'propio';
  const id = idDe(c);
  const cajaId = c.fila.caja_id;
  if (typeof cajaId === 'number') asegurarFilaCaja(ctx.db, cajaId);
  const yaEsta = una(ctx.db, 'SELECT estado FROM turnos_caja WHERE id = ?', id) as { estado: string } | undefined;
  if (yaEsta?.estado === 'cerrado') return 'omitido'; // un turno cerrado es final
  if (esPropio(ctx, c)) quitarPendiente(ctx.db, 'turnos_caja', id);
  escribir(ctx.db, 'turnos_caja', c.fila, 'upsert');
  return 'aplicado';
}

/**
 * Un movimiento propio que sigue en la cola pero la nube YA tiene (envio cuyo acuse se perdio, o respaldo restaurado):
 * si es el mismo movimiento se saca de la cola, para que la existencia de la nube y la cola no cuenten dos veces lo mismo.
 * Si difiere (id reutilizado) se deja: el servidor lo marcara como critico al subirlo.
 */
function confirmarKardexPropio(ctx: Ctx, c: CambioPull): void {
  const id = idDe(c);
  if (!pendienteDe(ctx.db, 'historial_inventario', id)) return;
  const l = una(ctx.db, 'SELECT producto_id, tipo_movimiento, cantidad, ticket_id, devolucion_id, conteo FROM historial_inventario WHERE id = ?', id);
  if (!l) return;
  const f = c.fila;
  const igual =
    l.producto_id === f.producto_id &&
    l.tipo_movimiento === f.tipo_movimiento &&
    Math.abs(Number(l.cantidad) - Number(f.cantidad)) < 1e-9 &&
    (l.ticket_id ?? null) === (f.ticket_id ?? null) &&
    (l.devolucion_id ?? null) === (f.devolucion_id ?? null) &&
    (l.conteo === null ? null : Number(l.conteo)) === (f.conteo === null || f.conteo === undefined ? null : Number(f.conteo));
  if (igual) quitarPendiente(ctx.db, 'historial_inventario', id);
}

function aplicarKardex(ctx: Ctx, c: CambioPull): Veredicto {
  if (esPropio(ctx, c) && ctx.recuperacion) confirmarKardexPropio(ctx, c);
  const v = aplicarInmutable(ctx, c, () => {
    escribir(ctx.db, 'historial_inventario', c.fila, 'ignorar');
  });
  // La existencia NO se suma aqui: llega como snapshot (`existencias`) y se recalcula con lo propio pendiente
  if (v === 'aplicado' && typeof c.fila.producto_id === 'number' && !ctx.existencias.has(c.fila.producto_id)) ctx.existencias.set(c.fila.producto_id, Number.NaN);
  return v;
}

// ---------------------------------------------------------------------
// Existencias
// ---------------------------------------------------------------------
/**
 * Existencia local = existencia confirmada en la nube + movimientos propios que aun no subieron.
 * Un conteo fisico propio sin subir manda: conteo + los movimientos propios posteriores a el (el servidor lo reconcilia
 * al recibirlo). Es la unica via por la que cambia `inventario_actual` desde la nube.
 */
export function existenciaConPendientes(db: DB, productoId: number, cantidadNube: number): number {
  const pend = sentencia(
    db,
    `SELECT h.id, h.cantidad, h.conteo FROM sync_pendiente s JOIN historial_inventario h ON h.id = s.fila_id
     WHERE s.tabla = 'historial_inventario' AND h.producto_id = ? ORDER BY h.id`,
  ).all(productoId) as { id: number; cantidad: number; conteo: number | null }[];
  let base = cantidadNube;
  let desde = -Infinity;
  for (const p of pend) {
    if (p.conteo !== null) {
      base = p.conteo;
      desde = p.id;
    }
  }
  let total = base;
  for (const p of pend) if (p.conteo === null && p.id > desde) total += p.cantidad;
  return Math.round(total * 1e6) / 1e6;
}

function aplicarExistencia(ctx: Ctx, c: CambioPull): Veredicto {
  const productoId = typeof c.id === 'number' ? c.id : (c.fila.producto_id as number);
  const cantidad = Number(c.fila.cantidad);
  if (typeof productoId !== 'number' || !Number.isFinite(cantidad)) throw new ErrorAplicarPagina('La existencia bajada no es valida', 'existencias', productoId ?? null, c.servidor_seq);
  ctx.existencias.set(productoId, cantidad);
  return 'aplicado';
}

function recalcularExistencias(ctx: Ctx): void {
  const actualizar = sentencia(ctx.db, 'UPDATE productos SET inventario_actual = ? WHERE id = ? AND inventario_actual IS NOT ?');
  for (const [productoId, nube] of ctx.existencias) {
    if (Number.isNaN(nube)) continue; // solo llego kardex: la existencia llega (o no cambia) por su snapshot
    const nueva = existenciaConPendientes(ctx.db, productoId, nube);
    if (actualizar.run(nueva, productoId, nueva).changes > 0) ctx.categorias.add('existencias');
  }
}

// ---------------------------------------------------------------------
// Catalogo editable (ultimo en llegar gana, salvo edicion local sin subir)
// ---------------------------------------------------------------------
function conflictoPendiente(ctx: Ctx, c: CambioPull, id: number | string, detalleLocal: string): void {
  const origen = c.origen_terminal === null || c.origen_terminal === undefined ? 'la nube' : `la terminal ${c.origen_terminal}`;
  const etiqueta = ETIQUETA_TABLA[c.tabla] ?? `Un registro de ${c.tabla}`;
  const filaId = typeof id === 'number' ? id : null;
  const creado = registrarConflicto(
    ctx.db,
    c.tabla,
    filaId,
    'pull_edicion_local_pendiente',
    `${etiqueta}${nombreDe(ctx.db, c.tabla, id)} tiene un cambio de ${origen} (nube, seq ${c.servidor_seq}), pero esta PC tiene una edicion sin subir. ${detalleLocal} Al subir, la edicion de esta PC sera la ultima en llegar y prevalecera en la nube.`,
  );
  if (creado) ctx.resumen.conflictos++;
}

/** Lo propio ya esta en la base local, salvo tras restaurar un respaldo: entonces la nube es la fuente de lo posterior. */
const saltarPropio = (ctx: Ctx, c: CambioPull): boolean => esPropio(ctx, c) && !c.modificado_servidor && !ctx.recuperacion;

function aplicarCatalogoSimple(ctx: Ctx, c: CambioPull): Veredicto {
  if (saltarPropio(ctx, c)) return 'propio';
  const id = idDe(c);
  if (pendienteDe(ctx.db, c.tabla, id)) {
    conflictoPendiente(ctx, c, id, 'Se conserva lo de esta PC.');
    return 'protegido';
  }
  escribir(ctx.db, c.tabla, c.fila, 'upsert');
  return 'aplicado';
}

/** Reemplaza el conjunto de filas hijas de un padre: upsert de las bajadas y borrado de las que ya no estan. */
function reemplazarHijos(db: DB, tabla: string, columnaPadre: string, padre: number, clave: string[], filas: Fila[]): void {
  const info = infoTabla(db, tabla);
  void info;
  const vigentes = (sentencia(db, `SELECT ${clave.join(', ')} FROM ${tabla} WHERE ${columnaPadre} = ?`).all(padre) as Fila[]).map((f) => clave.map((k) => String(f[k])).join('|'));
  const llegan = new Set(filas.map((f) => clave.map((k) => String(f[k])).join('|')));
  for (const f of filas) escribir(db, tabla, { ...f, [columnaPadre]: padre }, 'upsert');
  const borrar = sentencia(db, `DELETE FROM ${tabla} WHERE ${columnaPadre} = ? AND ${clave.map((k) => `${k} = ?`).join(' AND ')}`);
  for (const v of vigentes) {
    if (llegan.has(v)) continue;
    borrar.run(padre, ...v.split('|').map((x) => (/^-?\d+$/.test(x) ? Number(x) : x)));
  }
}

function aplicarUsuario(ctx: Ctx, c: CambioPull): Veredicto {
  const v = aplicarCatalogoSimple(ctx, c);
  if (v !== 'aplicado') return v;
  const permisos = ((c.hijos ?? {}) as { permisos?: Fila[] }).permisos;
  if (permisos) reemplazarHijos(ctx.db, 'usuario_permisos', 'usuario_id', idDe(c), ['permiso_id'], permisos);
  return v;
}

function aplicarFamilia(ctx: Ctx, c: CambioPull): Veredicto {
  return aplicarCatalogoSimple(ctx, c);
}

/**
 * La nube dice que este codigo es ahora de `productoId`: cualquier otra fila vigente con el mismo numero queda como
 * lapida. Si era un alta de esta PC aun sin subir, la nube la rechazaria igual («primero gana»): se avisa.
 */
function liberarCodigo(ctx: Ctx, c: CambioPull, productoId: number, codigo: Fila): void {
  const otro = una(ctx.db, 'SELECT id, producto_id FROM producto_codigos WHERE codigo_barras = ? AND eliminado = 0 AND id <> ?', codigo.codigo_barras, codigo.id) as
    | { id: number; producto_id: number }
    | undefined;
  if (!otro) return;
  sentencia(ctx.db, 'UPDATE producto_codigos SET eliminado = 1, es_principal = 0 WHERE id = ?').run(otro.id);
  if (otro.producto_id === productoId || pendienteDe(ctx.db, 'productos', otro.producto_id)?.alcance !== 'ficha') return;
  const creado = registrarConflicto(
    ctx.db,
    'productos',
    otro.producto_id,
    'codigo_barras_duplicado',
    `El codigo ${String(codigo.codigo_barras)} ya es de${nombreDe(ctx.db, 'productos', productoId)} en la nube (seq ${c.servidor_seq}): se retiro de${nombreDe(ctx.db, 'productos', otro.producto_id)}, que tenia una edicion sin subir en esta PC.`,
  );
  if (creado) ctx.resumen.conflictos++;
}

function aplicarProducto(ctx: Ctx, c: CambioPull): Veredicto {
  if (saltarPropio(ctx, c)) return 'propio';
  const db = ctx.db;
  const id = idDe(c);
  const pend = pendienteDe(db, 'productos', id);
  const local = una(db, 'SELECT precio_venta_centavos, precio_costo_centavos, precio_mayoreo_centavos, cantidad_mayoreo FROM productos WHERE id = ?', id);

  if (pend?.alcance === 'ficha') {
    // La ficha local (y con ella sus precios) sube completa: lo de la nube no se mezcla
    conflictoPendiente(ctx, c, id, 'Se conservan la ficha y los precios de esta PC.');
    return 'protegido';
  }
  let excluir = SOLO_INVENTARIO_LOCAL;
  let protegido = false;
  if (pend?.alcance === 'precios') {
    // Solo los precios locales estan en vuelo: el resto de la ficha de la nube si entra
    excluir = new Set([...SOLO_INVENTARIO_LOCAL, ...COLUMNAS_PRECIO]);
    const difiere = [...COLUMNAS_PRECIO].some((k) => local && c.fila[k] !== undefined && Number(c.fila[k]) !== Number(local[k]));
    if (difiere) {
      conflictoPendiente(ctx, c, id, 'Se conservan los precios de esta PC (el resto de la ficha si se actualizo).');
      protegido = true;
    }
  }
  const ventaAntes = local ? Number(local.precio_venta_centavos) : null;
  escribir(db, 'productos', c.fila, 'upsert', excluir);

  const hijos = (c.hijos ?? {}) as Record<string, Fila[] | undefined>;
  if (hijos.codigos) {
    // Sin DELETE: ticket_detalles.codigo_id apunta a ellos. Primero los retirados (liberan el codigo) y luego los vigentes.
    const ordenados = [...hijos.codigos].sort((a, b) => Number(Boolean(b.eliminado)) - Number(Boolean(a.eliminado)));
    // La marca de principal se reescribe completa: si pasa a otro codigo, el indice unico no admite dos a la vez
    sentencia(db, 'UPDATE producto_codigos SET es_principal = 0 WHERE producto_id = ? AND es_principal = 1').run(id);
    for (const k of ordenados) {
      if (!k.eliminado) liberarCodigo(ctx, c, id, k);
      escribir(db, 'producto_codigos', { ...k, producto_id: id }, 'upsert');
    }
  }
  if (hijos.impuestos) reemplazarHijos(db, 'producto_impuestos', 'producto_id', id, ['impuesto_id'], hijos.impuestos);
  if (hijos.proveedores) {
    // Igual que con los codigos: si el principal pasa a otro proveedor, el indice unico no admite dos a la vez
    sentencia(db, 'UPDATE producto_proveedores SET es_principal = 0 WHERE producto_id = ? AND es_principal = 1').run(id);
    reemplazarHijos(db, 'producto_proveedores', 'producto_id', id, ['proveedor_id'], hijos.proveedores);
  }
  if (hijos.componentes) reemplazarHijos(db, 'producto_componentes', 'paquete_id', id, ['componente_id'], hijos.componentes);
  if (hijos.promociones) {
    // Igual que el servidor (borrar + insertar): si dos promociones intercambiaron su «desde», el upsert fila por fila
    // chocaria con UNIQUE(producto_id, cantidad_desde). Las FK estan apagadas en la pagina: ticket_detalles.promocion_id
    // no se toca y vuelve a apuntar a la misma id al reinsertarla.
    sentencia(db, 'DELETE FROM promociones_cantidad WHERE producto_id = ?').run(id);
    reemplazarHijos(db, 'promociones_cantidad', 'producto_id', id, ['id'], hijos.promociones);
  }

  const ventaDespues = una(db, 'SELECT precio_venta_centavos FROM productos WHERE id = ?', id);
  if (ventaAntes !== null && ventaDespues && Number(ventaDespues.precio_venta_centavos) !== ventaAntes) ctx.resumen.preciosCambiados.push(id);
  return protegido ? 'protegido' : 'aplicado';
}

function aplicarAjuste(ctx: Ctx, c: CambioPull): Veredicto {
  const clave = String(c.clave ?? c.fila.clave ?? '');
  // Exclusion estricta: solo `negocio_*`. impresora_*, cajon_* y cualquier otra clave son de cada PC.
  if (!esAjusteGlobal(clave)) return 'omitido';
  if (saltarPropio(ctx, c)) return 'propio';
  const fila = una(ctx.db, 'SELECT rowid AS rid FROM ajustes WHERE clave = ?', clave);
  if (fila && pendienteDe(ctx.db, 'ajustes', fila.rid as number)) {
    conflictoPendiente(ctx, c, clave, 'Se conserva el valor de esta PC.');
    return 'protegido';
  }
  escribir(ctx.db, 'ajustes', { clave, valor: c.fila.valor }, 'upsert');
  return 'aplicado';
}

/** Dos cajas crearon la misma marca/depto./proveedor: el servidor fusiono el id perdedor (alias) hacia el canonico. */
function aplicarAlias(ctx: Ctx, c: CambioPull): Veredicto {
  const db = ctx.db;
  const tabla = String(c.fila.tabla);
  const alias = Number(c.fila.alias_id);
  const canonico = Number(c.fila.canonico_id);
  if (!['marcas', 'departamentos', 'proveedores'].includes(tabla) || !Number.isFinite(alias) || !Number.isFinite(canonico) || alias === canonico) return 'omitido';
  if (tabla === 'marcas') db.prepare('UPDATE productos_familia SET marca_id = ? WHERE marca_id = ?').run(canonico, alias);
  else if (tabla === 'departamentos') db.prepare('UPDATE productos_familia SET departamento_id = ? WHERE departamento_id = ?').run(canonico, alias);
  else {
    // Si el producto ya tenia al proveedor canonico, la fila del alias sobra
    db.prepare('UPDATE OR IGNORE producto_proveedores SET proveedor_id = ? WHERE proveedor_id = ?').run(canonico, alias);
    db.prepare('DELETE FROM producto_proveedores WHERE proveedor_id = ?').run(alias);
  }
  // El id perdedor queda como lapida y libera su nombre (misma convencion que el borrado logico de catalogo)
  const lapida = una(db, `SELECT eliminado FROM ${tabla} WHERE id = ?`, alias) as { eliminado: number } | undefined;
  if (lapida && !lapida.eliminado) db.prepare(`UPDATE ${tabla} SET eliminado = 1, activo = 0, nombre = ? WHERE id = ?`).run(`[eliminado #${alias}]`, alias);
  quitarPendiente(db, tabla, alias);
  return 'aplicado';
}

// ---------------------------------------------------------------------
// Pagina completa
// ---------------------------------------------------------------------
const TOLERA_UNICO: ReadonlySet<string> = new Set(['tickets', 'turnos_caja', 'marcas', 'departamentos', 'proveedores', 'productos_familia', 'productos', 'usuarios', 'clientes']);

function aplicarCambio(ctx: Ctx, c: CambioPull): Veredicto {
  switch (c.tabla) {
    case 'tickets':
      return aplicarInmutable(ctx, c, (id) => insertarTicket(ctx, c, id));
    case 'devoluciones':
      return aplicarInmutable(ctx, c, () => insertarDevolucion(ctx, c));
    case 'movimientos_caja':
    case 'abonos_clientes':
      return aplicarInmutable(ctx, c, () => escribir(ctx.db, c.tabla, c.fila, 'ignorar'));
    case 'historial_inventario':
      return aplicarKardex(ctx, c);
    case 'turnos_caja':
      return aplicarTurno(ctx, c);
    case 'existencias':
      return aplicarExistencia(ctx, c);
    case 'productos':
      return aplicarProducto(ctx, c);
    case 'usuarios':
      return aplicarUsuario(ctx, c);
    case 'productos_familia':
      return aplicarFamilia(ctx, c);
    case 'marcas':
    case 'departamentos':
    case 'proveedores':
    case 'clientes':
      return aplicarCatalogoSimple(ctx, c);
    case 'ajustes':
      return aplicarAjuste(ctx, c);
    case 'sync_alias':
      return aplicarAlias(ctx, c);
    default:
      return 'omitido'; // tabla desconocida o futura: se ignora sin romper la pagina
  }
}

function mensajeChoque(c: CambioPull, error: Error): string {
  const que = c.tabla === 'tickets' ? `El ticket ${String(c.fila.serie ?? '')}-${String(c.fila.folio ?? '')} (id ${c.id})` : `${ETIQUETA_TABLA[c.tabla] ?? `El registro de ${c.tabla}`} ${c.id ?? ''}`;
  return `${que} de la terminal ${c.origen_terminal ?? '?'} no se pudo guardar aqui porque choca con un dato local (${error.message}). Revisa ambas PCs; el resto de la pagina se aplico.`;
}

const REFERENCIAS: [string, string][] = [
  ['roles', 'roles'],
  ['permisos', 'permisos'],
  ['rol_permisos', 'rol_permisos'],
  ['unidades_medida', 'unidades_medida'],
  ['impuestos', 'impuestos'],
  ['cajas', 'cajas'],
];

/** Tablas de referencia (solo en la primera pagina de un cursor 0): se agregan las que falten, nunca se pisan. */
function aplicarReferencia(ctx: Ctx, referencia: Record<string, Fila[]>): void {
  for (const [clave, tabla] of REFERENCIAS) {
    for (const fila of referencia[clave] ?? []) {
      if (tabla === 'cajas') {
        // La caja de esta PC ya existe (terminal.json); nombre_pc es local de cada PC
        delete fila.nombre_pc;
      }
      escribir(ctx.db, tabla, fila, 'ignorar');
    }
  }
}

/** Cursor actual de esta base. */
export function cursorLocal(db: DB): number {
  return db.prepare('SELECT ultimo_seq FROM sync_estado WHERE id = 1').pluck().get() as number;
}

/**
 * Aplica una pagina completa y avanza el cursor en la MISMA transaccion. Lanza `ErrorAplicarPagina` (o el error de
 * SQLite) si algo falla, y en ese caso no queda nada aplicado.
 */
export function aplicarPagina(db: DB, pagina: PaginaPull, opciones: OpcionesAplicar): ResumenPagina {
  const cambios = [...(pagina.cambios ?? [])];
  const resumen: ResumenPagina = {
    recibidos: cambios.length,
    aplicados: 0,
    propios: 0,
    omitidos: 0,
    protegidos: 0,
    conflictos: 0,
    categorias: [],
    preciosCambiados: [],
    ultimoSeq: pagina.ultimo_seq,
  };
  const ctx: Ctx = {
    db,
    terminalId: opciones.terminalId,
    recuperacion: opciones.recuperacion ?? false,
    resumen,
    categorias: new Set(),
    existencias: new Map(),
  };
  const orden = new Map<string, number>(ORDEN_APLICACION.map((t, i) => [t, i]));
  // Dentro de turnos_caja, los cerrados van antes que los abiertos: la nube ya entrega el cierre del turno viejo antes
  // que la apertura del nuevo (servidor_seq), pero aplicar primero un cierre nunca choca con uq_turno_abierto_por_caja
  const rangoTurno = (c: CambioPull) => (c.tabla === 'turnos_caja' && c.fila.estado === 'cerrado' ? 0 : 1);
  cambios.sort(
    (a, b) =>
      (orden.get(a.tabla) ?? 99) - (orden.get(b.tabla) ?? 99) ||
      (a.tabla === 'turnos_caja' ? rangoTurno(a) - rangoTurno(b) : 0) ||
      a.servidor_seq - b.servidor_seq,
  );

  const ahora = opciones.ahora ?? null;
  const transaccion = db.transaction(() => {
    const cursor = cursorLocal(db);
    if (pagina.ultimo_seq < cursor) {
      throw new ErrorAplicarPagina(`La nube devolvio un cursor (${pagina.ultimo_seq}) anterior al local (${cursor})`, 'sync_estado', null, pagina.ultimo_seq);
    }
    db.prepare('UPDATE sync_estado SET aplicando = 1 WHERE id = 1').run();

    if (pagina.referencia) aplicarReferencia(ctx, pagina.referencia);

    for (const c of cambios) {
      db.exec('SAVEPOINT cambio_pull');
      try {
        const v = aplicarCambio(ctx, c);
        db.exec('RELEASE cambio_pull');
        if (v === 'aplicado') {
          resumen.aplicados++;
          const cat = CATEGORIA[c.tabla];
          if (cat) ctx.categorias.add(cat);
        } else if (v === 'propio') resumen.propios++;
        else if (v === 'protegido') {
          resumen.protegidos++;
          const cat = CATEGORIA[c.tabla];
          if (cat) ctx.categorias.add(cat);
        } else resumen.omitidos++;
      } catch (error) {
        db.exec('ROLLBACK TO cambio_pull');
        db.exec('RELEASE cambio_pull');
        const e = error as Error & { code?: string };
        if (e instanceof ErrorAplicarPagina) throw e;
        const choqueUnico = typeof e.code === 'string' && (e.code === 'SQLITE_CONSTRAINT_UNIQUE' || e.code === 'SQLITE_CONSTRAINT_PRIMARYKEY');
        if (choqueUnico && TOLERA_UNICO.has(c.tabla)) {
          // Un duplicado concreto (folio repetido, nombre repetido…) no debe frenar a las demas cajas: se anota y se sigue
          if (registrarConflicto(db, c.tabla, typeof c.id === 'number' ? c.id : null, 'pull_choque_local', mensajeChoque(c, e))) resumen.conflictos++;
          resumen.omitidos++;
          continue;
        }
        throw new ErrorAplicarPagina(`${c.tabla} ${c.id ?? c.clave ?? ''}: ${e.message}`, c.tabla, c.id ?? c.clave ?? null, c.servidor_seq);
      }
    }

    recalcularExistencias(ctx);

    const stmt = db.prepare(
      `UPDATE sync_estado SET ultimo_seq = ?, aplicando = 0,
         ultimo_pull = COALESCE(?, datetime('now','localtime')),
         ultimo_pull_cambios = ?, bajados_total = bajados_total + ? WHERE id = 1`,
    );
    stmt.run(Math.max(pagina.ultimo_seq, cursor), ahora, resumen.aplicados, resumen.aplicados);
  });

  // Las claves foraneas se apagan solo durante la transaccion: un hijo puede llegar antes que su padre
  // (el padre aparece con su ULTIMO estado, que puede caer en una pagina posterior). Todo es sincrono: nada mas toca la base.
  const fkAntes = db.pragma('foreign_keys', { simple: true }) as number;
  if (fkAntes) db.pragma('foreign_keys = OFF');
  try {
    transaccion();
  } finally {
    if (fkAntes) db.pragma('foreign_keys = ON');
  }
  resumen.categorias = [...ctx.categorias];
  return resumen;
}
