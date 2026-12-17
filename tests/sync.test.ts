// Fase 3: worker de solo subida contra un servidor simulado (PGlite con las migraciones reales de supabase/).
// Cubre: payload_hash identico al del servidor, reloj, lotes y orden, ediciones en vuelo, ficha+precios, exclusiones,
// identidad de la terminal, renovacion de token, backoff y errores criticos. Todo sobre bases temporales.
process.env.TZ = 'America/Mexico_City'; // la hora de pared de la PC de las pruebas = la de la tienda
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { getDb } from '../electron/db/connection';
import { identidadActual } from '../electron/db/identidad';
import { abrirTurno, turnoAbierto } from '../electron/db/repositories/turnos';
import { agregarPorCodigo, cobrarTicket, nuevoTicket, obtenerTicket } from '../electron/db/repositories/tickets';
import { autenticar, permisosDe } from '../electron/db/repositories/usuarios';
import { cambiarPrecios, guardarProducto, obtenerProducto, registrarEntradaCompra } from '../electron/db/repositories/productos';
import { escribirAjustesImpresora, escribirNegocio } from '../electron/db/repositories/ajustes';
import { cargarIdentidadTerminal, rutaTerminal } from '../electron/main/terminal';
import { cerrarSesion, iniciarSesion } from '../electron/main/session';
import { exigirLlavePublica, type ConfigSync } from '../electron/main/configSync';
import { ErrorSesion, SesionSync, type AlmacenSesion } from '../electron/main/sync/authSync';
import type { TokensAuth } from '../electron/main/sync/clienteSupabase';
import { armarLote, aplicarResultados, contarPendientes, TAMANO_LOTE } from '../electron/main/sync/armarLote';
import { eventoTicket, leerEventos } from '../electron/main/sync/agregados';
import { hashPayload, textoCanonico } from '../electron/main/sync/hashPayload';
import { MotorSync, esperaBackoffMs, BACKOFF_MAX_MS, BACKOFF_MIN_MS } from '../electron/main/sync/motor';
import { desfaseRelojSeg, relojDesfasado, UMBRAL_DESFASE_SEG } from '../electron/main/sync/reloj';
import { crearAlmacenArchivo, type Cifrador } from '../electron/main/sync/almacenSesion';
import { baseNueva, cerrarYBorrar } from './ayudas';
import { Pg, ServidorSimulado } from './ayudasPg';
import type { ProductoGuardarInput } from '../src/types/pos';

const CODIGO_BOLILLO = '2000000000039';
const CODIGO_REFRESCO = '2000000000053';

function entorno() {
  const { carpeta } = baseNueva(true);
  const userData = path.join(carpeta, 'userData');
  fs.mkdirSync(userData);
  fs.writeFileSync(rutaTerminal(userData), JSON.stringify({ terminal_id: 0, caja_id: 1, serie: 'A' }));
  const e = cargarIdentidadTerminal(userData);
  assert.equal(e.error, null);
  const u = autenticar('admin', 'admin123');
  iniciarSesion(u, permisosDe(u.id));
  const t = turnoAbierto(1) ?? abrirTurno(1, u.id, 0);
  // Los datos demo no son cambios del usuario: la cola arranca vacia
  getDb().exec('DELETE FROM sync_pendiente');
  return { carpeta, userData, ctx: { turnoId: t.id, usuarioId: u.id }, usuarioId: u.id };
}

function vender(codigo: string, ctx: { turnoId: number; usuarioId: number }, cantidad = 1) {
  const r = agregarPorCodigo(null, codigo, cantidad, ctx);
  assert.equal(r.tipo, 'agregado');
  if (r.tipo !== 'agregado') throw new Error('no se agrego');
  const total = obtenerTicket(r.ticket.id).totales.totalCentavos;
  return cobrarTicket({ ticketId: r.ticket.id, pagos: [{ metodo: 'efectivo', montoCentavos: total, recibidoCentavos: total }], clienteId: null }, ctx);
}

const pendientes = () => contarPendientes(getDb());
const pendientesDe = (tabla: string) => getDb().prepare('SELECT COUNT(*) FROM sync_pendiente WHERE tabla = ?').pluck().get(tabla) as number;

