// Fase 4: sync_pull bidireccional entre dos cajas reales (dos bases SQLite) y un Postgres real en WASM (PGlite con las
// migraciones de supabase/). Cubre: anti-eco, rollback atomico, paginacion, convergencia de existencias, ediciones
// locales en vuelo, recuperacion tras un respaldo viejo, exclusiones, turnos simultaneos, preparar-caja y carrito.
process.env.TZ = 'America/Mexico_City';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { closeDatabase, getDb } from '../electron/db/connection';
import { identidadActual } from '../electron/db/identidad';
import { rotarEpocaEnArchivo } from '../electron/db/epoca';
import { abrirTurno, turnoAbierto, resumenTurno } from '../electron/db/repositories/turnos';
import { agregarPorCodigo, cobrarTicket, nuevoTicket, obtenerTicket } from '../electron/db/repositories/tickets';
import { registrarDevolucion } from '../electron/db/repositories/devoluciones';
import { autenticar, permisosDe } from '../electron/db/repositories/usuarios';
import { ajustarInventario, cambiarPrecios, guardarProducto, obtenerProducto, registrarEntradaCompra } from '../electron/db/repositories/productos';
import type { ProductoGuardarInput } from '../src/types/pos';
import { guardarCliente, obtenerCliente } from '../electron/db/repositories/clientes';
import { cargarIdentidadTerminal, rutaTerminal } from '../electron/main/terminal';
import { cerrarSesion, iniciarSesion } from '../electron/main/session';
import type { ConfigSync } from '../electron/main/configSync';
import { SesionSync, type AlmacenSesion } from '../electron/main/sync/authSync';
import type { TokensAuth } from '../electron/main/sync/clienteSupabase';
import { contarPendientes } from '../electron/main/sync/armarLote';
import { leerEventos } from '../electron/main/sync/agregados';
import { aplicarPagina, cursorLocal, ErrorAplicarPagina, existenciaConPendientes, type PaginaPull } from '../electron/main/sync/aplicarPull';
import { MotorSync, PAGINA_PULL } from '../electron/main/sync/motor';
import { adelantarContadores, contadorLocal, folioMaximo } from '../electron/main/sync/recuperacion';
import { prepararCaja } from '../scripts/lib/prepararCaja';
import { avisoPreciosCambiados } from '../src/utils/avisosSync';
import { abrir, baseNueva, cerrarYBorrar } from './ayudas';
import { Pg, ServidorSimulado } from './ayudasPg';

const CODIGO_BOLILLO = '2000000000039'; // producto 3
const PRODUCTO_BOLILLO = 3;
const PRODUCTO_PRECIO = 5;
const PRODUCTO_ENTRADA = 8;

interface Caja {
  nombre: string;
  terminalId: number;
  cajaId: number;
  serie: string;
  correo: string;
  carpeta: string;
  ruta: string;
  userData: string;
  almacen: AlmacenSesion & { contenido: TokensAuth | null };
  sesion: SesionSync;
  motor: MotorSync;
  cfg: ConfigSync;
  usuarioId: number;
}

interface Multi {
  carpeta: string;
  pg: Pg;
  srv: ServidorSimulado;
  reloj: { ms: number };
  A: Caja;
  B: Caja;
  activa: Caja | null;
  eventos: { categorias: string[]; precios: number[] }[];
  activar(c: Caja): Caja;
  ctx(c: Caja): { turnoId: number; usuarioId: number };
  ciclo(c: Caja): Promise<void>;
  cerrar(): Promise<void>;
}

function almacenEnMemoria(): AlmacenSesion & { contenido: TokensAuth | null } {
  const a = {
    contenido: null as TokensAuth | null,
    leer: () => a.contenido,
    guardar: (t: TokensAuth) => {
      a.contenido = t;
    },
    borrar: () => {
      a.contenido = null;
    },
  };
  return a;
}

function escribirTerminal(userData: string, t: { terminal_id: number; caja_id: number; serie: string; entorno?: string }): void {
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(rutaTerminal(userData), JSON.stringify(t));
}

/** Dos cajas: A (terminal 0, serie A, caja 1) y B (terminal 1, serie B, caja 2, preparada con sync:preparar-caja), un solo Postgres. */
async function montarMulti(): Promise<Multi> {
  const { carpeta, ruta } = baseNueva(true);
  const userDataA = path.join(carpeta, 'A');
  escribirTerminal(userDataA, { terminal_id: 0, caja_id: 1, serie: 'A' });
  cargarIdentidadTerminal(userDataA);
  const u = autenticar('admin', 'admin123');
  iniciarSesion(u, permisosDe(u.id));
  if (!turnoAbierto(1)) abrirTurno(1, u.id, 0);
  getDb().prepare('UPDATE productos SET inventario_actual = 23 WHERE id = ?').run(PRODUCTO_BOLILLO);
  getDb().prepare('UPDATE productos SET inventario_actual = 10 WHERE id = ?').run(PRODUCTO_ENTRADA);
  getDb().exec('DELETE FROM sync_pendiente');
  cerrarSesion();
  closeDatabase();

  const destinoB = path.join(carpeta, 'B');
  const prep = prepararCaja({ origen: ruta, destinoDir: destinoB, terminalId: 1, serie: 'B', entorno: 'staging' });
  assert.equal(prep.cajaId, 2);

  const pg = await Pg.crear();
  const reloj = { ms: Date.now() };
  const srv = new ServidorSimulado(pg, {
    'caja0@ejemplo.mx': { password: 'clave-buena', terminalId: 0 },
    'caja1@ejemplo.mx': { password: 'clave-buena', terminalId: 1 },
  });
  srv.ahoraMs = () => reloj.ms;
  srv.ahoraServidorMs = () => reloj.ms;
  const eventos: Multi['eventos'] = [];

  const armar = (nombre: string, terminalId: number, cajaId: number, serie: string, correo: string, rutaBd: string, userData: string): Caja => {
    const cfg: ConfigSync = { habilitado: true, entorno: 'staging', url: srv.url, publishable_key: 'p'.repeat(40), correo };
    const almacen = almacenEnMemoria();
    const sesion = new SesionSync({ config: () => cfg, almacen, terminalLocal: () => identidadActual()?.terminalId ?? null, fetchFn: srv.fetch as typeof fetch, ahoraMs: () => reloj.ms });
    const motor = new MotorSync({
      db: getDb,
      config: () => cfg,
      sesion: () => sesion,
      identidad: identidadActual,
      fetchFn: srv.fetch as typeof fetch,
      ahoraMs: () => reloj.ms,
      aleatorio: () => 0.5,
      alActualizarDatos: (i) => eventos.push({ categorias: i.categorias, precios: i.productosConPrecioNuevo }),
    });
    return { nombre, terminalId, cajaId, serie, correo, carpeta, ruta: rutaBd, userData, almacen, sesion, motor, cfg, usuarioId: 0 };
  };
  const A = armar('A', 0, 1, 'A', 'caja0@ejemplo.mx', ruta, userDataA);
  const B = armar('B', 1, 2, 'B', 'caja1@ejemplo.mx', prep.rutaBd, destinoB);

  const m: Multi = {
    carpeta, pg, srv, reloj, A, B, activa: null, eventos,
    activar(c) {
      if (m.activa === c) return c;
      if (m.activa) {
        cerrarSesion();
        closeDatabase();
      }
      abrir(c.ruta);
      const e = cargarIdentidadTerminal(c.userData);
      assert.equal(e.error, null, `identidad de ${c.nombre}`);
      const usuario = autenticar('admin', 'admin123');
      iniciarSesion(usuario, permisosDe(usuario.id));
      c.usuarioId = usuario.id;
      m.activa = c;
      return c;
    },
    ctx(c) {
      m.activar(c);
      const t = turnoAbierto(c.cajaId) ?? abrirTurno(c.cajaId, c.usuarioId, 500_000);
      return { turnoId: t.id, usuarioId: c.usuarioId };
    },
    async ciclo(c) {
      m.activar(c);
      await c.motor.ciclo(true);
    },
    async cerrar() {
      A.motor.detener();
      B.motor.detener();
      cerrarSesion();
      await pg.cerrar();
      cerrarYBorrar(carpeta);
    },
  };

  // Estado base de la nube (como la dejaria la carga inicial): productos, clientes y existencias
  m.activar(A);
  for (const id of [PRODUCTO_BOLILLO, PRODUCTO_PRECIO, PRODUCTO_ENTRADA]) {
    const l = leerEventos(getDb(), 'productos', id, 'ficha');
    if (l.tipo === 'eventos') await pg.rpc('servicio', 'sync_push', { p_lote: { terminal_origen: 0, eventos: l.eventos } });
  }
  await pg.db.query('insert into existencias (producto_id, cantidad) values ($1, 23), ($2, 10) on conflict do nothing', [PRODUCTO_BOLILLO, PRODUCTO_ENTRADA]);
  await A.sesion.iniciar(A.correo, 'clave-buena');
  m.activar(B);
  await B.sesion.iniciar(B.correo, 'clave-buena');
  return m;
}

