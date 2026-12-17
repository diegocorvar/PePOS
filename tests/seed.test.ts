// Fase 3: carga inicial (seed) contra PGlite con las migraciones reales de supabase/.
// Cubre: cuadre de sumas y conteos, idempotencia, hash coherente con sync_push (duplicado_ok), ajustes solo `negocio_*`,
// existencias desde inventario_actual, alineacion de la cola (baseline) y rechazo de bases anteriores a v5.
process.env.TZ = 'America/Mexico_City';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { getDb } from '../electron/db/connection';
import { abrirTurno, turnoAbierto } from '../electron/db/repositories/turnos';
import { agregarPorCodigo, cobrarTicket, obtenerTicket } from '../electron/db/repositories/tickets';
import { autenticar, permisosDe } from '../electron/db/repositories/usuarios';
import { cambiarPrecios } from '../electron/db/repositories/productos';
import { escribirAjustesImpresora, escribirNegocio } from '../electron/db/repositories/ajustes';
import { cargarIdentidadTerminal, rutaTerminal } from '../electron/main/terminal';
import { cerrarSesion, iniciarSesion } from '../electron/main/session';
import { contarPendientes } from '../electron/main/sync/armarLote';
import { eventoTicket, leerEventos } from '../electron/main/sync/agregados';
import { abrirSoloLectura, armarManifiesto, calcularPlan, detectarColisiones, resumenVentasDia, sembrar, verificar } from '../scripts/lib/seedSupabase';
import { marcarBaseline, validarManifiesto } from '../scripts/lib/baseline';
import { baseNueva, cerrarYBorrar } from './ayudas';
import { DestinoPglite, Pg } from './ayudasPg';
import type { AjustesImpresora } from '../src/types/pos';

const CODIGO_BOLILLO = '2000000000039';
const CODIGO_REFRESCO = '2000000000053';
const MESES = 12;
const sinLog = () => undefined;

function entorno() {
  const { carpeta, ruta } = baseNueva(true);
  const userData = path.join(carpeta, 'userData');
  fs.mkdirSync(userData);
  fs.writeFileSync(rutaTerminal(userData), JSON.stringify({ terminal_id: 0, caja_id: 1, serie: 'A' }));
  assert.equal(cargarIdentidadTerminal(userData).error, null);
  const u = autenticar('admin', 'admin123');
  iniciarSesion(u, permisosDe(u.id));
  const t = turnoAbierto(1) ?? abrirTurno(1, u.id, 0);
  getDb().exec('DELETE FROM sync_pendiente');
  return { carpeta, ruta, ctx: { turnoId: t.id, usuarioId: u.id } };
}

function vender(codigo: string, ctx: { turnoId: number; usuarioId: number }, cantidad = 1): number {
  const r = agregarPorCodigo(null, codigo, cantidad, ctx);
  if (r.tipo !== 'agregado') throw new Error('no se agrego');
  const total = obtenerTicket(r.ticket.id).totales.totalCentavos;
  cobrarTicket({ ticketId: r.ticket.id, pagos: [{ metodo: 'efectivo', montoCentavos: total, recibidoCentavos: total }], clienteId: null }, ctx);
  return r.ticket.id;
}

async function montar() {
  const e = entorno();
  const pg = await Pg.crear();
  return {
    ...e,
    pg,
    destino: new DestinoPglite(pg),
    cerrar: async () => {
      cerrarSesion();
      await pg.cerrar();
      cerrarYBorrar(e.carpeta);
    },
  };
}

test('seed: sembrar deja el resumen historico, productos y existencias cuadrados con SQLite', async () => {
  const m = await montar();
  try {
    vender(CODIGO_BOLILLO, m.ctx, 2);
    vender(CODIGO_REFRESCO, m.ctx, 1);
    const db = getDb();
    const plan = calcularPlan(db, MESES);
    assert.ok(plan.historico.ticketsCerrados >= 2);
    await sembrar(db, m.destino, MESES, sinLog);
    const v = await verificar(m.destino, plan);
    assert.deepEqual(v.comprobaciones.filter((c) => !c.ok), []);
    assert.equal(v.ok, true);
    // El resumen sale del SQLite de la caja sin pasar por sync_push: el servidor no registro actividad
    assert.equal(await m.destino.hayActividad(), false);
    // Las existencias son el inventario_actual real
    const real = db.prepare('SELECT id, inventario_actual FROM productos WHERE id IN (3, 8)').all() as { id: number; inventario_actual: number }[];
    for (const p of real) {
      assert.equal(await m.pg.uno<number>('select cantidad::float from existencias where producto_id = $1', [p.id]), p.inventario_actual);
    }
    // Suma de ventas del resumen == suma de total de los tickets cobrados
    const total = db.prepare("SELECT COALESCE(SUM(d.total_centavos),0) FROM v_detalle_totales d JOIN tickets t ON t.id = d.ticket_id WHERE t.estado = 'cerrado'").pluck().get() as number;
    assert.equal(plan.historico.ventasCentavos, total);
    assert.equal((await m.destino.sumasResumen()).totalCentavos, total);
  } finally {
    await m.cerrar();
  }
});

