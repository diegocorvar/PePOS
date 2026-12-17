// =====================================================================
// Carga inicial B-12m hacia Supabase (Fase 3). Lee una base SQLite v5 en SOLO LECTURA y deja en la nube el punto
// de partida exacto, SIN pasar los ~94k tickets por `sync_pendiente` ni por `sync_push`:
//
//   1. Referencia y catalogo global (roles, usuarios, productos, codigos, clientes, ajustes `negocio_*`...).
//   2. `existencias` desde `productos.inventario_actual` REAL (conserva saldos arrastrados de anos anteriores).
//   3. Resumenes diarios PERMANENTES de TODO el historial (`resumen_ventas_dia`, `resumen_producto_dia`),
//      calculados directo desde SQLite: ningun dia queda sin resumen ni sumado dos veces.
//   4. Detalle de los ultimos N meses (turnos, movimientos, abonos, tickets + lineas + impuestos + componentes +
//      pagos, devoluciones y kardex) con su `payload_hash` identico al que calcula el servidor (hashPayload.ts).
//
// Las filas sembradas quedan con `servidor_seq` NULL: no entran a `sync_log`, asi que `sync_pull` no las
// publica como cambios (una caja secundaria arranca de una copia de pos.db y solo baja lo posterior; Fase 4).
// El servidor NO vuelve a sumar nada al resumen cuando alguien reenvia un ticket sembrado: responde `duplicado_ok`
// (el hash coincide). Es idempotente: se puede correr de nuevo antes de que otra caja empuje (ver `hayActividad`).
// =====================================================================
import Database from 'better-sqlite3';
import fs from 'node:fs';
import { eventoDevolucion, eventoTicket, leerEventos, type EventoSync } from '../../electron/main/sync/agregados';
import { hashPayload, huellaEvento } from '../../electron/main/sync/hashPayload';
import { terminalDeId } from '../../src/utils/idsGlobales';

type DB = Database.Database;
type Fila = Record<string, unknown>;

// ---------------------------------------------------------------------
// Destino (PostgREST con service_role, o PGlite en las pruebas)
// ---------------------------------------------------------------------
export interface SumasResumen {
  filas: number;
  numTickets: number;
  numCancelados: number;
  totalCentavos: number;
  devolucionesCentavos: number;
}

export interface UsoEspacio {
  dbBytes: number;
  limiteBytes: number;
  porcentaje: number;
}

export interface Destino {
  etiqueta: string;
  upsert(tabla: string, filas: Fila[], conflicto: string[]): Promise<void>;
  contar(tabla: string): Promise<number>;
  contarTicketsDesde(corte: string): Promise<number>;
  sumasResumen(): Promise<SumasResumen>;
  /** Hay algo en sync_log: otra caja ya empujo y una resiembra pisaria sus resumenes */
  hayActividad(): Promise<boolean>;
  /** null si no hay credenciales de una terminal para medirlo */
  usoEspacio(): Promise<UsoEspacio | null>;
}

export type Registro = (mensaje: string) => void;

// ---------------------------------------------------------------------
// Especificacion de lo que se siembra
// ---------------------------------------------------------------------
interface Espec {
  tabla: string;
  conflicto: string[];
  /** Consulta de lectura; usa `:corte` solo las de la ventana */
  sql: string;
  /** Quita/agrega columnas antes de subir */
  transformar?: (fila: Fila) => Fila;
  /** La tabla tiene origen_terminal en Postgres */
  conOrigen?: boolean;
}

const origenDe = (id: unknown): number => (typeof id === 'number' && id >= 0 ? terminalDeId(id) : 0);