function vender(codigo: string, ctx: { turnoId: number; usuarioId: number }, cantidad = 1) {
  const r = agregarPorCodigo(null, codigo, cantidad, ctx);
  assert.equal(r.tipo, 'agregado');
  if (r.tipo !== 'agregado') throw new Error('no se agrego');
  const total = obtenerTicket(r.ticket.id).totales.totalCentavos;
  return cobrarTicket({ ticketId: r.ticket.id, pagos: [{ metodo: 'efectivo', montoCentavos: total, recibidoCentavos: total }], clienteId: null }, ctx);
}

const existencia = (id: number): number => getDb().prepare('SELECT inventario_actual FROM productos WHERE id = ?').pluck().get(id) as number;
const pendientes = (): number => contarPendientes(getDb());
const nube = async (m: Multi, id: number): Promise<number> => (await m.pg.uno<number | null>('select cantidad::float from existencias where producto_id = $1', [id])) ?? Number.NaN;

/** Pagina de sync_pull tal como la entregaria la nube a la terminal 0, sin pasar por el motor. */
async function paginaNube(m: Multi, desde: number, propios = false): Promise<PaginaPull> {
  const r = await m.pg.rpc('t0', 'sync_pull', { p_desde_seq: desde, p_limite: 500, p_incluir_propios: propios });
  assert.equal(r.error, null);
  return r.datos as PaginaPull;
}

function fila(tabla: string, id: number, fila: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return { servidor_seq: 1, tabla, id, origen_terminal: 1, modificado_servidor: false, fila: { id, ...fila }, ...extra };
}

// ---------------------------------------------------------------------
// Escenario 1: A -> B, anti-eco y turnos simultaneos
// ---------------------------------------------------------------------
test('A vende, B baja: el ticket A-n aparece en B, el stock baja, nada se re-encola y cada caja conserva su turno', async () => {
  const m = await montarMulti();
  try {
    const ctxA = m.ctx(m.A);
    const t = vender(CODIGO_BOLILLO, ctxA, 2);
    assert.equal(existencia(PRODUCTO_BOLILLO), 21);
    const folioA = folioMaximo(getDb(), 'A');
    const idTicket = (getDb().prepare("SELECT id FROM tickets WHERE estado = 'cerrado' AND serie = 'A' AND folio = ?").pluck().get(folioA)) as number;
    assert.ok(idTicket && t);
    await m.ciclo(m.A);
    assert.equal(pendientes(), 0);
    assert.equal(await nube(m, PRODUCTO_BOLILLO), 21);

    // B abre SU turno mientras el de A sigue abierto, y baja
    const ctxB = m.ctx(m.B);
    assert.notEqual(ctxB.turnoId, ctxA.turnoId);
    await m.ciclo(m.B);
    const db = getDb();
    assert.equal(db.prepare("SELECT COUNT(*) FROM tickets WHERE id = ? AND serie = 'A' AND estado = 'cerrado'").pluck().get(idTicket), 1, 'el ticket A llego a B');
    assert.equal(db.prepare('SELECT COUNT(*) FROM ticket_detalles WHERE ticket_id = ?').pluck().get(idTicket), 1);
    assert.equal(db.prepare('SELECT COUNT(*) FROM ticket_pagos WHERE ticket_id = ?').pluck().get(idTicket), 1);
    assert.equal(existencia(PRODUCTO_BOLILLO), 21, 'el stock de B bajo en 2');
    // Anti-eco: lo bajado NO se encolo; solo queda la apertura del turno de B (se subio en su ciclo)
    assert.equal(pendientes(), 0, 'nada de lo bajado volvio a la cola');
    assert.equal(db.prepare('SELECT aplicando FROM sync_estado').pluck().get(), 0);
    assert.ok(cursorLocal(db) > 0);
    // El turno de A llego a B como fila ajena y no estorba al turno propio
    assert.equal(db.prepare('SELECT COUNT(*) FROM turnos_caja WHERE caja_id = 1 AND estado = ?').pluck().get('abierto'), 1);
    assert.equal(turnoAbierto(2)?.id, ctxB.turnoId);
    // Mensaje a las pantallas
    assert.ok(m.eventos.some((e) => e.categorias.includes('tickets')) && m.eventos.some((e) => e.categorias.includes('existencias')));
    assert.match(m.B.motor.estado().resumen?.texto ?? '', /Recibidos: [1-9]/);
  } finally {
    await m.cerrar();
  }
});

test('B -> A: entrada rapida, cambio de precio y venta de B llegan a A sin tocar el turno abierto de A; los cortes no se mezclan', async () => {
  const m = await montarMulti();
  try {
    const ctxA = m.ctx(m.A);
    vender(CODIGO_BOLILLO, ctxA, 1);
    const cierreAntes = resumenTurno(ctxA.turnoId);
    await m.ciclo(m.A);

    const ctxB = m.ctx(m.B);
    registrarEntradaCompra(PRODUCTO_ENTRADA, 10, null, 'compra', ctxB.usuarioId);
    cambiarPrecios(PRODUCTO_PRECIO, 1500, 2100);
    vender(CODIGO_BOLILLO, ctxB, 1);
    await m.ciclo(m.B);
    assert.equal(pendientes(), 0);
    assert.equal(await nube(m, PRODUCTO_ENTRADA), 20);

    m.eventos.length = 0;
    await m.ciclo(m.A);
    const db = getDb();
    assert.equal(existencia(PRODUCTO_ENTRADA), 20, 'la entrada de B llego exacta');
    assert.equal(existencia(PRODUCTO_BOLILLO), 21, '23 - 1 (A) - 1 (B)');
    assert.equal(db.prepare('SELECT precio_venta_centavos FROM productos WHERE id = ?').pluck().get(PRODUCTO_PRECIO), 2100);
    assert.equal(db.prepare("SELECT COUNT(*) FROM tickets WHERE serie = 'B' AND estado = 'cerrado'").pluck().get(), 1);
    assert.equal(pendientes(), 0);
    // El turno de A sigue siendo el suyo y su corte no incluye lo de B
    assert.equal(turnoAbierto(1)?.id, ctxA.turnoId);
    assert.equal(resumenTurno(ctxA.turnoId).ventasEfectivoCentavos, cierreAntes.ventasEfectivoCentavos);
    assert.equal(db.prepare("SELECT COUNT(*) FROM turnos_caja WHERE caja_id = 2").pluck().get(), 1, 'turno de B presente como fila ajena');
    assert.ok(m.eventos.some((e) => e.precios.includes(PRODUCTO_PRECIO)), 'se aviso el cambio de precio');
  } finally {
    await m.cerrar();
  }
});