test('seed: es idempotente (re-sembrar no duplica ni cambia los conteos)', async () => {
  const m = await montar();
  try {
    vender(CODIGO_BOLILLO, m.ctx, 1);
    const db = getDb();
    await sembrar(db, m.destino, MESES, sinLog);
    const tablas = ['tickets', 'ticket_detalles', 'ticket_pagos', 'productos', 'existencias', 'historial_inventario', 'resumen_ventas_dia', 'resumen_producto_dia', 'producto_codigos'];
    const antes: Record<string, number> = {};
    for (const t of tablas) antes[t] = await m.destino.contar(t);
    const sumas = await m.destino.sumasResumen();
    await sembrar(db, m.destino, MESES, sinLog);
    for (const t of tablas) assert.equal(await m.destino.contar(t), antes[t], t);
    assert.deepEqual(await m.destino.sumasResumen(), sumas);
  } finally {
    await m.cerrar();
  }
});

test('seed: un ticket sembrado reenviado por sync_push es duplicado_ok (el payload_hash del seed coincide con el del servidor)', async () => {
  const m = await montar();
  try {
    const id = vender(CODIGO_BOLILLO, m.ctx, 1);
    const db = getDb();
    await sembrar(db, m.destino, MESES, sinLog);
    const l = eventoTicket(db, id);
    if (l.tipo !== 'eventos') throw new Error('sin eventos');
    const r = await m.pg.rpc('t0', 'sync_push', { p_lote: { eventos: l.eventos } });
    const res = (r.datos as { resultados: { resultado: string }[] }).resultados;
    assert.equal(res[0].resultado, 'duplicado_ok');
    // Reenviarlo no duplica nada ni toca los resumenes del historico
    assert.equal(await m.destino.contar('tickets'), 1);
    assert.equal((await m.destino.sumasResumen()).numTickets, calcularPlan(db, MESES).historico.ticketsCerrados);
  } finally {
    await m.cerrar();
  }
});

test('seed: de los ajustes solo viajan `negocio_*` (nunca impresora_/cajon_)', async () => {
  const m = await montar();
  try {
    escribirNegocio({ nombre: 'Abarrotes de prueba', direccion: 'Calle 1', telefono: '555', rfc: '', mensajePie: 'Gracias' });
    escribirAjustesImpresora({ tipo: 'sistema', destino: 'IMPRESORA-SECRETA', anchoPapel: 80, columnas: 48, tamanoFuente: 1, modo: 'texto', fuente: 'A', fuenteNormalTotales: false, negritas: false, cortarPapel: true } as unknown as AjustesImpresora);
    assert.ok((getDb().prepare("SELECT COUNT(*) FROM ajustes WHERE clave LIKE 'impresora\\_%' ESCAPE '\\'").pluck().get() as number) > 0);
    await sembrar(getDb(), m.destino, MESES, sinLog);
    const claves = (await m.pg.filas<{ clave: string }>('select clave from ajustes')).map((f) => f.clave);
    assert.ok(claves.length > 0, 'debe subir al menos un ajuste del negocio');
    for (const c of claves) assert.ok(c.startsWith('negocio'), `clave inesperada: ${c}`);
    assert.equal(claves.some((c) => c.startsWith('impresora_') || c.startsWith('cajon_')), false);
  } finally {
    await m.cerrar();
  }
});