/** Referencia y catalogo, en orden (padres antes que hijos: Postgres si tiene FK dentro de un agregado). */
const CATALOGO: Espec[] = [
  { tabla: 'roles', conflicto: ['id'], sql: 'SELECT * FROM roles' },
  { tabla: 'permisos', conflicto: ['id'], sql: 'SELECT * FROM permisos' },
  { tabla: 'rol_permisos', conflicto: ['rol_id', 'permiso_id'], sql: 'SELECT * FROM rol_permisos' },
  { tabla: 'unidades_medida', conflicto: ['id'], sql: 'SELECT * FROM unidades_medida' },
  { tabla: 'impuestos', conflicto: ['id'], sql: 'SELECT * FROM impuestos' },
  { tabla: 'cajas', conflicto: ['id'], sql: 'SELECT * FROM cajas' },
  { tabla: 'usuarios', conflicto: ['id'], sql: 'SELECT * FROM usuarios', conOrigen: true },
  { tabla: 'usuario_permisos', conflicto: ['usuario_id', 'permiso_id'], sql: 'SELECT * FROM usuario_permisos' },
  // Solo claves globales: `impresora_*` y `cajon_*` son de cada PC y no se suben jamas
  {
    tabla: 'ajustes',
    conflicto: ['clave'],
    sql: "SELECT clave, valor FROM ajustes WHERE clave LIKE 'negocio\\_%' ESCAPE '\\' OR clave LIKE 'negocio.%'",
    conOrigen: true,
    transformar: (f) => ({ clave: f.clave, valor: f.valor }),
  },
  { tabla: 'marcas', conflicto: ['id'], sql: 'SELECT * FROM marcas', conOrigen: true },
  { tabla: 'departamentos', conflicto: ['id'], sql: 'SELECT * FROM departamentos', conOrigen: true },
  { tabla: 'proveedores', conflicto: ['id'], sql: 'SELECT * FROM proveedores', conOrigen: true },
  { tabla: 'productos_familia', conflicto: ['id'], sql: 'SELECT * FROM productos_familia', conOrigen: true },
  {
    tabla: 'productos',
    conflicto: ['id'],
    sql: 'SELECT * FROM productos',
    conOrigen: true,
    // La existencia viaja en `existencias` (y despues como kardex), nunca como columna de productos
    transformar: (f) => {
      const { inventario_actual: _x, ...resto } = f;
      void _x;
      return resto;
    },
  },
  { tabla: 'producto_codigos', conflicto: ['id'], sql: 'SELECT * FROM producto_codigos' },
  { tabla: 'producto_impuestos', conflicto: ['producto_id', 'impuesto_id'], sql: 'SELECT * FROM producto_impuestos' },
  { tabla: 'producto_proveedores', conflicto: ['producto_id', 'proveedor_id'], sql: 'SELECT * FROM producto_proveedores' },
  { tabla: 'producto_componentes', conflicto: ['paquete_id', 'componente_id'], sql: 'SELECT * FROM producto_componentes' },
  { tabla: 'promociones_cantidad', conflicto: ['id'], sql: 'SELECT * FROM promociones_cantidad' },
  { tabla: 'clientes', conflicto: ['id'], sql: 'SELECT * FROM clientes', conOrigen: true },
];

const SQL_EXISTENCIAS = 'SELECT id AS producto_id, inventario_actual AS cantidad FROM productos WHERE inventario_actual IS NOT NULL';

/** Fecha de un ticket final: cierre o cancelacion */
const FECHA_TICKET = "CASE t.estado WHEN 'cerrado' THEN t.cerrado_en ELSE t.cancelado_en END";
const EN_VENTANA = `t.estado IN ('cerrado','cancelado') AND ${FECHA_TICKET} >= :corte`;

const SQL_TICKETS_VENTANA = `SELECT t.id FROM tickets t WHERE ${EN_VENTANA} ORDER BY t.id`;
const SQL_DEVOLUCIONES_VENTANA = 'SELECT id FROM devoluciones WHERE creado_en >= :corte ORDER BY id';
const SQL_TURNOS = "SELECT * FROM turnos_caja WHERE abierto_en >= :corte OR COALESCE(cerrado_en, '9999-12-31') >= :corte ORDER BY id";
const SQL_KARDEX = 'SELECT * FROM historial_inventario WHERE creado_en >= :corte ORDER BY id';
/** Filas planas e inmutables: su hash es el de la fila completa (con id) */
const PLANAS = [
  { tabla: 'movimientos_caja', sql: 'SELECT * FROM movimientos_caja WHERE creado_en >= :corte ORDER BY id' },
  { tabla: 'abonos_clientes', sql: 'SELECT * FROM abonos_clientes WHERE creado_en >= :corte ORDER BY id' },
];

// ---------------------------------------------------------------------
// Fechas
// ---------------------------------------------------------------------
const pad = (n: number) => String(n).padStart(2, '0');