// ---------------------------------------------------------------------
// Anti-eco y rollback atomico (sin motor: se aplica la pagina a mano)
// ---------------------------------------------------------------------
test('rollback atomico: una fila mala a mitad de la pagina revierte TODO, el cursor no avanza y el flag queda en 0', async () => {
  const m = await montarMulti();
  try {
    m.activar(m.A);
    const db = getDb();
    const antes = cursorLocal(db);
    const cuenta = (db.prepare('SELECT COUNT(*) FROM clientes').pluck().get() as number);
    const pagina: PaginaPull = {
      ultimo_seq: antes + 5,
      hay_mas: false,
      cambios: [
        fila('clientes', 2 ** 40 + 1, { nombre: 'Cliente valido', limite_credito_centavos: 0, saldo_inicial_centavos: 0, activo: true }, { servidor_seq: antes + 1 }),
        // CHECK de tickets: cerrado exige folio y cerrado_en -> falla
        fila(
          'tickets',
          2 ** 40 + 7,
          { serie: 'B', folio: null, turno_id: 1, cajero_id: 1, estado: 'cerrado', creado_en: '2026-12-17T10:00:00' },
          { servidor_seq: antes + 2, hijos: { detalles: [], pagos: [] } },
        ),
      ],
    };
    assert.throws(() => aplicarPagina(db, pagina, { terminalId: 0 }), (e: unknown) => e instanceof ErrorAplicarPagina && /tickets/.test((e as Error).message));
    assert.equal(cursorLocal(db), antes, 'el cursor no se movio');
    assert.equal(db.prepare('SELECT COUNT(*) FROM clientes').pluck().get(), cuenta, 'el cliente valido de la misma pagina tambien se revirtio');
    assert.equal(db.prepare('SELECT aplicando FROM sync_estado').pluck().get(), 0);
    assert.equal(pendientes(), 0);
    assert.equal(db.pragma('foreign_keys', { simple: true }), 1, 'las claves foraneas se vuelven a encender');
  } finally {
    await m.cerrar();
  }
});

test('el motor avisa de forma visible cuando una pagina falla, no avanza el cursor y se recupera sola al reintentar', async () => {
  const m = await montarMulti();
  try {
    // A vende y sube; B baja con una respuesta corrompida
    const ctxA = m.ctx(m.A);
    vender(CODIGO_BOLILLO, ctxA, 1);
    await m.ciclo(m.A);
    m.ctx(m.B);
    let corromper = true;
    const original = m.srv.fetch;
    const envuelto = (async (u: string | URL | Request, init?: RequestInit) => {
      const r = await original(u, init);
      if (corromper && String(u).endsWith('sync_pull')) {
        const j = (await r.json()) as { cambios: { tabla: string; fila: Record<string, unknown> }[] };
        for (const c of j.cambios) if (c.tabla === 'tickets') c.fila.estado = 'abierto'; // un ticket bajado nunca debe ser abierto
        return new Response(JSON.stringify(j), { status: 200, headers: r.headers });
      }
      return r;
    }) as typeof fetch;
    const cfg = m.B.cfg;
    const motor = new MotorSync({
      db: getDb, config: () => cfg, sesion: () => m.B.sesion, identidad: identidadActual,
      fetchFn: envuelto, ahoraMs: () => m.reloj.ms, aleatorio: () => 0.5,
    });
    const cursor = cursorLocal(getDb());
    await motor.ciclo(true);
    assert.equal(motor.faseActual, 'error');
    assert.match(motor.estado().mensaje ?? '', /No se pudo aplicar/);
    assert.equal(cursorLocal(getDb()), cursor, 'el cursor se quedo');
    assert.ok(motor.estado().conflictos.some((c) => c.tipo === 'error:pull_pagina'), 'queda un error visible');
    assert.ok(motor.estado().proximoIntentoEnSeg !== null && motor.estado().proximoIntentoEnSeg! >= 5, 'hay espera (backoff), no un bucle');
    // Reintento manual con la respuesta buena
    corromper = false;
    await motor.sincronizarAhora();
    assert.equal(motor.faseActual, 'al_dia');
    assert.ok(cursorLocal(getDb()) > cursor);
    assert.equal(motor.estado().errores, 0, 'el aviso de error se cerro al aplicar bien');
  } finally {
    await m.cerrar();
  }
});

// ---------------------------------------------------------------------
// Paginacion
// ---------------------------------------------------------------------
test('paginacion: mas de una pagina avanza el cursor exacto, sin duplicados ni saltos', async () => {
  const m = await montarMulti();
  try {
    const total = PAGINA_PULL * 2 + 37;
    // total ajustes del negocio publicados por la caja 1 (en lotes de 200)
    for (let desde = 0; desde < total; desde += 200) {
      const eventos = [];
      for (let i = desde; i < Math.min(total, desde + 200); i++) eventos.push({ tabla: 'ajustes', clave: `negocio_prueba_${i}`, datos: { clave: `negocio_prueba_${i}`, valor: `v${i}` } });
      const r = await m.pg.rpc('t1', 'sync_push', { p_lote: { eventos } });
      assert.equal(r.error, null);
    }
    const ultimoNube = await m.pg.uno<number>('select max(servidor_seq) from sync_log');
    m.activar(m.A);
    const antes = m.srv.llamadas.length;
    await m.ciclo(m.A);
    const pulls = m.srv.llamadas.slice(antes).filter((l) => l.ruta.endsWith('sync_pull')).map((l) => (l.cuerpo as { p_desde_seq: number; p_limite: number }));
    assert.ok(pulls.length >= 3, `se esperaban >= 3 paginas y hubo ${pulls.length}`);
    assert.ok(pulls.every((p) => p.p_limite === PAGINA_PULL));
    for (let i = 1; i < pulls.length; i++) assert.ok(pulls[i].p_desde_seq > pulls[i - 1].p_desde_seq, 'el cursor siempre avanza');
    const db = getDb();
    assert.equal(db.prepare("SELECT COUNT(*) FROM ajustes WHERE clave LIKE 'negocio_prueba_%'").pluck().get(), total);
    assert.equal(db.prepare("SELECT COUNT(DISTINCT clave) FROM ajustes WHERE clave LIKE 'negocio_prueba_%'").pluck().get(), total);
    assert.equal(cursorLocal(db), ultimoNube);
    // Repetir no baja nada
    const n = m.srv.llamadas.length;
    await m.ciclo(m.A);
    assert.equal(cursorLocal(db), ultimoNube);
    assert.equal(m.srv.llamadas.slice(n).filter((l) => l.ruta.endsWith('sync_pull')).length, 1);
  } finally {
    await m.cerrar();
  }
});

// ---------------------------------------------------------------------
// Existencias: convergencia exacta
// ---------------------------------------------------------------------
test('stock concurrente offline: A vende 2 (23->21 en cola), llega la venta de B de 3 por sync_pull -> A queda en 18; al subir ambas coinciden en 18', async () => {
  const m = await montarMulti();
  try {
    const ctxA = m.ctx(m.A);
    // B vende 3 y sube
    const ctxB = m.ctx(m.B);
    vender(CODIGO_BOLILLO, ctxB, 3);
    await m.ciclo(m.B);
    assert.equal(await nube(m, PRODUCTO_BOLILLO), 20);

    // A, sin red hasta ahora, vendio 2
    m.activar(m.A);
    vender(CODIGO_BOLILLO, ctxA, 2);
    assert.equal(existencia(PRODUCTO_BOLILLO), 21);
    assert.ok(pendientes() > 0);
    // Llega SOLO la bajada (sin haber subido): no pisa con 20 ni se queda en 21
    const pagina = await paginaNube(m, cursorLocal(getDb()));
    assert.ok(pagina.cambios!.some((c) => c.tabla === 'existencias'));
    aplicarPagina(getDb(), pagina, { terminalId: 0 });
    assert.equal(existencia(PRODUCTO_BOLILLO), 18, 'nube (20) + venta propia sin subir (-2)');
    assert.ok(pendientes() > 0, 'la venta propia sigue en la cola');

    // Subida y convergencia
    await m.ciclo(m.A);
    assert.equal(await nube(m, PRODUCTO_BOLILLO), 18);
    assert.equal(existencia(PRODUCTO_BOLILLO), 18);
    await m.ciclo(m.B);
    assert.equal(existencia(PRODUCTO_BOLILLO), 18);
    await m.ciclo(m.A);
    assert.equal(existencia(PRODUCTO_BOLILLO), 18);
    // El kardex de A tiene la venta de B una sola vez (sin sumarla a mano)
    m.activar(m.A);
    assert.equal(getDb().prepare("SELECT COUNT(*) FROM historial_inventario WHERE producto_id = ? AND tipo_movimiento = 'venta'").pluck().get(PRODUCTO_BOLILLO), 2);
  } finally {
    await m.cerrar();
  }
});