function config(url: string): ConfigSync {
  return { habilitado: true, entorno: 'staging', url, publishable_key: 'p'.repeat(40), correo: 'caja0@ejemplo.mx' };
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

interface Montaje {
  carpeta: string;
  ctx: { turnoId: number; usuarioId: number };
  usuarioId: number;
  pg: Pg;
  srv: ServidorSimulado;
  sesion: SesionSync;
  almacen: ReturnType<typeof almacenEnMemoria>;
  motor: MotorSync;
  reloj: { ms: number };
  cerrar: () => Promise<void>;
}

async function montar(terminalCuenta: number | null = 0): Promise<Montaje> {
  const { carpeta, ctx, usuarioId } = entorno();
  const pg = await Pg.crear();
  const reloj = { ms: Date.now() };
  const srv = new ServidorSimulado(pg, { 'caja0@ejemplo.mx': { password: 'clave-buena', terminalId: terminalCuenta } });
  srv.ahoraMs = () => reloj.ms;
  srv.ahoraServidorMs = () => reloj.ms;
  const cfg = config(srv.url);
  const almacen = almacenEnMemoria();
  const sesion = new SesionSync({
    config: () => cfg,
    almacen,
    terminalLocal: () => identidadActual()?.terminalId ?? null,
    fetchFn: srv.fetch as typeof fetch,
    ahoraMs: () => reloj.ms,
  });
  const motor = new MotorSync({
    db: getDb,
    config: () => cfg,
    sesion: () => sesion,
    identidad: identidadActual,
    fetchFn: srv.fetch as typeof fetch,
    ahoraMs: () => reloj.ms,
    aleatorio: () => 0.5,
  });
  return {
    carpeta, ctx, usuarioId, pg, srv, sesion, almacen, motor, reloj,
    cerrar: async () => {
      motor.detener();
      cerrarSesion();
      await pg.cerrar();
      cerrarYBorrar(carpeta);
    },
  };
}

async function conectar(m: Montaje): Promise<void> {
  await m.sesion.iniciar('caja0@ejemplo.mx', 'clave-buena');
}

// ---------------------------------------------------------------------
// payload_hash compartido
// ---------------------------------------------------------------------
test('payload_hash: el helper compartido coincide con _hash() de Postgres (tickets, kardex y casos limite)', async () => {
  const m = await montar();
  try {
    vender(CODIGO_BOLILLO, m.ctx, 2);
    vender(CODIGO_REFRESCO, m.ctx, 1);
    const ids = getDb().prepare("SELECT id FROM tickets WHERE estado = 'cerrado' ORDER BY id").pluck().all() as number[];
    for (const id of ids) {
      const l = eventoTicket(getDb(), id);
      assert.equal(l.tipo, 'eventos');
      if (l.tipo !== 'eventos') return;
      const ev = l.eventos[0];
      const esperado = await m.pg.uno<string>('select _hash($1::jsonb)', [JSON.stringify({ datos: ev.datos, hijos: ev.hijos })]);
      assert.equal(hashPayload({ datos: ev.datos, hijos: ev.hijos }), esperado);
    }
    // Casos limite del formato jsonb: llaves por longitud, exponentes, unicode, arreglos por texto
    const raros = { z: 1e-7, aa: -12.5, b: 'ñandú "q" \\ \n\té/', n: null, arr: [3, 1, 'b', 'a', { y: 1, x: [2, 1] }], vacio: {}, lista: [], grande: 1099511627777 };
    const pg = await m.pg.uno<string>('select _hash($1::jsonb)', [JSON.stringify(raros)]);
    assert.equal(hashPayload(raros), pg);
    assert.equal(textoCanonico({ b: 1, aa: 2 }), '{"b": 1, "aa": 2}');
  } finally {
    await m.cerrar();
  }
});

test('payload_hash: un ticket empujado por sync_push queda con el hash del helper y reenviarlo es duplicado_ok', async () => {
  const m = await montar();
  try {
    vender(CODIGO_BOLILLO, m.ctx, 1);
    const id = getDb().prepare("SELECT id FROM tickets WHERE estado = 'cerrado'").pluck().get() as number;
    const l = eventoTicket(getDb(), id);
    if (l.tipo !== 'eventos') throw new Error('sin eventos');
    const ev = l.eventos[0];
    const r1 = await m.pg.rpc('t0', 'sync_push', { p_lote: { eventos: [ev] } });
    assert.equal((r1.datos as { resultados: { resultado: string }[] }).resultados[0].resultado, 'ok');
    assert.equal(await m.pg.uno<string>('select payload_hash from tickets where id = $1', [id]), hashPayload({ datos: ev.datos, hijos: ev.hijos }));
    const r2 = await m.pg.rpc('t0', 'sync_push', { p_lote: { eventos: [ev] } });
    assert.equal((r2.datos as { resultados: { resultado: string }[] }).resultados[0].resultado, 'duplicado_ok');
  } finally {
    await m.cerrar();
  }
});

// ---------------------------------------------------------------------
// Reloj
// ---------------------------------------------------------------------
test('reloj: la diferencia CST/UTC no es un desfase; un reloj atrasado un dia si activa la alerta', () => {
  // 14:00 en la tienda (UTC-6) = 20:00 GMT
  const desfase = desfaseRelojSeg('2026-12-17 14:00:00', 'Thu, 17 Dec 2026 20:00:00 GMT');
  assert.ok(desfase !== null && Math.abs(desfase) < 60, `desfase ${desfase}`);
  assert.equal(relojDesfasado(desfase), false);
  const atrasado = desfaseRelojSeg('2026-12-16 14:00:00', 'Thu, 17 Dec 2026 20:00:00 GMT');
  assert.equal(atrasado, 86400);
  assert.equal(relojDesfasado(atrasado), true);
  // justo en el umbral de 5 min no alerta; un segundo despues si
  assert.equal(relojDesfasado(UMBRAL_DESFASE_SEG), false);
  assert.equal(relojDesfasado(UMBRAL_DESFASE_SEG + 1), true);
  assert.equal(relojDesfasado(-(UMBRAL_DESFASE_SEG + 1)), true);
  // El horario de verano no existe en CDMX desde 2022: un encabezado de verano tambien resulta en ~0 con UTC-6
  assert.equal(desfaseRelojSeg('2026-07-01 06:00:00', 'Wed, 01 Jul 2026 12:00:00 GMT'), 0);
  assert.equal(desfaseRelojSeg('x', 'basura'), null);
});

test('reloj: el motor manda desfase_reloj_seg y avisa solo cuando supera 5 min; nunca bloquea', async () => {
  const m = await montar();
  try {
    await conectar(m);
    m.srv.ahoraServidorMs = () => m.reloj.ms + 3 * 3600_000; // el servidor va 3 h adelante
    vender(CODIGO_BOLILLO, m.ctx, 1);
    await m.motor.ciclo(true);
    const est = m.motor.estado();
    assert.equal(est.relojDesfasado, true);
    assert.ok(est.desfaseSeg !== null && Math.abs(est.desfaseSeg - 3 * 3600) < 5);
    assert.equal(est.pendientes, 0, 'el desfase nunca bloquea el envio');
    const push = m.srv.llamadas.filter((l) => l.ruta.endsWith('sync_push')).at(-1);
    const lote = (push?.cuerpo as { p_lote: { desfase_reloj_seg: number } }).p_lote;
    assert.ok(Math.abs(lote.desfase_reloj_seg - 3 * 3600) < 5);
    assert.equal(await m.pg.uno<number>('select desfase_reloj_seg from sync_terminales where terminal_id = 0') >= 3 * 3600 - 5, true);
  } finally {
    await m.cerrar();
  }
});

// ---------------------------------------------------------------------
// Armado de lotes
// ---------------------------------------------------------------------
test('lotes: maximo 50 eventos, orden por dependencias y nunca tickets abiertos ni ajustes locales', async () => {
  const m = await montar();
  try {
    const db = getDb();
    // Mezcla: un borrador abierto, una venta, un producto, un ajuste de impresora (local) y uno del negocio
    nuevoTicket(m.ctx); // abierto: borrador local
    vender(CODIGO_BOLILLO, m.ctx, 1);
    cambiarPrecios(5, 1400, 1900);
    escribirNegocio({ nombre: 'Abarrotes Prueba', rfc: '', direccion: '', telefono: '', mensajePie: '' });
    escribirAjustesImpresora({ tipo: 'archivo', destino: 'x.bin', anchoPapel: 80, columnas: 48, tamanoFuente: 12, modo: 'escpos', fuente: 'Consolas', fuenteNormalTotales: false, negritas: false, cortarPapel: true } as unknown as Parameters<typeof escribirAjustesImpresora>[0]);
    // Un abierto jamas debe estar en la cola; aun si alguien lo metiera a mano, el armado lo descarta
    const abierto = db.prepare("SELECT id FROM tickets WHERE estado = 'abierto'").pluck().get() as number;
    db.prepare("INSERT OR IGNORE INTO sync_pendiente (tabla, fila_id) VALUES ('tickets', ?)").run(abierto);
    const filaImpresora = db.prepare("SELECT rowid FROM ajustes WHERE clave LIKE 'impresora\\_%' ESCAPE '\\' LIMIT 1").pluck().get() as number | undefined;
    if (filaImpresora !== undefined) db.prepare("INSERT OR IGNORE INTO sync_pendiente (tabla, fila_id) VALUES ('ajustes', ?)").run(filaImpresora);

    const lote = armarLote(db);
    const tablas = lote.items.map((i) => i.tabla);
    assert.ok(!lote.eventos.some((e) => e.tabla === 'tickets' && e.id === abierto), 'ticket abierto en el lote');
    assert.ok(!lote.eventos.some((e) => e.tabla === 'ajustes' && /^(impresora|cajon)_/.test(String(e.clave))), 'ajuste local en el lote');
    assert.equal(
      db.prepare("SELECT COUNT(*) FROM sync_pendiente WHERE (tabla = 'tickets' AND fila_id = ?)").pluck().get(abierto),
      0,
      'la entrada del borrador debio quitarse de la cola',
    );
    // Orden FK: ajustes -> productos -> turnos -> tickets -> historial
    const orden = ['ajustes', 'usuarios', 'marcas', 'departamentos', 'proveedores', 'productos_familia', 'productos', 'clientes', 'turnos_caja', 'movimientos_caja', 'abonos_clientes', 'tickets', 'devoluciones', 'historial_inventario'];
    const posiciones = tablas.map((t) => orden.indexOf(t));
    assert.deepEqual(posiciones, [...posiciones].sort((a, b) => a - b), `orden incorrecto: ${tablas.join(', ')}`);
    assert.ok(tablas.includes('ajustes') && tablas.includes('productos') && tablas.includes('tickets'));
    assert.ok(lote.eventos.length <= TAMANO_LOTE);
    // inventario_actual nunca viaja
    for (const e of lote.eventos.filter((x) => x.tabla === 'productos')) assert.equal('inventario_actual' in e.datos, false);

    // Muchas ventas: el lote se parte en tandas de <= 50
    for (let i = 0; i < 60; i++) vender(CODIGO_BOLILLO, m.ctx, 1);
    const grande = armarLote(db);
    assert.ok(grande.eventos.length <= TAMANO_LOTE && grande.eventos.length > 10);
  } finally {
    await m.cerrar();
  }
});

test('producto con alcance ficha sube tambien precios; con alcance precios solo precios', async () => {
  const m = await montar();
  try {
    const db = getDb();
    const p = obtenerProducto(5);
    // Edita nombre y precio a la vez: la cola solo recuerda 'ficha'
    const input = inputDe(p, { sabor: 'Nuevo sabor', precioVentaCentavos: p.precioVentaCentavos + 300 });
    guardarProducto(input, m.usuarioId);
    assert.equal(db.prepare("SELECT alcance FROM sync_pendiente WHERE tabla = 'productos' AND fila_id = 5").pluck().get(), 'ficha');
    const l = leerEventos(db, 'productos', 5, 'ficha');
    assert.equal(l.tipo, 'eventos');
    if (l.tipo !== 'eventos') return;
    assert.deepEqual(l.eventos.map((e) => e.alcance), ['ficha', 'precios']);
    assert.equal((l.eventos[1].datos as { precio_venta_centavos: number }).precio_venta_centavos, p.precioVentaCentavos + 300);
    assert.ok(l.eventos[0].hijos && 'codigos' in l.eventos[0].hijos);
    assert.equal(l.eventos[1].hijos, undefined);
    const soloPrecios = leerEventos(db, 'productos', 5, 'precios');
    assert.equal(soloPrecios.tipo === 'eventos' && soloPrecios.eventos.length, 1);

    // De punta a punta: el precio nuevo llega a la nube junto con la ficha
    await conectar(m);
    await m.motor.ciclo(true);
    assert.equal(pendientes(), 0);
    assert.equal(await m.pg.uno<number>('select precio_venta_centavos from productos where id = 5'), p.precioVentaCentavos + 300);
    assert.equal(await m.pg.uno<string>('select sabor from productos where id = 5'), 'Nuevo sabor');
  } finally {
    await m.cerrar();
  }
});

function inputDe(p: ReturnType<typeof obtenerProducto>, cambios: Partial<ProductoGuardarInput> = {}): ProductoGuardarInput {
  return {
    id: p.id, familiaId: p.familiaId, nombre: p.nombre, marcaId: p.marcaId, departamentoId: p.departamentoId, tipoVenta: p.tipoVenta,
    unidadMedidaId: p.unidadMedidaId, controlaInventario: p.controlaInventario, presentacionCantidad: p.presentacionCantidad,
    presentacionUnidad: p.presentacionUnidad, presentacion: p.presentacionCantidad === null ? p.presentacion : null, sabor: p.sabor,
    precioCostoCentavos: p.precioCostoCentavos, precioVentaCentavos: p.precioVentaCentavos, precioMayoreoCentavos: p.precioMayoreoCentavos,
    cantidadMayoreo: p.cantidadMayoreo, inventarioMinimo: p.inventarioMinimo, esAccesoRapido: p.esAccesoRapido, activo: p.activo,
    impuestoIds: p.impuestoIds, codigos: p.codigos.map((c) => ({ ...c })), ...cambios,
  };
}

// ---------------------------------------------------------------------
// Ediciones en vuelo
// ---------------------------------------------------------------------
test('una edicion hecha mientras viaja el lote NO se pierde: la entrada se queda en la cola', async () => {
  const m = await montar();
  try {
    const db = getDb();
    cambiarPrecios(5, 1400, 1900);
    const lote = armarLote(db);
    assert.equal(lote.items.length, 1);
    // ...el lote "viaja" y, mientras tanto, el cajero cambia el precio otra vez
    cambiarPrecios(5, 1400, 2100);
    assert.equal(pendientes(), 1, 'el trigger no duplica la entrada: sigue siendo una sola');
    const respuesta = lote.eventos.map((_e, indice) => ({ indice, resultado: 'ok' as const }));
    const balance = aplicarResultados(db, lote, respuesta);
    assert.equal(balance.cambiadasEnVuelo, 1);
    assert.equal(balance.confirmados, 0);
    assert.equal(pendientes(), 1, 'la edicion nueva sigue pendiente');
    // El siguiente envio ya lleva el precio nuevo y esta vez si se confirma
    const lote2 = armarLote(db);
    assert.equal((lote2.eventos[0].datos as { precio_venta_centavos: number }).precio_venta_centavos, 2100);
    aplicarResultados(db, lote2, lote2.eventos.map((_e, indice) => ({ indice, resultado: 'ok' as const })));
    assert.equal(pendientes(), 0);

    // Sin cambios en vuelo la entrada si sale
    cambiarPrecios(5, 1400, 2200);
    const lote3 = armarLote(db);
    aplicarResultados(db, lote3, lote3.eventos.map((_e, indice) => ({ indice, resultado: 'duplicado_ok' as const })));
    assert.equal(pendientes(), 0);
  } finally {
    await m.cerrar();
  }
});

test('promover precios -> ficha en vuelo tambien cuenta como cambio', async () => {
  const m = await montar();
  try {
    const db = getDb();
    cambiarPrecios(5, 1400, 1900); // alcance 'precios'
    const lote = armarLote(db);
    guardarProducto(inputDe(obtenerProducto(5), { sabor: 'Cambio de ficha' }), m.usuarioId); // promueve a 'ficha'
    const balance = aplicarResultados(db, lote, lote.eventos.map((_e, indice) => ({ indice, resultado: 'ok' as const })));
    assert.equal(balance.cambiadasEnVuelo, 1);
    assert.equal(pendientesDe('productos'), 1);
    assert.equal(db.prepare("SELECT alcance FROM sync_pendiente WHERE tabla = 'productos'").pluck().get(), 'ficha');
  } finally {
    await m.cerrar();
  }
});

// ---------------------------------------------------------------------
// Resultados del servidor
// ---------------------------------------------------------------------
test('error del servidor: la entrada se queda, se anota y no se descarta la venta; id duplicado con otro hash bloquea', async () => {
  const m = await montar();
  try {
    await conectar(m);
    vender(CODIGO_BOLILLO, m.ctx, 1);
    const id = getDb().prepare("SELECT id FROM tickets WHERE estado = 'cerrado'").pluck().get() as number;
    // El servidor ya tiene ese id con OTRO contenido: caso critico (contador atrasado tras restaurar un respaldo)
    const l = eventoTicket(getDb(), id);
    if (l.tipo !== 'eventos') throw new Error('sin eventos');
    await m.pg.rpc('t0', 'sync_push', { p_lote: { eventos: [l.eventos[0]] } });
    await m.pg.db.query("update tickets set payload_hash = 'otro-contenido' where id = $1", [id]);
    getDb().prepare("INSERT OR IGNORE INTO sync_pendiente (tabla, fila_id) VALUES ('tickets', ?)").run(id);

    await m.motor.ciclo(true);
    assert.equal(m.motor.faseActual, 'bloqueado');
    assert.match(m.motor.estado().mensaje ?? '', /detenida/i);
    assert.equal(pendientesDe('tickets'), 1, 'la venta NO se descarta');
    const errores = m.motor.estado().conflictos.filter((c) => c.esError);
    assert.equal(errores.length, 1);
    assert.match(errores[0].tipo, /id_duplicado_hash_distinto/);
    // Bloqueado: un ciclo normal no vuelve a intentarlo hasta que el administrador reintente
    const llamadas = m.srv.llamadas.length;
    await m.motor.ciclo();
    assert.equal(m.srv.llamadas.length, llamadas);
  } finally {
    await m.cerrar();
  }
});

test('conflicto del servidor: se guarda en sync_conflictos local y la entrada sale de la cola', async () => {
  const m = await montar();
  try {
    const db = getDb();
    cambiarPrecios(5, 1400, 1900);
    const lote = armarLote(db);
    const balance = aplicarResultados(db, lote, [{ indice: 0, resultado: 'conflicto', codigo: 'variante_duplicada', detalle: 'Ya existe el producto 99' }]);
    assert.equal(balance.conflictos, 1);
    assert.equal(pendientes(), 0);
    const c = db.prepare("SELECT tipo, detalle, resuelto FROM sync_conflictos WHERE tabla = 'productos'").get() as { tipo: string; detalle: string; resuelto: number };
    assert.equal(c.tipo, 'variante_duplicada');
    assert.match(c.detalle, /99/);
    assert.equal(c.resuelto, 0);
    m.motor.marcarConflictoRevisado(db.prepare('SELECT id FROM sync_conflictos').pluck().get() as number);
    assert.equal(m.motor.estado().conflictos.length, 0);
  } finally {
    await m.cerrar();
  }
});

// ---------------------------------------------------------------------
// Sesion e identidad
// ---------------------------------------------------------------------
test('identidad: si app_metadata.terminal_id del JWT no es el de terminal.json, no se guarda ni se sube nada', async () => {
  const m = await montar(1); // la cuenta de la nube es de la terminal 1; esta PC es la 0
  try {
    vender(CODIGO_BOLILLO, m.ctx, 1);
    await assert.rejects(conectar(m), (e: unknown) => e instanceof ErrorSesion && e.codigo === 'terminal_distinta' && /terminal 1.*terminal 0/.test(e.message));
    assert.equal(m.almacen.contenido, null, 'no debe guardarse una sesion de otra terminal');
    assert.equal(m.sesion.hayTokens(), false);
    await m.motor.ciclo(true);
    assert.equal(m.srv.llamadas.filter((l) => l.ruta.includes('sync_push')).length, 0);
    assert.equal(pendientes() > 0, true);
  } finally {
    await m.cerrar();
  }
});

test('identidad: una cuenta sin terminal_id (aunque este en user_metadata) no inicia', async () => {
  const m = await montar(null);
  try {
    await assert.rejects(conectar(m), (e: unknown) => e instanceof ErrorSesion && e.codigo === 'sin_terminal');
  } finally {
    await m.cerrar();
  }
});

test('identidad: si cambia terminal.json con una sesion ya guardada, el motor se bloquea y no sube', async () => {
  const m = await montar();
  try {
    await conectar(m);
    vender(CODIGO_BOLILLO, m.ctx, 1);
    const real = identidadActual();
    assert.ok(real);
    // La sesion guardada es de la terminal 0, pero esta PC pasa a ser la 5
    const otraSesion = new SesionSync({ config: () => config(m.srv.url), almacen: m.almacen, terminalLocal: () => 5, fetchFn: m.srv.fetch as typeof fetch });
    const motor = new MotorSync({ db: getDb, config: () => config(m.srv.url), sesion: () => otraSesion, identidad: identidadActual, fetchFn: m.srv.fetch as typeof fetch });
    await motor.ciclo(true);
    assert.equal(motor.faseActual, 'bloqueado');
    assert.match(motor.estado().mensaje ?? '', /terminal 0.*terminal 5/);
    assert.equal(m.srv.llamadas.filter((l) => l.ruta.includes('sync_push')).length, 0);
  } finally {
    await m.cerrar();
  }
});

test('llaves de servicio: se rechazan en cualquier formato', () => {
  assert.throws(() => exigirLlavePublica('sb_secret_' + 'a'.repeat(30)));
  const jwt = (role: string) => `e30.${Buffer.from(JSON.stringify({ role })).toString('base64url')}.firma`;
  assert.throws(() => exigirLlavePublica(jwt('service_role')), /service_role/);
  assert.doesNotThrow(() => exigirLlavePublica(jwt('anon')));
  assert.doesNotThrow(() => exigirLlavePublica('sb_publishable_' + 'a'.repeat(30)));
});

test('sesion cifrada: el almacen no escribe en claro y la contrasena nunca se guarda', async () => {
  const m = await montar();
  try {
    const ruta = path.join(m.carpeta, 'sync-sesion.bin');
    // Cifrador de pruebas que se reconoce a simple vista (si el archivo contuviera el token en claro, se veria)
    const cifrador: Cifrador = {
      disponible: () => true,
      cifrar: (t) => Buffer.from(t, 'utf8').reverse(),
      descifrar: (d) => Buffer.from(d).reverse().toString('utf8'),
    };
    const almacen = crearAlmacenArchivo(ruta, cifrador);
    const sesion = new SesionSync({ config: () => config(m.srv.url), almacen, terminalLocal: () => 0, fetchFn: m.srv.fetch as typeof fetch });
    await sesion.iniciar('caja0@ejemplo.mx', 'clave-buena');
    const bruto = fs.readFileSync(ruta, 'latin1');
    assert.equal(bruto.includes('refresh-0'), false, 'el refresh_token no debe estar en claro');
    assert.equal(bruto.includes('clave-buena'), false, 'la contrasena no se guarda');
    // Otra instancia (reinicio de PePOS) recupera la sesion sin volver a pedir contrasena
    const reinicio = new SesionSync({ config: () => config(m.srv.url), almacen: crearAlmacenArchivo(ruta, cifrador), terminalLocal: () => 0, fetchFn: m.srv.fetch as typeof fetch });
    assert.equal(reinicio.hayTokens(), true);
    // Sin cifrado disponible no se escribe nada
    const sinCifrado = crearAlmacenArchivo(path.join(m.carpeta, 'otro.bin'), { ...cifrador, disponible: () => false });
    sinCifrado.guardar({ access_token: 'a', refresh_token: 'b', expira_en: 1, terminal_id: 0 });
    assert.equal(fs.existsSync(path.join(m.carpeta, 'otro.bin')), false);
  } finally {
    await m.cerrar();
  }
});

test('token: se renueva antes de expirar y ante un 401 se reintenta una sola vez', async () => {
  const m = await montar();
  try {
    await conectar(m);
    // Casi vencido: la siguiente llamada renueva primero
    m.reloj.ms += 3600_000 - 30_000;
    vender(CODIGO_BOLILLO, m.ctx, 1);
    await m.motor.ciclo(true);
    assert.ok(m.srv.renovaciones >= 1, 'debio renovar antes de expirar');
    assert.equal(pendientes(), 0);

    // 401 en el RPC: renueva y reintenta
    vender(CODIGO_BOLILLO, m.ctx, 1);
    const antes = m.srv.renovaciones;
    m.srv.caducarToken = true;
    await m.motor.ciclo(true);
    assert.equal(m.srv.renovaciones, antes + 1);
    assert.equal(pendientes(), 0);
  } finally {
    await m.cerrar();
  }
});

// ---------------------------------------------------------------------
// Red
// ---------------------------------------------------------------------
test('backoff: 500, 429 o sin red no pierden pendientes y reintentan con espera creciente', async () => {
  const m = await montar();
  try {
    await conectar(m);
    vender(CODIGO_BOLILLO, m.ctx, 1);
    const antes = pendientes();
    assert.ok(antes > 0);

    for (const falla of [500, 429, 'red'] as const) {
      m.srv.falla = { tipo: falla };
      await m.motor.ciclo(true);
      assert.equal(m.motor.faseActual, 'sin_red', `con ${falla}`);
      assert.equal(pendientes(), antes, 'no se pierde nada');
      assert.ok((m.motor.estado().proximoIntentoEnSeg ?? 0) >= BACKOFF_MIN_MS / 1000 - 1);
    }
    // Mientras dura la espera, un ciclo automatico no toca la red
    const llamadas = m.srv.llamadas.length;
    await m.motor.ciclo(false);
    assert.equal(m.srv.llamadas.length, llamadas);

    // Vuelve la red y pasa la espera: se vacia la cola
    m.srv.falla = null;
    m.reloj.ms += BACKOFF_MAX_MS + 1000;
    await m.motor.ciclo(false);
    assert.equal(m.motor.faseActual, 'al_dia');
    assert.equal(pendientes(), 0);
    assert.equal(await m.pg.uno<number>('select count(*)::int from tickets'), 1);
  } finally {
    await m.cerrar();
  }
});

test('esperaBackoffMs: crece de 5 s a 5 min con jitter acotado', () => {
  const sinJitter = (n: number) => esperaBackoffMs(n, () => 0.5);
  assert.equal(sinJitter(1), 5000);
  assert.equal(sinJitter(2), 10000);
  assert.equal(sinJitter(3), 20000);
  assert.equal(sinJitter(20), BACKOFF_MAX_MS);
  for (let n = 1; n <= 12; n++) {
    for (const r of [0, 0.5, 0.999]) {
      const v = esperaBackoffMs(n, () => r);
      assert.ok(v >= BACKOFF_MIN_MS && v <= BACKOFF_MAX_MS, `n=${n} r=${r} -> ${v}`);
    }
  }
});

test('cerrar PePOS cancela el envio en vuelo al instante y la cola queda intacta', async () => {
  const m = await montar();
  try {
    await conectar(m);
    vender(CODIGO_BOLILLO, m.ctx, 1);
    const antes = pendientes();
    // Servidor "colgado": nunca responde hasta que se cancela
    m.srv.fetch = (async (_u: unknown, init?: RequestInit) =>
      new Promise((_res, rej) => {
        init?.signal?.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')));
      })) as typeof m.srv.fetch;
    // El motor y la sesion toman el fetch en su construccion: se reconstruyen con el colgado
    const cfg = config(m.srv.url);
    const sesion = new SesionSync({ config: () => cfg, almacen: m.almacen, terminalLocal: () => 0, fetchFn: m.srv.fetch as typeof fetch, ahoraMs: () => m.reloj.ms });
    const motor = new MotorSync({ db: getDb, config: () => cfg, sesion: () => sesion, identidad: identidadActual, fetchFn: m.srv.fetch as typeof fetch, ahoraMs: () => m.reloj.ms });
    const inicio = Date.now();
    const ciclo = motor.ciclo(true);
    setTimeout(() => motor.detener(), 50);
    await ciclo;
    assert.ok(Date.now() - inicio < 1500, 'cerrar no debe esperar a la red');
    assert.equal(pendientes(), antes);
  } finally {
    await m.cerrar();
  }
});

// ---------------------------------------------------------------------
// De punta a punta
// ---------------------------------------------------------------------
test('punta a punta: venta + entrada + cambio de precio suben, actualizan existencias y vacian la cola', async () => {
  const m = await montar();
  try {
    const db = getDb();
    await conectar(m);
    // Estado base en la nube: los productos existen (carga inicial simplificada)
    for (const id of [3, 5, 8]) {
      const l = leerEventos(db, 'productos', id, 'ficha');
      if (l.tipo === 'eventos') await m.pg.rpc('servicio', 'sync_push', { p_lote: { terminal_origen: 0, eventos: l.eventos } });
    }
    await m.pg.db.query("insert into existencias (producto_id, cantidad) values (3, 120), (8, 20) on conflict do nothing");
    db.exec('DELETE FROM sync_pendiente');

    vender(CODIGO_BOLILLO, m.ctx, 2); // producto 3: -2
    registrarEntradaCompra(8, 12, null, 'compra', m.usuarioId); // producto 8: +12
    cambiarPrecios(5, 1400, 1950);
    assert.ok(pendientes() >= 4);

    await m.motor.ciclo(true);
    assert.equal(m.motor.faseActual, 'al_dia');
    assert.equal(pendientes(), 0);
    assert.equal(await m.pg.uno<number>('select count(*)::int from tickets'), 1);
    assert.equal(await m.pg.uno<number>('select cantidad::float from existencias where producto_id = 3'), 118);
    assert.equal(await m.pg.uno<number>('select cantidad::float from existencias where producto_id = 8'), 32);
    assert.equal(await m.pg.uno<number>('select precio_venta_centavos from productos where id = 5'), 1950);
    assert.equal(await m.pg.uno<number>('select count(*)::int from sync_conflictos'), 0);
    assert.ok(m.motor.estado().ultimoOk);
    // sync_uso_espacio se consulto al arrancar el ciclo
    assert.ok(m.motor.estado().uso && m.motor.estado().uso!.dbBytes > 0);
    // Nada de lo local viajo
    assert.equal(await m.pg.uno<number>("select count(*)::int from ajustes where clave like 'impresora%' or clave like 'cajon%'"), 0);
  } finally {
    await m.cerrar();
  }
});

test('con la cola vacia el ciclo no envia nada: solo sondea con un sync_pull por ciclo', async () => {
  const m = await montar();
  try {
    await conectar(m);
    await m.motor.ciclo(true); // mide uso/reloj, verifica la terminal y registra la epoca (un lote vacio)
    const antes = m.srv.llamadas.length;
    await m.motor.ciclo(false);
    await m.motor.ciclo(false);
    const nuevas = m.srv.llamadas.slice(antes).map((l) => l.ruta.split('/').pop());
    assert.deepEqual(nuevas, ['sync_pull', 'sync_pull'], 'sin cola: ni sync_push ni sync_estado_terminal, solo el sondeo');
    assert.equal(m.motor.faseActual, 'al_dia');
  } finally {
    await m.cerrar();
  }
});