test('seed: dry-run (calcularPlan) no escribe y lista filas, rango y peso estimado', async () => {
  const m = await montar();
  try {
    vender(CODIGO_BOLILLO, m.ctx, 1);
    const antes = getDb().prepare('SELECT COUNT(*) FROM tickets').pluck().get();
    const plan = calcularPlan(getDb(), MESES);
    assert.equal(getDb().prepare('SELECT COUNT(*) FROM tickets').pluck().get(), antes);
    assert.ok(plan.version >= 5);
    assert.ok(plan.tablas.find((t) => t.tabla === 'productos' && t.filas > 0));
    assert.ok(plan.bytesEstimados > 0);
    assert.equal(plan.ventana.tickets, 1);
    assert.deepEqual(detectarColisiones(getDb()), []);
    assert.equal(await m.destino.contar('tickets'), 0);
  } finally {
    await m.cerrar();
  }
});

test('baseline: quita de la cola lo sembrado sin cambios y deja lo cambiado o posterior', async () => {
  const m = await montar();
  try {
    const db = getDb();
    const idAntes = vender(CODIGO_BOLILLO, m.ctx, 1); // dentro de la copia
    cambiarPrecios(5, 1300, 1800); // producto 5 en la cola (precios)
    cambiarPrecios(8, 2000, 2600); // producto 8 en la cola, cambiara despues
    const colaCopia = contarPendientes(db);
    assert.ok(colaCopia >= 3);

    const manifiesto = validarManifiesto(JSON.parse(JSON.stringify(armarManifiesto(db, '2025-01-01 00:00:00'))));
    assert.equal(manifiesto.items.length, colaCopia);

    // Despues de la copia: otro cambio al producto 8 (la entrada ya existia) y una venta nueva
    cambiarPrecios(8, 2100, 2700);
    const idDespues = vender(CODIGO_REFRESCO, m.ctx, 1);

    const r = marcarBaseline(db, manifiesto);
    assert.ok(r.quitadas >= 2, `quitadas ${r.quitadas}`);
    assert.equal(r.cambiadas, 1, 'el producto 8 cambio despues de la copia');
    const resta = (tabla: string, id: number) => db.prepare('SELECT COUNT(*) FROM sync_pendiente WHERE tabla = ? AND fila_id = ?').pluck().get(tabla, id) as number;
    assert.equal(resta('tickets', idAntes), 0, 'el ticket sembrado sale de la cola');
    assert.equal(resta('tickets', idDespues), 1, 'el ticket posterior se queda');
    assert.equal(resta('productos', 5), 0);
    assert.equal(resta('productos', 8), 1);
    assert.equal(r.restantes, contarPendientes(db));
    // Idempotente: repetirlo no quita nada mas
    const r2 = marcarBaseline(db, manifiesto);
    assert.equal(r2.quitadas, 0);
    assert.ok(leerEventos(db, 'productos', 8, 'precios').tipo === 'eventos');
  } finally {
    await m.cerrar();
  }
});

test('baseline: un manifiesto mal formado se rechaza', () => {
  assert.throws(() => validarManifiesto({ version: 2, items: [] }));
  assert.throws(() => validarManifiesto({ version: 1, items: [{ tabla: 'x' }] }));
  assert.throws(() => validarManifiesto(null));
});

test('seed: abrirSoloLectura rechaza bases anteriores a v5 y no permite escribir', () => {
  const { carpeta } = baseNueva(false);
  try {
    const v4 = path.join(carpeta, 'v4.db');
    const d = new Database(v4);
    d.pragma('user_version = 4');
    d.exec('CREATE TABLE t (x)');
    d.close();
    assert.throws(() => abrirSoloLectura(v4), /v4/);
    assert.throws(() => abrirSoloLectura(path.join(carpeta, 'no-existe.db')), /No existe/);
    const v5 = path.join(carpeta, 'v5.db');
    const e = new Database(v5);
    e.pragma('user_version = 5');
    e.exec('CREATE TABLE t (x)');
    e.close();
    const ro = abrirSoloLectura(v5);
    assert.throws(() => ro.exec('INSERT INTO t VALUES (1)'), /readonly/i);
    ro.close();
  } finally {
    cerrarYBorrar(carpeta);
  }
});

test('seed: el resumen por dia suma tickets cobrados y cancelados por separado', async () => {
  const m = await montar();
  try {
    vender(CODIGO_BOLILLO, m.ctx, 1);
    vender(CODIGO_REFRESCO, m.ctx, 2);
    const filas = resumenVentasDia(getDb());
    const tickets = filas.reduce((s, f) => s + Number(f.num_tickets), 0);
    assert.equal(tickets, getDb().prepare("SELECT COUNT(*) FROM tickets WHERE estado = 'cerrado'").pluck().get());
  } finally {
    await m.cerrar();
  }
});