test('offline simultaneo (mismo producto): A vende 2 y B vende 3 sin red; al reconectar ambas convergen en -5 y existen ambos tickets en A, B y la nube', async () => {
  const m = await montarMulti();
  try {
    const ctxA = m.ctx(m.A);
    vender(CODIGO_BOLILLO, ctxA, 2);
    const ctxB = m.ctx(m.B);
    vender(CODIGO_BOLILLO, ctxB, 3);
    assert.equal(existencia(PRODUCTO_BOLILLO), 20);
    // Reconectan en cualquier orden y se estabilizan
    await m.ciclo(m.B);
    await m.ciclo(m.A);
    await m.ciclo(m.B);
    await m.ciclo(m.A);
    assert.equal(await nube(m, PRODUCTO_BOLILLO), 18);
    for (const c of [m.A, m.B]) {
      m.activar(c);
      assert.equal(existencia(PRODUCTO_BOLILLO), 18, `existencia en ${c.nombre}`);
      assert.equal(getDb().prepare("SELECT COUNT(*) FROM tickets WHERE estado = 'cerrado' AND serie IN ('A','B') AND creado_en >= date('now','-1 day','localtime')").pluck().get(), 2, `tickets en ${c.nombre}`);
      assert.equal(pendientes(), 0);
    }
    assert.equal(await m.pg.uno<number>("select count(*)::int from tickets where serie in ('A','B') and origen_terminal in (0,1)"), 2);
  } finally {
    await m.cerrar();
  }
});

test('entrada, ajuste con conteo, venta y devolucion simultaneos offline: las dos cajas terminan con la misma existencia que la nube', async () => {
  const m = await montarMulti();
  try {
    const ctxA = m.ctx(m.A);
    const ctxB = m.ctx(m.B);
    // Un ticket ya compartido para poder devolver desde B
    m.activar(m.A);
    vender(CODIGO_BOLILLO, ctxA, 4);
    await m.ciclo(m.A);
    await m.ciclo(m.B);
    // Offline: A hace una entrada rapida y una venta; B devuelve 1 pieza de ese ticket y vende 2
    m.activar(m.A);
    registrarEntradaCompra(PRODUCTO_BOLILLO, 10, null, 'entrada', ctxA.usuarioId);
    vender(CODIGO_BOLILLO, ctxA, 1);
    m.activar(m.B);
    const ticketId = getDb().prepare("SELECT id FROM tickets WHERE serie = 'A' AND estado = 'cerrado' ORDER BY id DESC LIMIT 1").pluck().get() as number;
    const linea = getDb().prepare('SELECT id FROM ticket_detalles WHERE ticket_id = ?').pluck().get(ticketId) as number;
    registrarDevolucion({ ticketId, lineas: [{ lineaId: linea, cantidad: 1 }], metodo: 'efectivo', motivo: 'prueba' }, ctxB);
    vender(CODIGO_BOLILLO, ctxB, 2);
    // Reconexion
    for (let i = 0; i < 2; i++) {
      await m.ciclo(m.A);
      await m.ciclo(m.B);
    }
    const esperado = 23 - 4 + 10 - 1 + 1 - 2;
    assert.equal(await nube(m, PRODUCTO_BOLILLO), esperado);
    for (const c of [m.A, m.B]) {
      m.activar(c);
      assert.equal(existencia(PRODUCTO_BOLILLO), esperado, `existencia en ${c.nombre}`);
      assert.equal(pendientes(), 0);
    }
    // Un conteo fisico en A (offline) y una venta en B: ambas convergen al valor que decide la nube
    m.activar(m.A);
    ajustarInventario(PRODUCTO_BOLILLO, 40, 'conteo', ctxA.usuarioId);
    assert.equal(existencia(PRODUCTO_BOLILLO), 40);
    m.activar(m.B);
    vender(CODIGO_BOLILLO, ctxB, 1);
    for (let i = 0; i < 3; i++) {
      await m.ciclo(m.B);
      await m.ciclo(m.A);
    }
    const final = await nube(m, PRODUCTO_BOLILLO);
    assert.ok(final === 40 || final === 39, `la nube decide entre 40 y 39 (fue ${final})`);
    for (const c of [m.A, m.B]) {
      m.activar(c);
      assert.equal(existencia(PRODUCTO_BOLILLO), final, `existencia final en ${c.nombre}`);
    }
  } finally {
    await m.cerrar();
  }
});

test('existenciaConPendientes: conteo propio sin subir manda; lo anterior a el no se suma', async () => {
  const m = await montarMulti();
  try {
    const ctxA = m.ctx(m.A);
    vender(CODIGO_BOLILLO, ctxA, 2); // -2 (pendiente)
    ajustarInventario(PRODUCTO_BOLILLO, 30, 'conteo', ctxA.usuarioId); // conteo 30 (pendiente)
    vender(CODIGO_BOLILLO, ctxA, 1); // -1 posterior
    assert.equal(existenciaConPendientes(getDb(), PRODUCTO_BOLILLO, 999), 29);
    // sin pendientes de ese producto: la cifra de la nube tal cual
    assert.equal(existenciaConPendientes(getDb(), PRODUCTO_ENTRADA, 12.5), 12.5);
  } finally {
    await m.cerrar();
  }
});

// ---------------------------------------------------------------------
// Ediciones locales en vuelo
// ---------------------------------------------------------------------
test('una edicion local sin subir NO se pisa con la de la nube: queda un conflicto legible y al subir gana la local', async () => {
  const m = await montarMulti();
  try {
    // Cliente creado en A y compartido
    m.ctx(m.A);
    const c = guardarCliente({ nombre: 'Dona Lupe', telefono: null, direccion: null, limiteCreditoCentavos: 0, activo: true });
    await m.ciclo(m.A);
    await m.ciclo(m.B);
    // B lo renombra y cambia un precio, y sube
    m.activar(m.B);
    guardarCliente({ id: c.id, nombre: 'Dona Guadalupe', telefono: '555', direccion: null, limiteCreditoCentavos: 0, activo: true });
    cambiarPrecios(PRODUCTO_PRECIO, 1000, 3000);
    await m.ciclo(m.B);
    // A (sin haber bajado) edita lo mismo localmente
    m.activar(m.A);
    guardarCliente({ id: c.id, nombre: 'Lupita', telefono: null, direccion: null, limiteCreditoCentavos: 0, activo: true });
    cambiarPrecios(PRODUCTO_PRECIO, 1100, 2500);
    assert.ok(pendientes() >= 2);
    const pagina = await paginaNube(m, cursorLocal(getDb()));
    const r = aplicarPagina(getDb(), pagina, { terminalId: 0 });
    assert.ok(r.protegidos >= 2);
    assert.equal(obtenerCliente(c.id).nombre, 'Lupita', 'la edicion local sobrevive');
    assert.equal(getDb().prepare('SELECT precio_venta_centavos FROM productos WHERE id = ?').pluck().get(PRODUCTO_PRECIO), 2500);
    const conflictos = getDb().prepare("SELECT detalle FROM sync_conflictos WHERE tipo = 'pull_edicion_local_pendiente' AND resuelto = 0").all() as { detalle: string }[];
    assert.ok(conflictos.length >= 2);
    assert.ok(conflictos.some((x) => /Dona Guadalupe|Lupita|Dona Lupe/.test(x.detalle) && /edicion sin subir/.test(x.detalle)), conflictos.map((x) => x.detalle).join('\n'));
    assert.ok(pendientes() >= 2, 'siguen en la cola');
    // Repetir la misma pagina no duplica el aviso
    aplicarPagina(getDb(), pagina, { terminalId: 0 });
    assert.equal(getDb().prepare("SELECT COUNT(*) FROM sync_conflictos WHERE tipo = 'pull_edicion_local_pendiente' AND resuelto = 0").pluck().get(), conflictos.length);
    // Al subir, la ultima en llegar gana en la nube y B termina igual
    await m.ciclo(m.A);
    await m.ciclo(m.B);
    assert.equal(await m.pg.uno<string>('select nombre from clientes where id = $1', [c.id]), 'Lupita');
    m.activar(m.B);
    assert.equal(obtenerCliente(c.id).nombre, 'Lupita');
    assert.equal(getDb().prepare('SELECT precio_venta_centavos FROM productos WHERE id = ?').pluck().get(PRODUCTO_PRECIO), 2500);
  } finally {
    await m.cerrar();
  }
});

