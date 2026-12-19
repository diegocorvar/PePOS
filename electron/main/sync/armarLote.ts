// =====================================================================
// Arma los lotes de sync_push desde la cola local (`sync_pendiente`) y procesa la respuesta.
//
//  * Lotes de <= 50 eventos (el servidor admite 200: asi un lote cabe en una peticion corta por Wi-Fi lento).
//  * Orden de dependencias (ORDEN_SUBIDA): catalogo antes que productos, productos antes que ventas...
//  * Codigos de barras que cambian de producto: quien SUELTA el codigo sube antes que quien lo TOMA (ver planProductos).
//  * Nunca sube: tickets abiertos, `inventario_actual`, `impresora_*`/`cajon_*` (ver agregados.ts).
//  * Cada entrada lleva una HUELLA (hash del evento enviado). Al confirmar, la entrada solo se borra si la fila
//    sigue igual: una edicion hecha mientras el lote viajaba deja la entrada en la cola para el siguiente envio.
//  * ok / duplicado_ok  -> sale de la cola (si no cambio en vuelo).
//    conflicto          -> se anota en sync_conflictos local y sale de la cola.
//    error              -> se queda en la cola, se anota y se pausa; `id_duplicado_hash_distinto` es critico.
// =====================================================================
import type Database from 'better-sqlite3';
import { huellaEvento } from './hashPayload';
import { leerEventos, ORDEN_SUBIDA, type EventoSync } from './agregados';

type DB = Database.Database;

export const TAMANO_LOTE = 50;
/** Un lote (aunque quepa por conteo) no debe crecer sin limite: una venta enorme viaja sola */
const MAX_BYTES_LOTE = 900_000;

export interface ItemLote {
  tabla: string;
  filaId: number;
  alcance: 'ficha' | 'precios';
  eventos: EventoSync[];
  /** Posicion del primer evento del item dentro del lote */
  desde: number;
  huella: string;
}

export interface LoteArmado {
  items: ItemLote[];
  eventos: EventoSync[];
}

export interface OpcionesArmado {
  limite?: number;
  /** Entradas pausadas por un error previo (`tabla:fila`): se saltan hasta que termine su pausa */
  pausadas?: ReadonlySet<string>;
}

export const claveItem = (tabla: string, filaId: number) => `${tabla}:${filaId}`;

type EntradaCola = { fila_id: number; alcance: 'ficha' | 'precios' };

/**
 * Orden de subida de `productos`. El servidor exige que un codigo vigente sea unico y «el primero gana»: si el alta
 * de un codigo llegara antes que su baja, el servidor la desactivaria y el codigo se perderia en ambos productos.
 * `antes` = por cada producto, los que sueltan (lapida) un codigo que el toma; se recorren en profundidad para que
 * suban primero. Un intercambio (ciclo) no tiene orden posible: `retener` lista los codigos que ese producto aun no
 * puede mandar; viaja sin ellos (asi libera los suyos) y, como la fila sigue distinta a lo enviado, vuelve a subir
 * completo en el siguiente lote.
 */
function planProductos(db: DB): { orden: EntradaCola[]; antes: Map<number, Set<number>>; retener: Map<number, Set<string>> } {
  const filas = db.prepare("SELECT fila_id, alcance FROM sync_pendiente WHERE tabla = 'productos' ORDER BY fila_id").all() as EntradaCola[];
  const pares = db
    .prepare(
      `SELECT l.producto_id AS suelta, t.producto_id AS toma, t.codigo_barras AS codigo
       FROM sync_pendiente b
       CROSS JOIN producto_codigos l ON l.producto_id = b.fila_id AND l.eliminado = 1
       CROSS JOIN producto_codigos t ON t.codigo_barras = l.codigo_barras AND t.eliminado = 0 AND t.producto_id <> l.producto_id
       CROSS JOIN sync_pendiente a ON a.tabla = 'productos' AND a.fila_id = t.producto_id AND a.alcance = 'ficha'
       WHERE b.tabla = 'productos' AND b.alcance = 'ficha'`,
    )
    .all() as { suelta: number; toma: number; codigo: string }[];
  const antes = new Map<number, Set<number>>();
  for (const p of pares) antes.set(p.toma, (antes.get(p.toma) ?? new Set()).add(p.suelta));

  const porId = new Map(filas.map((f) => [f.fila_id, f]));
  const visitados = new Set<number>();
  const orden: EntradaCola[] = [];
  const visitar = (id: number) => {
    const f = porId.get(id);
    if (!f || visitados.has(id)) return;
    visitados.add(id);
    for (const previo of antes.get(id) ?? []) visitar(previo);
    orden.push(f);
  };
  for (const f of filas) visitar(f.fila_id);

  const posicion = new Map(orden.map((f, i) => [f.fila_id, i]));
  const retener = new Map<number, Set<string>>();
  for (const p of pares) {
    if (posicion.get(p.suelta)! > posicion.get(p.toma)!) retener.set(p.toma, (retener.get(p.toma) ?? new Set()).add(p.codigo));
  }
  return { orden, antes, retener };
}