/** Corte de la ventana: inicio del dia de hace N meses ('YYYY-MM-DD 00:00:00'). */
export function fechaCorte(meses: number, hoy: Date = new Date()): string {
  const d = new Date(hoy.getFullYear(), hoy.getMonth() - meses, hoy.getDate());
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} 00:00:00`;
}

// ---------------------------------------------------------------------
// Apertura y verificaciones previas
// ---------------------------------------------------------------------
/** Abre la base SOLO LECTURA y exige esquema v5 o posterior. */
export function abrirSoloLectura(ruta: string): DB {
  if (!fs.existsSync(ruta)) throw new Error(`No existe la base: ${ruta}`);
  const db = new Database(ruta, { readonly: true, fileMustExist: true });
  const version = db.pragma('user_version', { simple: true }) as number;
  if (version < 5) {
    db.close();
    throw new Error(
      `La base ${ruta} es del esquema v${version}; el seed exige v5 o posterior. ` +
        'Migra primero una COPIA (npm run sync:preparar-copia -- --origen <pos.db> --destino <copia.db>) o abre PePOS v5 sobre ella. ' +
        'Nunca migres la base real solo para esto.',
    );
  }
  return db;
}

export interface Colision {
  tabla: string;
  detalle: string;
}

/**
 * Postgres exige unicidad NORMALIZADA donde SQLite solo binaria (marcas, departamentos, proveedores) y variantes
 * sin importar mayusculas. Una colision haria fallar el lote entero: se detecta antes de subir.
 */
export function detectarColisiones(db: DB): Colision[] {
  const out: Colision[] = [];
  for (const t of ['marcas', 'departamentos', 'proveedores']) {
    const filas = db
      .prepare(`SELECT lower(trim(nombre)) AS n, group_concat(id) AS ids, COUNT(*) AS c FROM ${t} WHERE eliminado = 0 GROUP BY 1 HAVING c > 1 LIMIT 20`)
      .all() as { n: string; ids: string }[];
    for (const f of filas) out.push({ tabla: t, detalle: `nombre «${f.n}» repetido (ids ${f.ids})` });
  }
  const variantes = db
    .prepare(
      `SELECT familia_id, group_concat(id) AS ids, COUNT(*) AS c
       FROM productos WHERE eliminado = 0 GROUP BY familia_id, lower(COALESCE(presentacion,'')), lower(COALESCE(sabor,'')) HAVING c > 1 LIMIT 20`,
    )
    .all() as { familia_id: number; ids: string }[];
  for (const v of variantes) out.push({ tabla: 'productos', detalle: `variante repetida en la familia ${v.familia_id} (ids ${v.ids})` });
  const codigos = db
    .prepare('SELECT codigo_barras AS c, group_concat(id) AS ids, COUNT(*) AS n FROM producto_codigos WHERE eliminado = 0 GROUP BY 1 HAVING n > 1 LIMIT 20')
    .all() as { c: string; ids: string }[];
  for (const c of codigos) out.push({ tabla: 'producto_codigos', detalle: `codigo ${c.c} repetido (ids ${c.ids})` });
  return out;
}

// ---------------------------------------------------------------------
// Resumenes diarios (de TODO el historial)
// ---------------------------------------------------------------------
const SQL_RESUMEN_VENTAS = `
WITH tot AS (SELECT ticket_id, SUM(total_centavos) AS total FROM v_detalle_totales GROUP BY ticket_id),
     des AS (SELECT ticket_id, SUM(descuento_centavos) AS d FROM ticket_detalles GROUP BY ticket_id),
     pag AS (SELECT ticket_id,
                    SUM(CASE metodo WHEN 'efectivo' THEN monto_centavos ELSE 0 END)      AS efe,
                    SUM(CASE metodo WHEN 'tarjeta' THEN monto_centavos ELSE 0 END)       AS tar,
                    SUM(CASE metodo WHEN 'transferencia' THEN monto_centavos ELSE 0 END) AS tra,
                    SUM(CASE metodo WHEN 'credito' THEN monto_centavos ELSE 0 END)       AS cre,
                    SUM(CASE metodo WHEN 'vales' THEN monto_centavos ELSE 0 END)         AS val
             FROM ticket_pagos GROUP BY ticket_id)