test('sin edicion pendiente se aplica el valor remoto y ficha y precios no se desfasan', async () => {
  const m = await montarMulti();
  try {
    m.ctx(m.B);
    cambiarPrecios(PRODUCTO_PRECIO, 1234, 4321);
    await m.ciclo(m.B);
    await m.ciclo(m.A);
    const a = getDb().prepare('SELECT precio_costo_centavos c, precio_venta_centavos v, precio_mayoreo_centavos m FROM productos WHERE id = ?').get(PRODUCTO_PRECIO);
    const n = await m.pg.filas('select precio_costo_centavos c, precio_venta_centavos v, precio_mayoreo_centavos m from productos where id = $1', [PRODUCTO_PRECIO]);
    assert.deepEqual({ ...(a as object) }, n[0]);
    assert.equal(pendientes(), 0, 'lo bajado no se re-encola');
  } finally {
    await m.cerrar();
  }
});

// ---------------------------------------------------------------------
// Recuperacion de un respaldo viejo
// ---------------------------------------------------------------------
test('respaldo viejo: la nube ya estaba mas adelante -> adelanta contadores, recupera lo propio y la siguiente venta no repite folio ni id', async () => {
  const m = await montarMulti();
  try {
    const ctxA = m.ctx(m.A);
    vender(CODIGO_BOLILLO, ctxA, 1);
    await m.ciclo(m.A);
    // Respaldo del dia
    const respaldo = path.join(m.carpeta, 'respaldo.db');
    getDb().prepare('VACUUM INTO ?').run(respaldo);
    const folioRespaldo = folioMaximo(getDb(), 'A');
    // Siguen las ventas (y B tambien vende)
    for (let i = 0; i < 3; i++) vender(CODIGO_BOLILLO, ctxA, 1);
    await m.ciclo(m.A);
    const ctxB = m.ctx(m.B);
    vender(CODIGO_BOLILLO, ctxB, 2);
    await m.ciclo(m.B);
    const folioNube = await m.pg.uno<number>("select max(folio) from tickets where serie = 'A'");
    assert.equal(folioNube, folioRespaldo + 3);
    const contadorNube = (await m.pg.rpc('t0', 'sync_estado_terminal')).datos as { maximos: Record<string, { contador: number }> };

    // Se restaura el respaldo (misma mecanica que la app: archivo nuevo + epoca rotada, sin -wal/-shm)
    m.activar(m.A);
    cerrarSesion();
    closeDatabase();
    m.activa = null;
    fs.copyFileSync(respaldo, m.A.ruta);
    for (const s of ['-wal', '-shm']) fs.rmSync(m.A.ruta + s, { force: true });
    rotarEpocaEnArchivo(m.A.ruta);
    m.activar(m.A);
    assert.equal(folioMaximo(getDb(), 'A'), folioRespaldo, 'el respaldo no conoce los folios nuevos');
    assert.ok(contadorLocal(getDb(), 'tickets', 0) < contadorNube.maximos.tickets.contador);

    m.A.motor.reiniciarSesion(); // restaurar reinicia PePOS: el motor vuelve a verificar la nube
    await m.ciclo(m.A);
    const est = m.A.motor.estado();
    assert.equal(est.fase, 'al_dia', est.mensaje ?? '');
    assert.equal(folioMaximo(getDb(), 'A'), folioNube, 'los tickets propios se recuperaron de la nube');
    assert.ok(contadorLocal(getDb(), 'tickets', 0) >= contadorNube.maximos.tickets.contador, 'contador de ids adelantado');
    assert.match(est.aviso ?? '', /adelantaron/);
    assert.match(est.aviso ?? '', new RegExp(`A-${folioNube + 1}`), 'el aviso dice cual sera el siguiente folio');
    assert.equal(existencia(PRODUCTO_BOLILLO), 23 - 1 - 3 - 2, 'existencia recuperada (lo de B incluido)');

    // La siguiente venta: folio siguiente y subida sin choques
    vender(CODIGO_BOLILLO, m.ctx(m.A), 1);
    const nuevo = folioMaximo(getDb(), 'A');
    assert.equal(nuevo, folioNube + 1);
    await m.ciclo(m.A);
    assert.equal(m.A.motor.estado().errores, 0);
    assert.equal(m.A.motor.faseActual, 'al_dia');
    assert.equal(await m.pg.uno<number>("select max(folio) from tickets where serie = 'A'"), nuevo);
    assert.equal(await m.pg.uno<number>("select count(*)::int from sync_conflictos where tipo like 'id_duplicado%'"), 0);
    // La epoca nueva quedo registrada: el siguiente ciclo ya no recupera
    assert.equal(await m.pg.uno<string>('select epoca from sync_terminales where terminal_id = 0'), getDb().prepare('SELECT epoca FROM sync_estado').pluck().get());
    assert.equal(m.A.motor.estado().recuperando, false);
    // Descartar el aviso
    m.A.motor.descartarAviso();
    assert.equal(m.A.motor.estado().aviso, null);
    assert.equal(await nube(m, PRODUCTO_BOLILLO), 23 - 1 - 3 - 2 - 1);
  } finally {
    await m.cerrar();
  }
});

test('adelantarContadores nunca retrocede un contador y no toca los que ya estan por delante', async () => {
  const m = await montarMulti();
  try {
    m.ctx(m.A);
    const db = getDb();
    db.prepare("INSERT INTO sync_contadores (tabla, terminal_id, ultimo) VALUES ('tickets', 0, 500) ON CONFLICT(tabla) DO UPDATE SET ultimo = 500, terminal_id = 0").run();
    const r = adelantarContadores(db, 0, { tickets: { max_id: 10, contador: 10 }, clientes: { max_id: 7, contador: 7 } });
    assert.equal(r.find((x) => x.tabla === 'tickets'), undefined, 'tickets ya estaba mas adelante');
    assert.equal(contadorLocal(db, 'tickets', 0), 500);
    assert.equal(r.find((x) => x.tabla === 'clientes')?.despues, 7);
    // Una respuesta mayor adelanta
    const r2 = adelantarContadores(db, 0, { tickets: { max_id: 900, contador: 900 } });
    assert.equal(r2[0].despues, 900);
    assert.equal(contadorLocal(db, 'tickets', 0), 900);
    // Una respuesta menor posterior no lo baja
    adelantarContadores(db, 0, { tickets: { max_id: 20, contador: 20 } });
    assert.equal(contadorLocal(db, 'tickets', 0), 900);
  } finally {
    await m.cerrar();
  }
});

// ---------------------------------------------------------------------
// Identidad y exclusiones
// ---------------------------------------------------------------------
test('identidad cruzada: caja1@ en una PC con terminal.json 0 no inicia sesion y, si la nube responde otra terminal, no se sincroniza', async () => {
  const m = await montarMulti();
  try {
    m.activar(m.A); // terminal.json = 0
    const cruzada = new SesionSync({
      config: () => m.A.cfg, almacen: almacenEnMemoria(), terminalLocal: () => identidadActual()?.terminalId ?? null,
      fetchFn: m.srv.fetch as typeof fetch, ahoraMs: () => m.reloj.ms,
    });
    await assert.rejects(() => cruzada.iniciar('caja1@ejemplo.mx', 'clave-buena'), /terminal 1.*terminal 0/);
    assert.equal(cruzada.hayTokens(), false, 'no se guardo nada');

    // La nube contesta con otra terminal (cuenta equivocada del lado del servidor): el motor se bloquea sin subir ni bajar
    vender(CODIGO_BOLILLO, m.ctx(m.A), 1);
    const original = m.srv.fetch;
    const mentiroso = (async (u: string | URL | Request, init?: RequestInit) => {
      const r = await original(u, init);
      if (String(u).endsWith('sync_estado_terminal')) {
        const j = (await r.json()) as Record<string, unknown>;
        return new Response(JSON.stringify({ ...j, terminal_id: 1 }), { status: 200, headers: r.headers });
      }
      return r;
    }) as typeof fetch;
    const motor = new MotorSync({ db: getDb, config: () => m.A.cfg, sesion: () => m.A.sesion, identidad: identidadActual, fetchFn: mentiroso, ahoraMs: () => m.reloj.ms, aleatorio: () => 0.5 });
    const antes = m.srv.llamadas.length;
    await motor.ciclo(true);
    assert.equal(motor.faseActual, 'bloqueado');
    assert.match(motor.estado().mensaje ?? '', /terminal 1.*terminal 0|identidades/);
    const rutas = m.srv.llamadas.slice(antes).map((l) => l.ruta.split('/').pop());
    assert.ok(!rutas.includes('sync_push') && !rutas.includes('sync_pull'), `no se subio ni bajo nada: ${rutas.join(',')}`);
    assert.ok(pendientes() > 0);
  } finally {
    await m.cerrar();
  }
});