/** El mismo evento de ficha sin los codigos vigentes que otro producto aun no suelta */
function sinCodigos(eventos: EventoSync[], codigos: ReadonlySet<string>): EventoSync[] {
  return eventos.map((e) => {
    const lista = e.hijos?.codigos as { codigo_barras: string; eliminado: number }[] | undefined;
    if (!lista) return e;
    return { ...e, hijos: { ...e.hijos, codigos: lista.filter((c) => c.eliminado !== 0 || !codigos.has(c.codigo_barras)) } };
  });
}

/** Cuantas entradas hay en la cola */
export function contarPendientes(db: DB): number {
  return db.prepare('SELECT COUNT(*) FROM sync_pendiente').pluck().get() as number;
}

/**
 * Siguiente lote de la cola. Las entradas que ya no tienen nada que subir (fila borrada, borrador, clave local)
 * se quitan de la cola en el acto. Devuelve items vacios si no hay nada por mandar.
 */
export function armarLote(db: DB, opciones: OpcionesArmado = {}): LoteArmado {
  const limite = opciones.limite ?? TAMANO_LOTE;
  const pausadas = opciones.pausadas ?? new Set<string>();
  const items: ItemLote[] = [];
  const eventos: EventoSync[] = [];
  let bytes = 0;

  const quitar = db.prepare('DELETE FROM sync_pendiente WHERE tabla = ? AND fila_id = ? AND alcance = ?');
  const listar = db.prepare('SELECT fila_id, alcance FROM sync_pendiente WHERE tabla = ? ORDER BY fila_id LIMIT ?');
  /** Productos que no pueden subir todavia porque quien debe soltar su codigo esta en pausa por un error */
  const retenidos = new Set<number>();
  /** Productos que ya van completos en este lote */
  const enLote = new Set<number>();
  /**
   * Cajas con un turno en pausa: sus turnos POSTERIORES no suben. Asi el cierre de un turno (UPDATE) siempre llega
   * antes que la apertura del siguiente (INSERT) de la misma caja, aunque el cierre falle y quede en pausa; la nube y
   * las demas cajas nunca ven dos turnos abiertos de una caja (uq_turno_abierto_por_caja, `pull_choque_local`).
   */
  const cajasEnPausa = new Set<number>();
  const cajaDeTurno = db.prepare('SELECT caja_id FROM turnos_caja WHERE id = ?').pluck();
  for (const tabla of ORDEN_SUBIDA) {
    if (eventos.length >= limite) break;
    const plan = tabla === 'productos' ? planProductos(db) : null;
    const filas = plan ? plan.orden : (listar.all(tabla, limite + pausadas.size + 1) as EntradaCola[]);
    for (const f of filas) {
      if (eventos.length >= limite) break;
      if (tabla === 'turnos_caja') {
        const caja = cajaDeTurno.get(f.fila_id) as number | undefined;
        if (caja !== undefined && cajasEnPausa.has(caja)) continue;
        if (caja !== undefined && pausadas.has(claveItem(tabla, f.fila_id))) {
          cajasEnPausa.add(caja);
          continue;
        }
      }
      const previos = plan ? [...(plan.antes.get(f.fila_id) ?? [])] : [];
      if (pausadas.has(claveItem(tabla, f.fila_id)) || previos.some((id) => pausadas.has(claveItem(tabla, id)) || retenidos.has(id))) {
        if (plan) retenidos.add(f.fila_id);
        continue;
      }
      // Quien toma un codigo no viaja en el mismo lote que quien lo suelta: si la baja fallara, el alta no debe llegar
      if (previos.some((id) => enLote.has(id))) return { items, eventos };
      const lectura = leerEventos(db, tabla, f.fila_id, f.alcance);
      if (lectura.tipo === 'omitir') {
        quitar.run(tabla, f.fila_id, f.alcance);
        continue;
      }
      const retener = plan?.retener.get(f.fila_id);
      const propios = retener ? sinCodigos(lectura.eventos, retener) : lectura.eventos;
      const tamano = JSON.stringify(propios).length;
      if (items.length > 0 && (eventos.length + propios.length > limite || bytes + tamano > MAX_BYTES_LOTE)) {
        return { items, eventos };
      }
      items.push({ tabla, filaId: f.fila_id, alcance: f.alcance, eventos: propios, desde: eventos.length, huella: huellaEvento(propios) });
      eventos.push(...propios);
      bytes += tamano;
      if (plan && !retener) enLote.add(f.fila_id);
    }
  }
  return { items, eventos };
}