SELECT date(t.cerrado_en) AS fecha, COALESCE(tc.caja_id, 0) AS caja_id, t.serie AS serie,
       COUNT(*) AS num_tickets, 0 AS num_cancelados,
       COALESCE(SUM(tot.total), 0) AS total_centavos, COALESCE(SUM(des.d), 0) AS descuentos_centavos, 0 AS devoluciones_centavos,
       COALESCE(SUM(pag.efe), 0) AS efectivo_centavos, COALESCE(SUM(pag.tar), 0) AS tarjeta_centavos,
       COALESCE(SUM(pag.tra), 0) AS transferencia_centavos, COALESCE(SUM(pag.cre), 0) AS credito_centavos,
       COALESCE(SUM(pag.val), 0) AS vales_centavos
FROM tickets t
LEFT JOIN turnos_caja tc ON tc.id = t.turno_id
LEFT JOIN tot ON tot.ticket_id = t.id LEFT JOIN des ON des.ticket_id = t.id LEFT JOIN pag ON pag.ticket_id = t.id
WHERE t.estado = 'cerrado'
GROUP BY 1, 2, 3
UNION ALL
SELECT date(t.cancelado_en), COALESCE(tc.caja_id, 0), t.serie, 0, COUNT(*), 0, 0, 0, 0, 0, 0, 0, 0
FROM tickets t LEFT JOIN turnos_caja tc ON tc.id = t.turno_id
WHERE t.estado = 'cancelado'
GROUP BY 1, 2, 3
UNION ALL
SELECT date(dv.creado_en), COALESCE(tc.caja_id, 0), COALESCE(t.serie, 'A'), 0, 0, 0, 0,
       COALESCE(SUM(dd.monto_reembolso_centavos), 0), 0, 0, 0, 0, 0
FROM devoluciones dv
LEFT JOIN turnos_caja tc ON tc.id = dv.turno_id
LEFT JOIN tickets t ON t.id = dv.ticket_id
JOIN devolucion_detalles dd ON dd.devolucion_id = dv.id
GROUP BY 1, 2, 3`;

const SQL_RESUMEN_PRODUCTO = `
SELECT date(t.cerrado_en) AS fecha, d.producto_id AS producto_id,
       SUM(d.cantidad) AS cantidad, SUM(v.total_centavos) AS importe_centavos, SUM(v.costo_centavos) AS costo_centavos,
       0 AS num_devueltos, 0 AS devuelto_centavos