test('exclusiones: sync_pull no toca impresora_*, cajon_*, ni terminal.json / sync.json / tokens; las claves negocio_* si se aplican', async () => {
  const m = await montarMulti();
  try {
    m.activar(m.A);
    const db = getDb();
    db.prepare("INSERT OR REPLACE INTO ajustes (clave, valor) VALUES ('impresora_destino', 'LOCAL'), ('cajon_modelo', 'LOCAL')").run();
    db.exec('DELETE FROM sync_pendiente');
    fs.writeFileSync(path.join(m.A.userData, 'sync.json'), '{"habilitado":true}');
    const archivos = ['terminal.json', 'sync.json'].map((f) => [f, fs.readFileSync(path.join(m.A.userData, f), 'utf8')] as const);
    const tokens = JSON.stringify(m.A.almacen.contenido);
    const antes = cursorLocal(db);
    const r = aplicarPagina(
      db,
      {
        ultimo_seq: antes + 3,
        cambios: [
          { servidor_seq: antes + 1, tabla: 'ajustes', clave: 'impresora_destino', origen_terminal: 1, fila: { clave: 'impresora_destino', valor: 'REMOTO' } },
          { servidor_seq: antes + 2, tabla: 'ajustes', clave: 'cajon_modelo', origen_terminal: 1, fila: { clave: 'cajon_modelo', valor: 'REMOTO' } },
          { servidor_seq: antes + 3, tabla: 'ajustes', clave: 'negocio_nombre', origen_terminal: 1, fila: { clave: 'negocio_nombre', valor: 'Abarrotes Remotos' } },
        ],
      },
      { terminalId: 0 },
    );
    assert.equal(db.prepare("SELECT valor FROM ajustes WHERE clave = 'impresora_destino'").pluck().get(), 'LOCAL');
    assert.equal(db.prepare("SELECT valor FROM ajustes WHERE clave = 'cajon_modelo'").pluck().get(), 'LOCAL');
    assert.equal(db.prepare("SELECT valor FROM ajustes WHERE clave = 'negocio_nombre'").pluck().get(), 'Abarrotes Remotos');
    assert.equal(r.aplicados, 1);
    assert.equal(pendientes(), 0);
    for (const [f, contenido] of archivos) assert.equal(fs.readFileSync(path.join(m.A.userData, f), 'utf8'), contenido);
    assert.equal(JSON.stringify(m.A.almacen.contenido), tokens);
  } finally {
    await m.cerrar();
  }
});

// ---------------------------------------------------------------------
// Turnos multi-caja
// ---------------------------------------------------------------------
test('turnos: caja0 y caja1 abren turno a la vez, venden y cortan sin mezclar efectivo ni chocar en la nube', async () => {
  const m = await montarMulti();
  try {
    const ctxA = m.ctx(m.A);
    // El turno de A se abrio al montar la prueba (con la cola ya vaciada): se encola como lo haria una caja recien abierta
    getDb().prepare("INSERT OR IGNORE INTO sync_pendiente (tabla, fila_id) VALUES ('turnos_caja', ?)").run(ctxA.turnoId);
    vender(CODIGO_BOLILLO, ctxA, 1);
    const ctxB = m.ctx(m.B);
    vender(CODIGO_BOLILLO, ctxB, 1);
    vender(CODIGO_BOLILLO, ctxB, 1);
    for (let i = 0; i < 2; i++) {
      await m.ciclo(m.A);
      await m.ciclo(m.B);
    }
    assert.equal(await m.pg.uno<number>("select count(*)::int from turnos_caja where estado = 'abierto'"), 2);
    assert.deepEqual(await m.pg.filas<{ caja_id: number }>('select caja_id from turnos_caja order by caja_id').then((f) => f.map((x) => x.caja_id)), [1, 2]);
    for (const [c, propio, ajeno, ventas] of [[m.A, ctxA.turnoId, ctxB.turnoId, 1], [m.B, ctxB.turnoId, ctxA.turnoId, 2]] as const) {
      m.activar(c);
      assert.equal(turnoAbierto(c.cajaId)?.id, propio);
      assert.equal(turnoAbierto(c === m.A ? 2 : 1)?.id, ajeno, 'el turno de la otra caja esta como fila ajena');
      const r = resumenTurno(propio);
      const total = getDb().prepare("SELECT COALESCE(SUM(monto_centavos),0) FROM ticket_pagos p JOIN tickets t ON t.id = p.ticket_id WHERE t.turno_id = ? AND t.estado = 'cerrado'").pluck().get(propio) as number;
      assert.equal(r.ventasEfectivoCentavos, total);
      assert.equal(getDb().prepare("SELECT COUNT(*) FROM tickets WHERE turno_id = ? AND estado = 'cerrado'").pluck().get(propio), ventas);
      assert.equal(getDb().prepare('SELECT COUNT(*) FROM tickets WHERE turno_id = ? AND serie <> ?').pluck().get(propio, c.serie), 0);
    }
    // La caja 1 cierra su turno y la 2 sigue abierta
    m.activar(m.A);
    getDb().prepare("UPDATE turnos_caja SET estado = 'cerrado', cerrado_en = datetime('now','localtime'), usuario_cierre_id = ?, efectivo_contado_centavos = 0 WHERE id = ?").run(ctxA.usuarioId, ctxA.turnoId);
    await m.ciclo(m.A);
    await m.ciclo(m.B);
    m.activar(m.B);
    assert.equal(turnoAbierto(2)?.id, ctxB.turnoId);
    assert.equal(turnoAbierto(1), null);
    assert.equal(getDb().prepare('SELECT estado FROM turnos_caja WHERE id = ?').pluck().get(ctxA.turnoId), 'cerrado', 'el cierre de A llego a B');
  } finally {
    await m.cerrar();
  }
});