// ---------------------------------------------------------------------
// Respuesta de sync_push
// ---------------------------------------------------------------------
export interface ResultadoEvento {
  indice: number;
  tabla?: string;
  id?: number | string;
  resultado: 'ok' | 'duplicado_ok' | 'conflicto' | 'error';
  codigo?: string;
  detalle?: string;
  alias_id?: number;
  aviso?: string;
}

export interface ErrorItem {
  tabla: string;
  filaId: number;
  codigo: string;
  detalle: string;
  critico: boolean;
}

export interface BalanceLote {
  enviados: number;
  confirmados: number;
  /** Entradas que cambiaron mientras el lote viajaba: siguen en la cola */
  cambiadasEnVuelo: number;
  conflictos: number;
  errores: ErrorItem[];
}

/** Errores del servidor que significan «este id ya existe con otro contenido»: detienen toda la sincronizacion. */
export const CODIGOS_CRITICOS: ReadonlySet<string> = new Set(['id_duplicado_hash_distinto']);

function registrarConflictoLocal(db: DB, tabla: string, filaId: number, tipo: string, detalle: string): void {
  const ya = db
    .prepare('SELECT 1 FROM sync_conflictos WHERE tabla = ? AND fila_id = ? AND tipo = ? AND detalle = ? AND resuelto = 0')
    .pluck()
    .get(tabla, filaId, tipo, detalle);
  if (ya) return;
  db.prepare('INSERT INTO sync_conflictos (tabla, fila_id, tipo, detalle) VALUES (?, ?, ?, ?)').run(tabla, filaId, tipo, detalle);
}

/**
 * Aplica el resultado de un lote ya enviado a la cola local. Todo en una sola transaccion sincrona: ninguna
 * edicion puede colarse entre la comprobacion «la fila sigue igual» y el borrado.
 */
export function aplicarResultados(db: DB, lote: LoteArmado, resultados: ResultadoEvento[]): BalanceLote {
  const balance: BalanceLote = { enviados: lote.items.length, confirmados: 0, cambiadasEnVuelo: 0, conflictos: 0, errores: [] };
  const porIndice = new Map(resultados.map((r) => [r.indice, r]));

  const aplicar = db.transaction(() => {
    for (const item of lote.items) {
      const propios = item.eventos.map((_e, i) => porIndice.get(item.desde + i));
      // Sin respuesta para algun evento: se queda en la cola (no se asume nada)
      if (propios.some((r) => !r)) {
        balance.errores.push({ tabla: item.tabla, filaId: item.filaId, codigo: 'sin_respuesta', detalle: 'El servidor no respondio por este registro', critico: false });
        continue;
      }
      const rs = propios as ResultadoEvento[];
      const error = rs.find((r) => r.resultado === 'error');
      if (error) {
        const codigo = error.codigo ?? 'error';
        const detalle = error.detalle ?? 'El servidor rechazo el registro';
        balance.errores.push({ tabla: item.tabla, filaId: item.filaId, codigo, detalle, critico: CODIGOS_CRITICOS.has(codigo) });
        registrarConflictoLocal(db, item.tabla, item.filaId, `error:${codigo}`, detalle);
        continue; // NO se borra: nunca se descarta una venta en silencio
      }
      for (const c of rs.filter((r) => r.resultado === 'conflicto')) {
        balance.conflictos++;
        const extra = c.alias_id !== undefined ? ` (usar el id ${c.alias_id})` : '';
        registrarConflictoLocal(db, item.tabla, item.filaId, c.codigo ?? 'conflicto', `${c.detalle ?? 'Conflicto al sincronizar'}${extra}`);
      }
      // ¿La fila cambio mientras viajaba? Entonces la entrada se queda para el siguiente envio
      const actual = db.prepare('SELECT alcance FROM sync_pendiente WHERE tabla = ? AND fila_id = ?').get(item.tabla, item.filaId) as
        | { alcance: 'ficha' | 'precios' }
        | undefined;
      if (!actual) {
        balance.confirmados++;
        continue;
      }
      const ahora = leerEventos(db, item.tabla, item.filaId, actual.alcance);
      const igual = actual.alcance === item.alcance && ahora.tipo === 'eventos' && huellaEvento(ahora.eventos) === item.huella;
      if (!igual) {
        balance.cambiadasEnVuelo++;
        continue;
      }
      db.prepare('DELETE FROM sync_pendiente WHERE tabla = ? AND fila_id = ? AND alcance = ?').run(item.tabla, item.filaId, item.alcance);
      balance.confirmados++;
    }
  });
  aplicar();
  return balance;
}