FROM tickets t
JOIN ticket_detalles d ON d.ticket_id = t.id
JOIN v_detalle_totales v ON v.ticket_detalle_id = d.id
WHERE t.estado = 'cerrado'
GROUP BY 1, 2
UNION ALL
SELECT date(dv.creado_en), d.producto_id, 0, 0, 0, SUM(dd.cantidad), SUM(dd.monto_reembolso_centavos)
FROM devoluciones dv
JOIN devolucion_detalles dd ON dd.devolucion_id = dv.id
JOIN ticket_detalles d ON d.id = dd.ticket_detalle_id
GROUP BY 1, 2`;

function unirFilas(filas: Fila[], llave: (f: Fila) => string, sumables: string[]): Fila[] {
  const mapa = new Map<string, Fila>();
  for (const f of filas) {
    const k = llave(f);
    const previa = mapa.get(k);
    if (!previa) mapa.set(k, { ...f });
    else for (const c of sumables) previa[c] = (previa[c] as number) + (f[c] as number);
  }
  return [...mapa.values()];
}

/** Une por (fecha, caja, serie): un dia con tickets, cancelados y devoluciones es una sola fila. */
export function resumenVentasDia(db: DB): Fila[] {
  return unirFilas(
    db.prepare(SQL_RESUMEN_VENTAS).all() as Fila[],
    (f) => `${f.fecha}|${f.caja_id}|${f.serie}`,
    ['num_tickets', 'num_cancelados', 'total_centavos', 'descuentos_centavos', 'devoluciones_centavos', 'efectivo_centavos', 'tarjeta_centavos', 'transferencia_centavos', 'credito_centavos', 'vales_centavos'],
  );
}

export function resumenProductoDia(db: DB): Fila[] {
  return unirFilas(db.prepare(SQL_RESUMEN_PRODUCTO).all() as Fila[], (f) => `${f.fecha}|${f.producto_id}`, ['cantidad', 'importe_centavos', 'costo_centavos', 'num_devueltos', 'devuelto_centavos']);
}

// ---------------------------------------------------------------------
// Plan (--dry-run) y metricas del historial
// ---------------------------------------------------------------------
export interface FilasTabla {
  tabla: string;
  filas: number;
  bytesJson: number;
}

export interface Plan {
  corte: string;
  meses: number;
  version: number;
  tablas: FilasTabla[];
  historico: {
    ticketsCerrados: number;
    ticketsCancelados: number;
    ventasCentavos: number;
    devolucionesCentavos: number;
    desde: string | null;
    hasta: string | null;
  };
  ventana: { tickets: number; devoluciones: number; lineas: number; kardex: number };
  resumenes: { ventasDia: number; productoDia: number };
  colisiones: Colision[];
  pendientesEnCola: number;
  /** Estimacion del peso en Postgres (datos + indices) */
  bytesEstimados: number;
}

/** Bytes en Postgres por cada byte de JSON enviado (datos + indices + overhead de fila); se calibra con staging. */
export const FACTOR_PESO_PG = 1.1;
const BYTES_FILA_PG = 32;

function muestraBytes(db: DB, sql: string, params: Fila, total: number): number {
  if (total === 0) return 0;
  const muestra = db.prepare(`${sql} LIMIT 200`).all(params) as Fila[];
  if (muestra.length === 0) return 0;
  const prom = muestra.reduce((s, f) => s + JSON.stringify(f).length, 0) / muestra.length;
  return Math.round(prom * total);
}

export function calcularPlan(db: DB, meses: number, hoy: Date = new Date()): Plan {
  const corte = fechaCorte(meses, hoy);
  const un = (sql: string, params: Fila = {}) => db.prepare(sql).pluck().get(params) as number;
  const tablas: FilasTabla[] = [];
  const p = { corte };
  const agregar = (tabla: string, sql: string, params: Fila = {}) => {
    const filas = un(`SELECT COUNT(*) FROM (${sql})`, params);
    tablas.push({ tabla, filas, bytesJson: muestraBytes(db, sql, params, filas) });
  };
  for (const e of CATALOGO) agregar(e.tabla, e.sql);
  agregar('existencias', SQL_EXISTENCIAS);
  agregar('turnos_caja', SQL_TURNOS, p);
  for (const e of PLANAS) agregar(e.tabla, e.sql, p);
  agregar('historial_inventario', SQL_KARDEX, p);
  agregar('tickets', `SELECT t.* FROM tickets t WHERE ${EN_VENTANA}`, p);
  agregar('ticket_detalles', `SELECT d.* FROM ticket_detalles d JOIN tickets t ON t.id = d.ticket_id WHERE ${EN_VENTANA}`, p);
  agregar('ticket_detalle_impuestos', `SELECT i.* FROM ticket_detalle_impuestos i JOIN ticket_detalles d ON d.id = i.ticket_detalle_id JOIN tickets t ON t.id = d.ticket_id WHERE ${EN_VENTANA}`, p);
  agregar('ticket_detalle_componentes', `SELECT c.* FROM ticket_detalle_componentes c JOIN ticket_detalles d ON d.id = c.ticket_detalle_id JOIN tickets t ON t.id = d.ticket_id WHERE ${EN_VENTANA}`, p);
  agregar('ticket_pagos', `SELECT g.* FROM ticket_pagos g JOIN tickets t ON t.id = g.ticket_id WHERE ${EN_VENTANA}`, p);
  agregar('devoluciones', 'SELECT * FROM devoluciones WHERE creado_en >= :corte', p);
  agregar('devolucion_detalles', 'SELECT dd.* FROM devolucion_detalles dd JOIN devoluciones dv ON dv.id = dd.devolucion_id WHERE dv.creado_en >= :corte', p);

  const ventas = resumenVentasDia(db);
  const productos = resumenProductoDia(db);
  tablas.push({ tabla: 'resumen_ventas_dia', filas: ventas.length, bytesJson: ventas.reduce((s, f) => s + JSON.stringify(f).length, 0) });
  tablas.push({ tabla: 'resumen_producto_dia', filas: productos.length, bytesJson: productos.reduce((s, f) => s + JSON.stringify(f).length, 0) });

  const filas = (t: string) => tablas.find((x) => x.tabla === t)?.filas ?? 0;
  const h = db
    .prepare(
      `SELECT SUM(estado = 'cerrado') AS c, SUM(estado = 'cancelado') AS x,
              MIN(CASE estado WHEN 'cerrado' THEN date(cerrado_en) ELSE date(cancelado_en) END) AS desde,
              MAX(CASE estado WHEN 'cerrado' THEN date(cerrado_en) ELSE date(cancelado_en) END) AS hasta
       FROM tickets WHERE estado IN ('cerrado','cancelado')`,
    )
    .get() as { c: number | null; x: number | null; desde: string | null; hasta: string | null };
  const suma = (col: string) => ventas.reduce((s, f) => s + (f[col] as number), 0);

  return {
    corte,
    meses,
    version: db.pragma('user_version', { simple: true }) as number,
    tablas,
    historico: {
      ticketsCerrados: h.c ?? 0,
      ticketsCancelados: h.x ?? 0,
      ventasCentavos: suma('total_centavos'),
      devolucionesCentavos: suma('devoluciones_centavos'),
      desde: h.desde,
      hasta: h.hasta,
    },
    ventana: { tickets: filas('tickets'), devoluciones: filas('devoluciones'), lineas: filas('ticket_detalles'), kardex: filas('historial_inventario') },
    resumenes: { ventasDia: ventas.length, productoDia: productos.length },
    colisiones: detectarColisiones(db),
    pendientesEnCola: un('SELECT COUNT(*) FROM sync_pendiente'),
    bytesEstimados: Math.round(tablas.reduce((s, t) => s + t.bytesJson * FACTOR_PESO_PG + t.filas * BYTES_FILA_PG, 0)),
  };
}

// ---------------------------------------------------------------------
// Siembra
// ---------------------------------------------------------------------
const TAMANO_LOTE_FILAS = 1000;

async function subir(destino: Destino, tabla: string, filas: Fila[], conflicto: string[]): Promise<void> {
  for (let i = 0; i < filas.length; i += TAMANO_LOTE_FILAS) await destino.upsert(tabla, filas.slice(i, i + TAMANO_LOTE_FILAS), conflicto);
}

function* porLotes<T>(it: Iterable<T>, n: number): Generator<T[]> {
  let lote: T[] = [];
  for (const x of it) {
    lote.push(x);
    if (lote.length >= n) {
      yield lote;
      lote = [];
    }
  }
  if (lote.length) yield lote;
}

/** Entradas de la cola de la copia que el seed ya cubrio (huella = el evento tal como se sembro). */
export interface ManifiestoBaseline {
  version: 1;
  creadoEn: string;
  corte: string;
  items: { tabla: string; fila_id: number; alcance: 'ficha' | 'precios'; huella: string }[];
}

export function armarManifiesto(db: DB, corte: string): ManifiestoBaseline {
  const items: ManifiestoBaseline['items'] = [];
  const cola = db.prepare('SELECT tabla, fila_id, alcance FROM sync_pendiente').all() as { tabla: string; fila_id: number; alcance: 'ficha' | 'precios' }[];
  for (const c of cola) {
    const l = leerEventos(db, c.tabla, c.fila_id, c.alcance);
    if (l.tipo === 'eventos') items.push({ tabla: c.tabla, fila_id: c.fila_id, alcance: c.alcance, huella: huellaEvento(l.eventos) });
  }
  return { version: 1, creadoEn: new Date().toISOString(), corte, items };
}

export interface ResultadoSeed {
  subidas: Record<string, number>;
  segundos: number;
  manifiesto: ManifiestoBaseline;
}

export async function sembrar(db: DB, destino: Destino, meses: number, log: Registro, hoy: Date = new Date()): Promise<ResultadoSeed> {
  const t0 = Date.now();
  const corte = fechaCorte(meses, hoy);
  const p = { corte };
  const subidas: Record<string, number> = {};
  const cuenta = (t: string, n: number) => {
    subidas[t] = (subidas[t] ?? 0) + n;
  };
  // Una sola instantanea de lectura durante toda la siembra (el manifiesto de la cola es de ese mismo instante)
  db.exec('BEGIN');
  try {
    // 1. Referencia y catalogo
    for (const e of CATALOGO) {
      const filas = (db.prepare(e.sql).all() as Fila[]).map((f) => {
        const base = e.transformar ? e.transformar(f) : f;
        return e.conOrigen ? { ...base, origen_terminal: origenDe(f.id) } : base;
      });
      await subir(destino, e.tabla, filas, e.conflicto);
      cuenta(e.tabla, filas.length);
      log(`  ${e.tabla}: ${filas.length}`);
    }

    // 2. Existencias reales (no la suma de 12 meses de kardex)
    const existencias = db.prepare(SQL_EXISTENCIAS).all() as Fila[];
    await subir(destino, 'existencias', existencias, ['producto_id']);
    cuenta('existencias', existencias.length);
    log(`  existencias: ${existencias.length}`);

    // 3. Resumenes diarios de TODO el historial
    const ventas = resumenVentasDia(db);
    await subir(destino, 'resumen_ventas_dia', ventas, ['fecha', 'caja_id', 'serie']);
    cuenta('resumen_ventas_dia', ventas.length);
    const prod = resumenProductoDia(db);
    await subir(destino, 'resumen_producto_dia', prod, ['fecha', 'producto_id']);
    cuenta('resumen_producto_dia', prod.length);
    log(`  resumenes: ${ventas.length} dias-caja, ${prod.length} dias-producto`);

    // 4. Detalle de la ventana
    const turnos = (db.prepare(SQL_TURNOS).all(p) as Fila[]).map((f) => ({
      ...f,
      origen_terminal: origenDe(f.id),
      // Lo inmutable de un turno es su apertura (igual que _aplicar_turno)
      payload_hash: hashPayload({
        caja_id: f.caja_id,
        usuario_apertura_id: f.usuario_apertura_id,
        fondo_inicial_centavos: f.fondo_inicial_centavos,
        abierto_en: f.abierto_en,
      }),
    }));
    await subir(destino, 'turnos_caja', turnos, ['id']);
    cuenta('turnos_caja', turnos.length);
    log(`  turnos_caja: ${turnos.length}`);

    for (const e of PLANAS) {
      let n = 0;
      for (const lote of porLotes(db.prepare(e.sql).iterate(p) as Iterable<Fila>, 2000)) {
        await subir(destino, e.tabla, lote.map((f) => ({ ...f, origen_terminal: origenDe(f.id), payload_hash: hashPayload(f) })), ['id']);
        n += lote.length;
      }
      cuenta(e.tabla, n);
      log(`  ${e.tabla}: ${n}`);
    }

    // Tickets con sus lineas: el hash sale del mismo evento que arma el worker
    const ids = db.prepare(SQL_TICKETS_VENTANA).pluck().all(p) as number[];
    let hechos = 0;
    for (const lote of porLotes(ids, 400)) {
      const tickets: Fila[] = [];
      const detalles: Fila[] = [];
      const impuestos: Fila[] = [];
      const componentes: Fila[] = [];
      const pagos: Fila[] = [];
      for (const id of lote) {
        const l = eventoTicket(db, id);
        if (l.tipo !== 'eventos') continue;
        const ev: EventoSync = l.eventos[0];
        tickets.push({ ...ev.datos, payload_hash: hashPayload({ datos: ev.datos, hijos: ev.hijos }), origen_terminal: origenDe(id) });
        const hijos = ev.hijos as { detalles: (Fila & { impuestos: Fila[]; componentes: Fila[] })[]; pagos: Fila[] };
        for (const d of hijos.detalles) {
          const { impuestos: imp, componentes: comp, ...linea } = d;
          detalles.push(linea);
          impuestos.push(...imp);
          componentes.push(...comp);
        }
        pagos.push(...hijos.pagos);
      }
      await subir(destino, 'tickets', tickets, ['id']);
      await subir(destino, 'ticket_detalles', detalles, ['id']);
      await subir(destino, 'ticket_detalle_impuestos', impuestos, ['ticket_detalle_id', 'impuesto_id']);
      await subir(destino, 'ticket_detalle_componentes', componentes, ['ticket_detalle_id', 'producto_id']);
      await subir(destino, 'ticket_pagos', pagos, ['id']);
      cuenta('tickets', tickets.length);
      cuenta('ticket_detalles', detalles.length);
      cuenta('ticket_detalle_impuestos', impuestos.length);
      cuenta('ticket_detalle_componentes', componentes.length);
      cuenta('ticket_pagos', pagos.length);
      hechos += lote.length;
      log(`  tickets: ${hechos}/${ids.length}`);
    }

    const devs: Fila[] = [];
    const devDet: Fila[] = [];
    for (const id of db.prepare(SQL_DEVOLUCIONES_VENTANA).pluck().all(p) as number[]) {
      const l = eventoDevolucion(db, id);
      if (l.tipo !== 'eventos') continue;
      const ev = l.eventos[0];
      devs.push({ ...ev.datos, payload_hash: hashPayload({ datos: ev.datos, hijos: ev.hijos }), origen_terminal: origenDe(id) });
      devDet.push(...(ev.hijos as { detalles: Fila[] }).detalles);
    }
    await subir(destino, 'devoluciones', devs, ['id']);
    await subir(destino, 'devolucion_detalles', devDet, ['id']);
    cuenta('devoluciones', devs.length);
    cuenta('devolucion_detalles', devDet.length);
    log(`  devoluciones: ${devs.length}`);

    // Kardex: queda con servidor_seq NULL (no genera una ola de eventos para las cajas secundarias)
    let kardex = 0;
    for (const lote of porLotes(db.prepare(SQL_KARDEX).iterate(p) as Iterable<Fila>, 2000)) {
      await subir(
        destino,
        'historial_inventario',
        lote.map((f) => ({ ...f, creado_en_corregido: f.creado_en, origen_terminal: origenDe(f.id), payload_hash: hashPayload(f) })),
        ['id'],
      );
      kardex += lote.length;
      if (kardex % 20000 < 2000) log(`  historial_inventario: ${kardex}`);
    }
    cuenta('historial_inventario', kardex);
    log(`  historial_inventario: ${kardex}`);

    return { subidas, segundos: Math.round((Date.now() - t0) / 1000), manifiesto: armarManifiesto(db, corte) };
  } finally {
    db.exec('ROLLBACK');
  }
}

// ---------------------------------------------------------------------
// Verificacion posterior
// ---------------------------------------------------------------------
export interface Comprobacion {
  concepto: string;
  esperado: number;
  obtenido: number;
  ok: boolean;
}

export interface Verificacion {
  comprobaciones: Comprobacion[];
  ok: boolean;
  uso: UsoEspacio | null;
}

export async function verificar(destino: Destino, plan: Plan): Promise<Verificacion> {
  const c: Comprobacion[] = [];
  const igual = (concepto: string, esperado: number, obtenido: number) => c.push({ concepto, esperado, obtenido, ok: esperado === obtenido });
  const sumas = await destino.sumasResumen();
  const filas = (t: string) => plan.tablas.find((x) => x.tabla === t)?.filas ?? 0;
  igual('Ventas históricas (centavos): suma de resumen_ventas_dia', plan.historico.ventasCentavos, sumas.totalCentavos);
  igual('Tickets cobrados en resumen_ventas_dia', plan.historico.ticketsCerrados, sumas.numTickets);
  igual('Tickets cancelados en resumen_ventas_dia', plan.historico.ticketsCancelados, sumas.numCancelados);
  igual('Devoluciones (centavos) en resumen_ventas_dia', plan.historico.devolucionesCentavos, sumas.devolucionesCentavos);
  igual('Filas de resumen_ventas_dia', filas('resumen_ventas_dia'), sumas.filas);
  igual('productos', filas('productos'), await destino.contar('productos'));
  igual('existencias', filas('existencias'), await destino.contar('existencias'));
  igual('Tickets de la ventana (cerrados + cancelados)', filas('tickets'), await destino.contarTicketsDesde(plan.corte));
  igual('ticket_detalles', filas('ticket_detalles'), await destino.contar('ticket_detalles'));
  igual('historial_inventario', filas('historial_inventario'), await destino.contar('historial_inventario'));
  return { comprobaciones: c, ok: c.every((x) => x.ok), uso: await destino.usoEspacio() };
}