// ---------------------------------------------------------------------
// preparar-caja
// ---------------------------------------------------------------------
test('preparar-caja: copia v5+ limpia, sin cola ni -wal/-shm, con terminal.json propio y fila de caja; el origen no se toca', async () => {
  const { carpeta, ruta } = baseNueva(true);
  try {
    const db = getDb();
    db.prepare("INSERT INTO sync_conflictos (tabla, fila_id, tipo, detalle) VALUES ('x', 1, 'ajeno', 'de caja0')").run();
    db.prepare("INSERT OR IGNORE INTO sync_pendiente (tabla, fila_id) VALUES ('clientes', 1)").run();
    db.prepare("UPDATE sync_estado SET ultimo_seq = 77").run();
    db.prepare("INSERT INTO sync_contadores (tabla, terminal_id, ultimo) VALUES ('tickets', 0, 5) ON CONFLICT(tabla) DO UPDATE SET ultimo = 5").run();
    closeDatabase();
    const tamanoOrigen = fs.statSync(ruta).size;
    const mtime = fs.statSync(ruta).mtimeMs;

    const r1 = prepararCaja({ origen: ruta, destinoDir: path.join(carpeta, 'caja1'), terminalId: 1, serie: 'B' });
    const r2 = prepararCaja({ origen: ruta, destinoDir: path.join(carpeta, 'caja2'), terminalId: 2, serie: 'C' });
    assert.equal(fs.statSync(ruta).size, tamanoOrigen);
    assert.equal(fs.statSync(ruta).mtimeMs, mtime, 'el origen no se modifico');
    assert.ok(r1.pendientesDescartados >= 1 && r1.conflictosDescartados >= 1);
    assert.ok(r1.advertencias.some((a) => /sin subir/.test(a)));
    for (const [r, t, s, c] of [[r1, 1, 'B', 2], [r2, 2, 'C', 3]] as const) {
      assert.deepEqual(fs.readdirSync(path.dirname(r.rutaBd)).sort(), ['pos.db', 'terminal.json'], 'solo pos.db y terminal.json (sin -wal, -shm, sync.json ni tokens)');
      const term = JSON.parse(fs.readFileSync(r.rutaTerminal, 'utf8'));
      assert.deepEqual(term, { terminal_id: t, caja_id: c, serie: s, entorno: 'produccion' });
      abrir(r.rutaBd);
      const d = getDb();
      assert.ok((d.pragma('user_version', { simple: true }) as number) >= 5);
      assert.equal(d.prepare('SELECT COUNT(*) FROM sync_pendiente').pluck().get(), 0);
      assert.equal(d.prepare('SELECT COUNT(*) FROM sync_conflictos').pluck().get(), 0);
      assert.equal(d.prepare('SELECT COUNT(*) FROM sync_contadores').pluck().get(), 0);
      assert.equal(d.prepare('SELECT ultimo_seq FROM sync_estado').pluck().get(), 0);
      assert.equal(d.prepare('SELECT COUNT(*) FROM cajas WHERE id = ? AND activo = 1').pluck().get(c), 1);
      assert.equal(d.prepare("SELECT COUNT(*) FROM tickets WHERE estado = 'abierto'").pluck().get(), 0);
      assert.equal(d.pragma('integrity_check', { simple: true }), 'ok');
      closeDatabase();
    }
    // No se pisa lo existente ni se aceptan datos invalidos
    assert.throws(() => prepararCaja({ origen: ruta, destinoDir: path.join(carpeta, 'caja1'), terminalId: 1, serie: 'B' }), /no se sobrescribe/);
    assert.throws(() => prepararCaja({ origen: ruta, destinoDir: path.join(carpeta, 'x'), terminalId: 0, serie: 'B' }), /terminal 0/);
    assert.throws(() => prepararCaja({ origen: ruta, destinoDir: path.join(carpeta, 'x'), terminalId: 1, serie: 'b' }), /serie/);
    assert.throws(() => prepararCaja({ origen: path.join(carpeta, 'no-existe.db'), destinoDir: path.join(carpeta, 'x'), terminalId: 1, serie: 'B' }), /No existe/);
  } finally {
    cerrarYBorrar(carpeta);
  }
});

test('una caja preparada arranca con cursor 0 y converge sin duplicar nada de lo que ya traia en la copia', async () => {
  const m = await montarMulti();
  try {
    const ctxA = m.ctx(m.A);
    vender(CODIGO_BOLILLO, ctxA, 2);
    await m.ciclo(m.A);
    const ticketsA = getDb().prepare("SELECT COUNT(*) FROM tickets WHERE estado = 'cerrado'").pluck().get() as number;
    m.activar(m.B);
    const antes = getDb().prepare("SELECT COUNT(*) FROM tickets WHERE estado = 'cerrado'").pluck().get() as number;
    assert.equal(cursorLocal(getDb()), 0);
    await m.ciclo(m.B);
    assert.equal(m.B.motor.faseActual, 'al_dia');
    assert.equal(getDb().prepare("SELECT COUNT(*) FROM tickets WHERE estado = 'cerrado'").pluck().get(), ticketsA);
    assert.equal(antes + 1, ticketsA, 'solo faltaba la venta posterior a la copia');
    assert.equal(existencia(PRODUCTO_BOLILLO), 21);
    assert.equal(pendientes(), 0);
    // Una segunda corrida no cambia nada
    const cursor = cursorLocal(getDb());
    await m.ciclo(m.B);
    assert.equal(cursorLocal(getDb()), cursor);
  } finally {
    await m.cerrar();
  }
});

// ---------------------------------------------------------------------
// Carrito, single-flight y detener
// ---------------------------------------------------------------------
test('carrito: un cambio de precio bajado de la nube NO altera el ticket abierto (lineas y totales intactos) y se avisa', async () => {
  const m = await montarMulti();
  try {
    const ctxA = m.ctx(m.A);
    const r = agregarPorCodigo(null, CODIGO_BOLILLO, 3, ctxA);
    assert.equal(r.tipo, 'agregado');
    if (r.tipo !== 'agregado') return;
    const antes = obtenerTicket(r.ticket.id);
    const precioAntes = getDb().prepare('SELECT precio_venta_centavos FROM productos WHERE id = ?').pluck().get(PRODUCTO_BOLILLO) as number;

    // B sube un precio nuevo del mismo producto
    m.ctx(m.B);
    cambiarPrecios(PRODUCTO_BOLILLO, 100, precioAntes + 500);
    await m.ciclo(m.B);

    m.activar(m.A);
    m.eventos.length = 0;
    await m.ciclo(m.A);
    assert.equal(getDb().prepare('SELECT precio_venta_centavos FROM productos WHERE id = ?').pluck().get(PRODUCTO_BOLILLO), precioAntes + 500, 'el catalogo si se actualizo');
    const despues = obtenerTicket(r.ticket.id);
    assert.equal(despues.estado, 'abierto', 'el carrito sigue abierto');
    assert.deepEqual(despues.lineas.map((l) => [l.id, l.cantidad, l.precioUnitarioCentavos, l.importeCentavos]), antes.lineas.map((l) => [l.id, l.cantidad, l.precioUnitarioCentavos, l.importeCentavos]));
    assert.equal(despues.totales.totalCentavos, antes.totales.totalCentavos);
    const evento = m.eventos.find((e) => e.precios.includes(PRODUCTO_BOLILLO));
    assert.ok(evento, 'el evento trae el producto con precio nuevo');
    const aviso = avisoPreciosCambiados(despues.lineas, evento!.precios);
    assert.match(aviso ?? '', /conserva el precio/);
    assert.equal(avisoPreciosCambiados(despues.lineas, [999999]), null);
    // Y el cobro posterior usa el precio con que se escaneo
    const total = despues.totales.totalCentavos;
    const cobrado = cobrarTicket({ ticketId: r.ticket.id, pagos: [{ metodo: 'efectivo', montoCentavos: total, recibidoCentavos: total }], clienteId: null }, ctxA);
    assert.ok(cobrado);
    assert.equal(getDb().prepare("SELECT total_centavos FROM v_tickets_totales WHERE ticket_id = ?").pluck().get(r.ticket.id), antes.totales.totalCentavos);
    // Un borrador abierto nunca se baja ni se sube
    nuevoTicket(ctxA);
    await m.ciclo(m.A);
    assert.equal(await m.pg.uno<number>("select count(*)::int from tickets where estado = 'abierto'"), 0);
  } finally {
    await m.cerrar();
  }
});

test('single-flight: dos ciclos automaticos a la vez ejecutan uno solo; uno manual espera al que va y luego corre', async () => {
  const m = await montarMulti();
  try {
    m.activar(m.A);
    await m.ciclo(m.A); // el primer ciclo de una terminal verifica su estado y registra la epoca: se calienta aparte
    vender(CODIGO_BOLILLO, m.ctx(m.A), 1);
    const antes = m.srv.llamadas.length;
    await Promise.all([m.A.motor.ciclo(), m.A.motor.ciclo(), m.A.motor.ciclo()]);
    const una = m.srv.llamadas.slice(antes).filter((l) => l.ruta.endsWith('sync_pull')).length;
    assert.equal(una, 1, 'solo un ciclo corrio');
    const n = m.srv.llamadas.length;
    await Promise.all([m.A.motor.ciclo(), m.A.motor.ciclo(true)]);
    assert.equal(m.srv.llamadas.slice(n).filter((l) => l.ruta.endsWith('sync_pull')).length, 2, 'el manual corrio despues del automatico');
  } finally {
    await m.cerrar();
  }
});

test('cerrar PePOS en medio de la bajada: se corta en el acto y la base queda consistente (cursor y flag intactos)', async () => {
  const m = await montarMulti();
  try {
    m.ctx(m.A);
    await m.ciclo(m.A);
    m.ctx(m.B);
    vender(CODIGO_BOLILLO, m.ctx(m.B), 1);
    await m.ciclo(m.B);
    m.activar(m.A);
    const cursor = cursorLocal(getDb());
    const colgado = (async (u: string | URL | Request, init?: RequestInit) => {
      if (String(u).endsWith('sync_pull')) return new Promise<Response>((_res, rej) => init?.signal?.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError'))));
      return m.srv.fetch(u, init);
    }) as typeof fetch;
    const motor = new MotorSync({ db: getDb, config: () => m.A.cfg, sesion: () => m.A.sesion, identidad: identidadActual, fetchFn: colgado, ahoraMs: () => m.reloj.ms, aleatorio: () => 0.5 });
    const inicio = Date.now();
    const ciclo = motor.ciclo(true);
    setTimeout(() => motor.detener(), 80);
    await ciclo;
    assert.ok(Date.now() - inicio < 1500, 'cerrar no espera a la red');
    assert.equal(cursorLocal(getDb()), cursor);
    assert.equal(getDb().prepare('SELECT aplicando FROM sync_estado').pluck().get(), 0);
  } finally {
    await m.cerrar();
  }
});

test('un ticket con el mismo folio que uno local no frena la pagina: se anota el choque y el resto se aplica', async () => {
  const m = await montarMulti();
  try {
    const ctxA = m.ctx(m.A);
    vender(CODIGO_BOLILLO, ctxA, 1);
    const db = getDb();
    const folio = folioMaximo(db, 'A');
    const antes = cursorLocal(db);
    const r = aplicarPagina(
      db,
      {
        ultimo_seq: antes + 2,
        cambios: [
          // otro ticket (id de la terminal 0 reutilizado en un respaldo viejo) con el MISMO folio A-n
          fila('tickets', 999_001, { serie: 'A', folio, turno_id: ctxA.turnoId, cajero_id: 1, estado: 'cerrado', creado_en: '2026-12-17T10:00:00', cerrado_en: '2026-12-17T10:00:05' }, { servidor_seq: antes + 1, origen_terminal: 7, hijos: { detalles: [], pagos: [] } }),
          fila('clientes', 2 ** 41 + 1, { nombre: 'Cliente de otra caja', limite_credito_centavos: 0, saldo_inicial_centavos: 0, activo: true }, { servidor_seq: antes + 2, origen_terminal: 2 }),
        ],
      },
      { terminalId: 0 },
    );
    assert.equal(r.conflictos, 1);
    assert.equal(db.prepare("SELECT COUNT(*) FROM clientes WHERE nombre = 'Cliente de otra caja'").pluck().get(), 1);
    assert.equal(db.prepare('SELECT COUNT(*) FROM tickets WHERE id = 999001').pluck().get(), 0);
    assert.match(db.prepare("SELECT detalle FROM sync_conflictos WHERE tipo = 'pull_choque_local'").pluck().get() as string, new RegExp(`A-${folio}`));
    assert.equal(cursorLocal(db), antes + 2);
  } finally {
    await m.cerrar();
  }
});

// ---------------------------------------------------------------------
// Un codigo de barras pasa de un producto a otro
// ---------------------------------------------------------------------
test('A toma el codigo de un producto deshabilitado y B converge, aunque el deshabilitado se vuelva a editar despues', async () => {
  const m = await montarMulti();
  const X = '7501999000017';
  const editar = (id: number, cambios: Partial<ProductoGuardarInput>): void => {
    const d = obtenerProducto(id);
    guardarProducto(
      {
        ...d,
        presentacion: d.presentacionCantidad === null ? d.presentacion : null,
        codigos: d.codigos,
        ...cambios,
      },
      m.A.usuarioId,
    );
  };
  const agregarCodigo = (id: number, extra: Partial<ProductoGuardarInput> = {}) => {
    const d = obtenerProducto(id);
    editar(id, {
      codigos: [...d.codigos, { codigoBarras: X, descripcionPresentacion: 'Pieza', factorConversion: 1, precioVentaCentavos: null, esPrincipal: false }],
      ...extra,
    });
  };
  const duenos = () => getDb().prepare('SELECT producto_id FROM producto_codigos WHERE codigo_barras = ? AND eliminado = 0').pluck().all(X) as number[];
  try {
    const dueno = PRODUCTO_ENTRADA;
    const nuevo = PRODUCTO_PRECIO;
    m.activar(m.A);
    agregarCodigo(dueno);
    editar(dueno, { activo: false });
    await m.ciclo(m.A);
    await m.ciclo(m.B);
    assert.deepEqual(duenos(), [dueno]);

    m.activar(m.A);
    agregarCodigo(nuevo, { desvincularDe: [dueno] });
    await m.ciclo(m.A);
    assert.equal(pendientes(), 0);
    // La ultima version del deshabilitado queda DESPUES que la del nuevo dueno en la nube
    editar(dueno, { sabor: 'Descontinuado' });
    await m.ciclo(m.A);

    await m.ciclo(m.B);
    assert.deepEqual(duenos(), [nuevo]);
    assert.equal(getDb().prepare('SELECT COUNT(*) FROM sync_conflictos').pluck().get(), 0);
    assert.equal(obtenerProducto(dueno).sabor, 'Descontinuado');
    assert.equal(obtenerProducto(dueno).activo, false);
    assert.equal(await m.pg.uno<number>('select count(*)::int from sync_conflictos'), 0);
  } finally {
    await m.cerrar();
  }
});

// ---------------------------------------------------------------------
// Granel por pieza
// ---------------------------------------------------------------------
test('un producto a granel en PZA y su venta de 3 piezas suben y bajan intactos entre las dos cajas', async () => {
  const m = await montarMulti();
  const CODIGO = '7501999000024';
  const unidadDe = (id: number) =>
    getDb()
      .prepare('SELECT p.tipo_venta, u.clave FROM v_productos p JOIN unidades_medida u ON u.id = p.unidad_medida_id WHERE p.id = ?')
      .get(id) as { tipo_venta: string; clave: string };
  try {
    const ctxA = m.ctx(m.A);
    const d = guardarProducto(
      {
        nombre: 'Cigarro suelto',
        marcaId: null,
        departamentoId: null,
        tipoVenta: 'granel',
        unidadMedidaId: 1,
        controlaInventario: true,
        presentacionCantidad: null,
        presentacionUnidad: null,
        presentacion: null,
        sabor: null,
        precioCostoCentavos: 200,
        precioVentaCentavos: 350,
        precioMayoreoCentavos: 0,
        cantidadMayoreo: 0,
        inventarioMinimo: 5,
        esAccesoRapido: false,
        activo: true,
        impuestoIds: [],
        codigos: [{ codigoBarras: CODIGO, descripcionPresentacion: 'Pieza', factorConversion: 1, precioVentaCentavos: null, esPrincipal: true }],
        inventarioInicial: 20,
      },
      ctxA.usuarioId,
    );
    vender(CODIGO, ctxA, 3);
    await m.ciclo(m.A);
    assert.equal(pendientes(), 0);
    assert.equal(await nube(m, d.id), 17);
    assert.equal(await m.pg.uno<number>('select cantidad::float from ticket_detalles where producto_id = $1', [d.id]), 3);

    m.ctx(m.B);
    await m.ciclo(m.B);
    assert.deepEqual(unidadDe(d.id), { tipo_venta: 'granel', clave: 'PZA' });
    assert.equal(existencia(d.id), 17);
    assert.equal(getDb().prepare('SELECT cantidad FROM ticket_detalles WHERE producto_id = ?').pluck().get(d.id), 3);
    assert.equal(getDb().prepare('SELECT COUNT(*) FROM sync_conflictos').pluck().get(), 0);

    // B vende el mismo producto y A lo recibe
    vender(CODIGO, m.ctx(m.B), 2);
    await m.ciclo(m.B);
    await m.ciclo(m.A);
    assert.equal(existencia(d.id), 15);
    assert.equal(pendientes(), 0);
    assert.equal(getDb().prepare('SELECT COUNT(*) FROM sync_conflictos').pluck().get(), 0);
    assert.equal(await m.pg.uno<number>('select count(*)::int from sync_conflictos'), 0);
  } finally {
    await m.cerrar();
  }
});
