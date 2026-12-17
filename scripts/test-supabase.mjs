// Pruebas de integracion del backend de sincronizacion (supabase/migrations/0001..0005).
//
//   node scripts/test-supabase.mjs --local     Postgres real en WASM (PGlite) con las migraciones: sin red ni credenciales
//   node scripts/test-supabase.mjs             pepos-staging por REST con JWTs reales (lee .env.staging.local)
//   --sin-limpieza                             no corre pruebas_limpiar() al terminar (para inspeccionar a mano)
//
// Variables de .env.staging.local (nunca se commitea; ver supabase/README.md):
//   PEPOS_ENTORNO_PRUEBAS=staging     confirmacion explicita: las pruebas borran datos viejos (purga) y datos de prueba
//   SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY (esta ultima SOLO para esta prueba, desde tu PC)
//   PEPOS_T0_EMAIL / PEPOS_T0_PASSWORD               usuario con app_metadata.terminal_id = 0
//   PEPOS_T1_EMAIL / PEPOS_T1_PASSWORD               usuario con app_metadata.terminal_id = 1
//   PEPOS_SIN_TERMINAL_EMAIL / _PASSWORD             usuario SIN app_metadata.terminal_id (con user_metadata.terminal_id = 0)
//   PEPOS_WEB_EMAIL / PEPOS_WEB_PASSWORD             usuario de la app web con app_metadata.rol_web = 'dueno' (opcional pero recomendado)
//
// Todos los datos de prueba llevan ids con el bit 39 del contador encendido: pruebas_limpiar() los reconoce.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crearBackendLocal, crearBackendStaging } from './lib/backends-supabase.mjs';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const local = process.argv.includes('--local');
const limpiar = !process.argv.includes('--sin-limpieza');

if (!local) {
  const archivo = path.join(raiz, '.env.staging.local');
  if (!fs.existsSync(archivo)) {
    console.error('No existe .env.staging.local. Copia supabase/env.staging.ejemplo a .env.staging.local en la raiz del repo y llena las variables');
    console.error('(o corre con --local para probar contra Postgres en WASM sin credenciales). Guia: supabase/README.md');
    process.exit(2);
  }
  process.loadEnvFile(archivo);
  if (process.env.PEPOS_ENTORNO_PRUEBAS !== 'staging') {
    console.error('Falta PEPOS_ENTORNO_PRUEBAS=staging en .env.staging.local: estas pruebas purgan y borran datos; nunca contra produccion.');
    process.exit(2);
  }
}

// ---------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------
const N40 = 2 ** 40;
const M39 = 2 ** 39;
const RUN = Math.floor(Math.random() * 9_000_000) + 1;          // distingue corridas (ids y folios)
const contador = [0, 0];
const nid = (t) => t * N40 + M39 + RUN * 1000 + ++contador[t];   // id global de la terminal t, marcado como de prueba
const CAJA = [M39 + RUN * 1000 + 998, M39 + RUN * 1000 + 999];
const SERIE = 'ZT';
let folioSig = RUN * 10;

const pad = (n) => String(n).padStart(2, '0');
const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const BASE = new Date(); BASE.setHours(12, 0, 0, 0);                        // "TC": hora del conteo, hoy 12:00
const en = (minutos) => fmt(new Date(BASE.getTime() + minutos * 60_000));
const fechaDe = (s) => s.slice(0, 10);
const HOY = fechaDe(en(0));
const VIEJO = new Date(BASE); VIEJO.setMonth(VIEJO.getMonth() - 14);          // mas de 13 meses
const FECHA_VIEJA = fmt(VIEJO);

let be;
const resultados = [];
async function paso(titulo, fn) {
  try {
    await fn();
    resultados.push({ titulo, ok: true });
    console.log(`  ✓ ${titulo}`);
  } catch (e) {
    resultados.push({ titulo, ok: false, error: e });
    console.log(`  ✗ ${titulo}\n      ${String(e.message).split('\n').join('\n      ')}`);
  }
}

async function push(sujeto, eventos, { desfase = 0, epoca = 'prueba-epoca-a' } = {}) {
  const r = await be.rpc(sujeto, 'sync_push', { p_lote: { epoca, desfase_reloj_seg: desfase, eventos } });
  if (r.error) throw new Error(`sync_push (${sujeto}) fallo: ${r.error.code} ${r.error.message}`);
  return r.datos;
}
const uno = async (sujeto, evento, opts) => (await push(sujeto, [evento], opts)).resultados[0];
function esperar(res, resultado, codigo) {
  assert.equal(res.resultado, resultado, `esperaba "${resultado}" y llego ${JSON.stringify(res)}`);
  if (codigo) assert.equal(res.codigo, codigo, `esperaba codigo "${codigo}" y llego ${JSON.stringify(res)}`);
  return res;
}
async function pullTodo(sujeto, desde = 0, limite = 500, extra = {}) {
  const cambios = [];
  const paginas = [];
  let cursor = desde;
  for (let i = 0; i < 500; i++) {
    const r = await be.rpc(sujeto, 'sync_pull', { p_desde_seq: cursor, p_limite: limite, ...extra });
    if (r.error) throw new Error(`sync_pull (${sujeto}): ${r.error.code} ${r.error.message}`);
    paginas.push({ desde: cursor, ...r.datos });
    cambios.push(...(r.datos.cambios ?? []));
    cursor = r.datos.ultimo_seq;
    if (!r.datos.hay_mas) break;
  }
  return { cambios, paginas, ultimo: cursor };
}
const unica = async (tabla, filtros) => {
  const filas = await be.leer(tabla, filtros);
  assert.equal(filas.length, 1, `se esperaba 1 fila en ${tabla} ${JSON.stringify(filtros)} y hay ${filas.length}`);
  return filas[0];
};
const num = (x) => Number(x);
const casi = (a, b, msg) => assert.ok(Math.abs(num(a) - b) < 1e-6, `${msg ?? ''} esperaba ${b} y es ${a}`);
const sinDatos = (r) => r.filas.length === 0;

// ---------------------------------------------------------------------
// Constructores de eventos (mismas columnas que SELECT * de SQLite)
// ---------------------------------------------------------------------
const evFamilia = (id, extra = {}) => ({ tabla: 'productos_familia', id, datos: {
  id, nombre: `Familia ${id}`, marca_id: null, departamento_id: null, tipo_venta: 'unidad', unidad_medida_id: 1,
  controla_inventario: 1, activo: 1, creado_en: en(-120), eliminado: 0, ...extra } });
const evProducto = (id, familia, sabor, { alcance = 'ficha', base, hijos, ...extra } = {}) => ({ tabla: 'productos', id, alcance, base_version: base, hijos, datos: {
  id, familia_id: familia, presentacion_cantidad: 600, presentacion_unidad: 'ml', presentacion: '600 ml', sabor,
  precio_costo_centavos: 1000, precio_venta_centavos: 1500, precio_mayoreo_centavos: 1400, cantidad_mayoreo: 0,
  inventario_minimo: 500, inventario_maximo: 1000, es_acceso_rapido: 0, activo: 1, actualizado_en: en(-120), eliminado: 0, ...extra } });
const evKardex = (id, producto, tipo, cantidad, creado, extra = {}) => ({ tabla: 'historial_inventario', id, datos: {
  id, producto_id: producto, usuario_id: 1, tipo_movimiento: tipo, cantidad, stock_resultante: 0, ticket_id: null,
  devolucion_id: null, nota: null, creado_en: creado, conteo: null, ...extra } });
const evTurno = (id, caja, extra = {}) => ({ tabla: 'turnos_caja', id, datos: {
  id, caja_id: caja, usuario_apertura_id: 1, usuario_cierre_id: null, fondo_inicial_centavos: 50000,
  efectivo_contado_centavos: null, abierto_en: en(-180), cerrado_en: null, estado: 'abierto', ...extra } });
function evTicket({ id, folio, turno, lineas, pagos, fecha = en(-30), estado = 'cerrado', serie = SERIE }) {
  return { tabla: 'tickets', id, datos: {
    id, folio: estado === 'cerrado' ? folio : null, serie, turno_id: turno, cajero_id: 1, cliente_id: null, alias_espera: null,
    estado, creado_en: fecha, cerrado_en: estado === 'cerrado' ? fecha : null, cancelado_en: estado === 'cancelado' ? fecha : null,
    cancelado_por_id: null, motivo_cancelacion: null, notas: null },
    hijos: {
      detalles: lineas.map((l) => ({ id: l.id, ticket_id: id, producto_id: l.producto, codigo_id: null, promocion_id: null,
        descripcion_snapshot: l.desc ?? `Producto ${l.producto}`, cantidad: l.cantidad, precio_costo_centavos: l.costo ?? 1000,
        precio_unitario_centavos: l.precio, descuento_centavos: l.descuento ?? 0, tipo_precio_aplicado: 'normal',
        impuestos: (l.impuestos ?? []).map((i) => ({ ticket_detalle_id: l.id, impuesto_id: 1, tasa_bp: i.tasa, incluido_en_precio: i.incluido ? 1 : 0 })),
        componentes: (l.componentes ?? []).map((c) => ({ ticket_detalle_id: l.id, producto_id: c.producto, cantidad_por_paquete: c.cantidad })) })),
      pagos: pagos.map((p) => ({ id: p.id, ticket_id: id, metodo: p.metodo, monto_centavos: p.monto,
        monto_recibido_centavos: p.metodo === 'efectivo' ? (p.recibido ?? p.monto) : null, referencia: null })),
    } };
}
const evDevolucion = ({ id, ticket, turno, metodo = 'efectivo', detalles, fecha = en(-10) }) => ({ tabla: 'devoluciones', id,
  datos: { id, ticket_id: ticket, turno_id: turno, usuario_id: 1, metodo_reembolso: metodo, motivo: 'prueba', creado_en: fecha },
  hijos: { detalles: detalles.map((d) => ({ id: d.id, devolucion_id: id, ticket_detalle_id: d.linea, cantidad: d.cantidad, monto_reembolso_centavos: d.monto })) } });

// ---------------------------------------------------------------------
// Datos compartidos entre pruebas
// ---------------------------------------------------------------------
const S = {};
S.marca0 = nid(0); S.fam1 = nid(0); S.fam2 = nid(0);
S.p1 = nid(0); S.p2 = nid(0); S.combo = nid(0); S.p3 = nid(0);
S.turno0 = nid(0); S.turno1 = nid(1);

async function main() {
  be = local ? await crearBackendLocal({ raiz }) : await crearBackendStaging(process.env);
  console.log(`\nPruebas de sincronizacion · modo ${be.modo} · corrida ${RUN}\n`);
  const seq0 = num((await be.leer('sync_secuencia'))[0].ultimo);

  // -------------------------------------------------------------------
  console.log('Preparacion');
  await paso('Catalogo y turnos base (marca, familias, pieza, granel, combo, existencia inicial)', async () => {
    const lote = await push('t0', [
      { tabla: 'marcas', id: S.marca0, datos: { id: S.marca0, nombre: `Marca Prueba ${RUN}`, activo: 1, eliminado: 0 } },
      evFamilia(S.fam1, { nombre: 'Refresco prueba', marca_id: S.marca0 }),
      evFamilia(S.fam2, { nombre: 'Familia vacia prueba' }),
      evProducto(S.p1, S.fam1, 'Cola', { hijos: { impuestos: [{ producto_id: S.p1, impuesto_id: 1 }], codigos: [], proveedores: [], componentes: [], promociones: [] } }),
      evProducto(S.p2, S.fam1, 'Granel', { presentacion_cantidad: null, presentacion_unidad: null, presentacion: null, precio_venta_centavos: 2000 }),
      evProducto(S.p3, S.fam1, 'Naranja'),
      evProducto(S.combo, S.fam1, 'Combo', { hijos: { componentes: [{ paquete_id: S.combo, componente_id: S.p1, cantidad: 1 }, { paquete_id: S.combo, componente_id: S.p2, cantidad: 0.5 }] } }),
      evTurno(S.turno0, CAJA[0]),
      evKardex(nid(0), S.p1, 'inventario_inicial', 100, en(-100)),
      evKardex(nid(0), S.p2, 'inventario_inicial', 50, en(-100)),
      evKardex(nid(0), S.p3, 'inventario_inicial', 20, en(-100)),
    ]);
    lote.resultados.forEach((r) => esperar(r, 'ok'));
    esperar(await uno('t1', evTurno(S.turno1, CAJA[1])), 'ok');
    casi((await unica('existencias', { producto_id: S.p1 })).cantidad, 100);
    // existencias nunca es columna de productos
    assert.equal('inventario_actual' in (await unica('productos', { id: S.p1 })), false);
  });

  await paso('Lote de mas de 200 eventos se rechaza completo (22023)', async () => {
    const r = await be.rpc('t0', 'sync_push', { p_lote: { eventos: Array.from({ length: 201 }, () => ({ tabla: 'marcas', id: 1, datos: {} })) } });
    assert.ok(r.error, 'debia fallar');
    assert.equal(r.error.code, '22023');
  });

  await paso('Epoca nueva (respaldo restaurado) se detecta y se anota', async () => {
    await push('t1', [], { epoca: 'prueba-epoca-a' });
    const r = await push('t1', [], { epoca: 'prueba-epoca-b' });
    assert.equal(r.epoca_cambio, true);
    const c = (await be.leer('sync_conflictos', { tipo: 'epoca_nueva' })).filter((x) => /prueba-epoca/.test(x.detalle));
    assert.ok(c.length >= 1);
  });

  // -------------------------------------------------------------------
  console.log('\n1. RLS y seguridad');
  const TABLAS_CERRADAS = ['tickets', 'usuarios', 'productos', 'existencias', 'sync_log', 'sync_secuencia', 'resumen_ventas_dia', 'historial_inventario', 'ajustes'];
  const RPCS = [['sync_push', { p_lote: { eventos: [] } }], ['sync_pull', { p_desde_seq: 0 }], ['sync_estado_terminal', {}], ['sync_uso_espacio', {}]];
  await paso('anon no puede llamar ninguna RPC de sincronizacion', async () => {
    for (const [fn, args] of RPCS) {
      const r = await be.rpc('anon', fn, args);
      assert.ok(r.error && r.datos === null, `anon llamo ${fn}`);
    }
  });
  await paso('usuario sin app_metadata.terminal_id (aunque user_metadata lo traiga) recibe 42501 en cada RPC', async () => {
    for (const [fn, args] of RPCS) {
      const r = await be.rpc('sinTerminal', fn, args);
      assert.ok(r.error, `sinTerminal llamo ${fn}`);
      assert.equal(r.error.code, '42501', `${fn}: ${JSON.stringify(r.error)}`);
    }
  });
  await paso('anon, cajas y usuarios sin terminal no leen ni escriben tablas directas', async () => {
    for (const suj of ['anon', 't0', 't1', 'sinTerminal']) {
      for (const tabla of TABLAS_CERRADAS) assert.ok(sinDatos(await be.leerComo(suj, tabla)), `${suj} leyo ${tabla}`);
      const w = await be.escribirComo(suj, 'tickets', { id: 1 });
      assert.ok(w.error, `${suj} pudo insertar en tickets`);
    }
  });
  await paso('una caja no puede ejecutar la purga ni sus helpers', async () => {
    for (const suj of ['t0', 'anon', 'sinTerminal']) {
      const r = await be.rpc(suj, 'purgar_detalle_antiguo', { p_meses: 12 });
      assert.ok(r.error, `${suj} ejecuto la purga`);
    }
    assert.ok((await be.rpc('t0', '_siguiente_seq', {})).error, 'un helper interno quedo expuesto');
  });

  // -------------------------------------------------------------------
  console.log('\n2. Propiedad de eventos vs edicion global del catalogo');
  await paso('terminal 1 NO puede subir un ticket con id de la terminal 0', async () => {
    const ajeno = nid(0);
    const r = await uno('t1', evTicket({ id: ajeno, folio: ++folioSig, turno: S.turno1,
      lineas: [{ id: nid(0), producto: S.p1, cantidad: 1, precio: 1500 }], pagos: [{ id: nid(0), metodo: 'efectivo', monto: 1500 }] }));
    esperar(r, 'error', 'id_de_otra_terminal');
    assert.equal((await be.leer('tickets', { id: ajeno })).length, 0);
    // ni movimientos, ni kardex ajeno
    esperar(await uno('t1', evKardex(nid(0), S.p1, 'venta', -1, en(-1))), 'error', 'id_de_otra_terminal');
  });
  await paso('terminal 1 SI edita precio y ficha de un producto creado por la terminal 0', async () => {
    esperar(await uno('t1', evProducto(S.p2, S.fam1, 'Granel', { alcance: 'precios', base: 1, precio_venta_centavos: 2100, presentacion_cantidad: null, presentacion_unidad: null, presentacion: null })), 'ok');
    esperar(await uno('t1', evProducto(S.p2, S.fam1, 'Granel', { alcance: 'ficha', base: 1, es_acceso_rapido: 1, precio_venta_centavos: 2000, presentacion_cantidad: null, presentacion_unidad: null, presentacion: null })), 'ok');
    const p = await unica('productos', { id: S.p2 });
    assert.equal(num(p.precio_venta_centavos), 2100, 'la ficha (con precio viejo) no debe pisar el precio nuevo');
    assert.ok(p.es_acceso_rapido === true || p.es_acceso_rapido === 1);
  });
  await paso('terminal 1 no puede inventar un producto con id de otra terminal', async () => {
    esperar(await uno('t1', evProducto(nid(0), S.fam1, 'Fantasma')), 'error', 'id_ajeno_inexistente');
  });

  // -------------------------------------------------------------------
  console.log('\n3. Alcance parcial precios vs ficha');
  await paso('ficha de T0 y precio de T1 sobreviven sin pisarse ni generar conflicto', async () => {
    const antes = (await be.leer('sync_conflictos', { fila_id: S.p1 })).length;
    esperar(await uno('t0', evProducto(S.p1, S.fam1, 'Cola', { alcance: 'ficha', base: 1, presentacion_cantidad: 1, presentacion_unidad: 'L', presentacion: '1 L' })), 'ok');
    const r = await uno('t1', evProducto(S.p1, S.fam1, 'Cola', { alcance: 'precios', base: 1, precio_venta_centavos: 1800, precio_costo_centavos: 1100 }));
    esperar(r, 'ok');
    assert.equal(r.aviso, undefined);
    const p = await unica('productos', { id: S.p1 });
    assert.equal(p.presentacion, '1 L');
    assert.equal(num(p.precio_venta_centavos), 1800);
    assert.equal(num(p.version_ficha), 2);
    assert.equal(num(p.version_precios), 2);
    assert.equal((await be.leer('sync_conflictos', { fila_id: S.p1 })).length, antes, 'no debia haber conflicto');
  });
  await paso('dos cajas sobre la misma version de precio: gana la ultima y se anota precio_concurrente', async () => {
    const r = await uno('t0', evProducto(S.p1, S.fam1, 'Cola', { alcance: 'precios', base: 1, precio_venta_centavos: 1900 }));
    esperar(r, 'ok');
    assert.equal(r.aviso, 'precio_concurrente');
    assert.equal(num((await unica('productos', { id: S.p1 })).precio_venta_centavos), 1900);
    const c = (await be.leer('sync_conflictos', { fila_id: S.p1 })).filter((x) => x.tipo === 'precio_concurrente');
    assert.equal(c.length, 1);
  });

  // -------------------------------------------------------------------
  console.log('\n4. Idempotencia y detector de respaldo viejo');
  S.ticketA = nid(0);
  S.lineaA1 = nid(0); S.lineaA2 = nid(0); S.lineaA3 = nid(0); S.pagoA1 = nid(0); S.pagoA2 = nid(0);
  S.folioA = ++folioSig;
  const construirA = (precioLinea1 = 1500) => evTicket({ id: S.ticketA, folio: S.folioA, turno: S.turno0, fecha: en(-60),
    lineas: [
      { id: S.lineaA1, producto: S.p1, cantidad: 3, precio: precioLinea1, descuento: 100, impuestos: [{ tasa: 1600, incluido: true }] },   // 3*1500-100 = 4400
      { id: S.lineaA2, producto: S.p2, cantidad: 0.375, precio: 2000 },                                                                    // 750
      { id: S.lineaA3, producto: S.p1, cantidad: 1, precio: 1000, impuestos: [{ tasa: 1600, incluido: false }] },                           // 1000 + 160 IVA
    ],
    pagos: [{ id: S.pagoA1, metodo: 'efectivo', monto: 5000, recibido: 6000 }, { id: S.pagoA2, metodo: 'tarjeta', monto: 1310 }] });   // 6310
  const kardexA = () => [
    evKardex(S.kA1 ??= nid(0), S.p1, 'venta', -3, en(-60), { ticket_id: S.ticketA }),
    evKardex(S.kA2 ??= nid(0), S.p2, 'venta', -0.375, en(-60), { ticket_id: S.ticketA }),
    evKardex(S.kA3 ??= nid(0), S.p1, 'venta', -1, en(-60), { ticket_id: S.ticketA }),
  ];
  let eventoA;
  await paso('ticket cerrado se acepta; el total sale de las lineas (impuesto incluido vs adicional) y llena los resumenes', async () => {
    eventoA = construirA();
    const lote = await push('t0', [eventoA, ...kardexA()]);
    lote.resultados.forEach((r) => esperar(r, 'ok'));
    const resumen = await unica('resumen_ventas_dia', { caja_id: CAJA[0], fecha: HOY });
    assert.equal(num(resumen.num_tickets), 1);
    assert.equal(num(resumen.total_centavos), 6310);
    assert.equal(num(resumen.descuentos_centavos), 100);
    assert.equal(num(resumen.efectivo_centavos), 5000);
    assert.equal(num(resumen.tarjeta_centavos), 1310);
    const prod = await unica('resumen_producto_dia', { producto_id: S.p1, fecha: HOY });
    casi(prod.cantidad, 4); assert.equal(num(prod.importe_centavos), 4400 + 1160);
    casi((await unica('existencias', { producto_id: S.p1 })).cantidad, 96);
    casi((await unica('existencias', { producto_id: S.p2 })).cantidad, 49.625);
  });
  await paso('reenviar el mismo ticket -> duplicado_ok sin duplicar existencias ni resumen', async () => {
    const lote = await push('t0', [construirA(), ...kardexA()]);
    lote.resultados.forEach((r) => esperar(r, 'duplicado_ok'));
    const resumen = await unica('resumen_ventas_dia', { caja_id: CAJA[0], fecha: HOY });
    assert.equal(num(resumen.num_tickets), 1);
    assert.equal(num(resumen.total_centavos), 6310);
    casi((await unica('existencias', { producto_id: S.p1 })).cantidad, 96);
    assert.equal((await be.leer('ticket_detalles', { ticket_id: S.ticketA })).length, 3);
  });
  await paso('mismo id con otro total/hash -> error critico id_duplicado_hash_distinto (contador atrasado)', async () => {
    const r = await uno('t0', construirA(9999));
    esperar(r, 'error', 'id_duplicado_hash_distinto');
    assert.match(r.detalle, /CRITICO/);
    assert.equal(num((await unica('resumen_ventas_dia', { caja_id: CAJA[0], fecha: HOY })).total_centavos), 6310);
    const c = (await be.leer('sync_conflictos', { fila_id: S.ticketA })).filter((x) => x.tipo === 'id_duplicado_hash_distinto');
    assert.ok(c.length >= 1);
  });
  await paso('otro ticket con el mismo serie+folio se rechaza; un ticket abierto jamas entra', async () => {
    const dup = evTicket({ id: nid(0), folio: S.folioA, turno: S.turno0, lineas: [{ id: nid(0), producto: S.p1, cantidad: 1, precio: 1500 }], pagos: [{ id: nid(0), metodo: 'efectivo', monto: 1500 }] });
    esperar(await uno('t0', dup), 'error', 'folio_duplicado');
    const abierto = evTicket({ id: nid(0), folio: null, turno: S.turno0, estado: 'cerrado', lineas: [{ id: nid(0), producto: S.p1, cantidad: 1, precio: 1500 }], pagos: [] });
    abierto.datos.estado = 'abierto';
    esperar(await uno('t0', abierto), 'error', 'estado_invalido');
  });
  await paso('un evento que revienta (CHECK) no tumba el lote y no deja huecos en servidor_seq', async () => {
    const malo = evTicket({ id: nid(0), folio: ++folioSig, turno: S.turno0, fecha: en(-25),
      lineas: [{ id: nid(0), producto: S.p1, cantidad: 1, precio: 1500 }], pagos: [{ id: nid(0), metodo: 'efectivo', monto: 1500 }] });
    malo.hijos.pagos[0].monto_recibido_centavos = 10;                     // recibido < monto: viola el CHECK de ticket_pagos
    const antes = num((await be.leer('sync_secuencia'))[0].ultimo);
    const lote = await push('t0', [malo, { tabla: 'ajustes', clave: 'negocio_prueba_tras_error', datos: { clave: 'negocio_prueba_tras_error', valor: '1' } }]);
    esperar(lote.resultados[0], 'error', 'excepcion');
    esperar(lote.resultados[1], 'ok');
    assert.equal((await be.leer('tickets', { id: malo.id })).length, 0, 'el ticket fallido no debe dejar filas a medias');
    assert.equal((await be.leer('ticket_detalles', { ticket_id: malo.id })).length, 0);
    assert.equal(num((await be.leer('sync_secuencia'))[0].ultimo), antes + 1, 'solo el evento bueno consume servidor_seq');
  });
  await paso('ticket cancelado: cuenta como cancelado y no suma ventas', async () => {
    const id = nid(0);
    esperar(await uno('t0', evTicket({ id, folio: null, turno: S.turno0, estado: 'cancelado', fecha: en(-20),
      lineas: [{ id: nid(0), producto: S.p1, cantidad: 2, precio: 1500 }], pagos: [] })), 'ok');
    const r = await unica('resumen_ventas_dia', { caja_id: CAJA[0], fecha: HOY });
    assert.equal(num(r.num_cancelados), 1);
    assert.equal(num(r.total_centavos), 6310);
  });
  await paso('turno: el cierre del mismo turno se acepta y reenviarlo es duplicado_ok', async () => {
    const cerrado = evTurno(S.turno1, CAJA[1], { estado: 'cerrado', cerrado_en: en(-5), usuario_cierre_id: 1, efectivo_contado_centavos: 51000 });
    esperar(await uno('t1', cerrado), 'ok', 'turno_cerrado');
    esperar(await uno('t1', cerrado), 'duplicado_ok');
    esperar(await uno('t1', evTurno(S.turno1, CAJA[1])), 'duplicado_ok');        // un reintento de la apertura no lo reabre
    assert.equal((await unica('turnos_caja', { id: S.turno1 })).estado, 'cerrado');
    const otro = { ...cerrado, datos: { ...cerrado.datos, efectivo_contado_centavos: 1 } };
    esperar(await uno('t1', otro), 'error', 'turno_cerrado_distinto');
    esperar(await uno('t1', evTurno(S.turno1, CAJA[1], { fondo_inicial_centavos: 1 })), 'error', 'id_duplicado_hash_distinto');
  });

  // -------------------------------------------------------------------
  console.log('\n5. Stock y conteo concurrente');
  await paso('T0 y T1 venden pieza, granel y combo: existencias = inicial - suma', async () => {
    S.ticketB = nid(1);
    const lB = [nid(1), nid(1), nid(1)];
    const lote = await push('t1', [
      evTurno(S.turno1 + 0, CAJA[1], { estado: 'cerrado', cerrado_en: en(-5), usuario_cierre_id: 1, efectivo_contado_centavos: 51000 }),
      evTicket({ id: S.ticketB, folio: ++folioSig, turno: S.turno1, fecha: en(-50),
        lineas: [
          { id: lB[0], producto: S.p1, cantidad: 5, precio: 1500 },
          { id: lB[1], producto: S.p2, cantidad: 1.25, precio: 2100 },
          { id: lB[2], producto: S.combo, cantidad: 2, precio: 3000, componentes: [{ producto: S.p1, cantidad: 1 }, { producto: S.p2, cantidad: 0.5 }] },
        ], pagos: [{ id: nid(1), metodo: 'efectivo', monto: 7500 + 2625 + 6000 }] }),
      evKardex(nid(1), S.p1, 'venta', -5, en(-50), { ticket_id: S.ticketB }),
      evKardex(nid(1), S.p2, 'venta', -1.25, en(-50), { ticket_id: S.ticketB }),
      evKardex(nid(1), S.p1, 'venta', -2, en(-50), { ticket_id: S.ticketB }),      // componente del combo x2
      evKardex(nid(1), S.p2, 'venta', -1, en(-50), { ticket_id: S.ticketB }),      // componente del combo x2
    ]);
    lote.resultados.forEach((r) => assert.ok(['ok', 'duplicado_ok'].includes(r.resultado), JSON.stringify(r)));
    casi((await unica('existencias', { producto_id: S.p1 })).cantidad, 100 - 4 - 7);
    casi((await unica('existencias', { producto_id: S.p2 })).cantidad, 50 - 0.375 - 1.25 - 1);
    assert.equal((await be.leer('ticket_detalle_componentes', { ticket_detalle_id: lB[2] })).length, 2);
  });
  await paso('conteo de T0 mientras T1 vende dentro de ±10 min: recalcula sumando la venta posterior y avisa', async () => {
    esperar(await uno('t1', evKardex(nid(1), S.p1, 'venta', -4, en(3))), 'ok');                    // 12:03, llega primero
    casi((await unica('existencias', { producto_id: S.p1 })).cantidad, 100 - 4 - 7 - 4);
    const conteoId = nid(0);
    const r = await uno('t0', evKardex(conteoId, S.p1, 'ajuste_manual', -5, en(0), { conteo: 80, stock_resultante: 80 }));
    esperar(r, 'ok');
    assert.equal(r.aviso, 'conteo_concurrente');
    casi((await unica('existencias', { producto_id: S.p1 })).cantidad, 80 - 4);
    const c = (await be.leer('sync_conflictos', { tipo: 'conteo_concurrente' })).filter((x) => num(x.fila_id) === conteoId);
    assert.equal(c.length, 1);
    S.conteoP1 = conteoId;
  });
  await paso('movimientos anteriores al conteo ya estan en el conteo (no se vuelven a restar)', async () => {
    const r = await uno('t1', evKardex(nid(1), S.p1, 'venta', -9, en(-30)));                       // llega tarde, ocurrio antes
    esperar(r, 'ok');
    assert.match(r.detalle ?? '', /anterior al ultimo conteo/);
    casi((await unica('existencias', { producto_id: S.p1 })).cantidad, 80 - 4);
  });
  await paso('desfase de reloj: una venta fuera de ±10 min tras corregir el reloj no genera aviso', async () => {
    // P3: inicial 20. T1 vende -2 a las 12:08 locales con reloj atrasado 180 s => 12:11 corregido (fuera de ±10)
    esperar(await uno('t1', evKardex(nid(1), S.p3, 'venta', -2, en(8)), { desfase: 180 }), 'ok');
    const r = await uno('t0', evKardex(nid(0), S.p3, 'ajuste_manual', -2, en(0), { conteo: 15, stock_resultante: 15 }));
    esperar(r, 'ok');
    assert.equal(r.aviso, undefined, 'con el desfase corregido la venta cae fuera de la ventana');
    casi((await unica('existencias', { producto_id: S.p3 })).cantidad, 13);
    const kard = (await be.leer('historial_inventario', { producto_id: S.p3, tipo_movimiento: 'venta' }))[0];
    assert.equal(kard.creado_en_corregido.replace('T', ' ').slice(0, 19), en(11));
  });

  // -------------------------------------------------------------------
  console.log('\n6. Colisiones de catalogo (todas las cajas editan)');
  await paso('misma marca creada en T0 y T1: fusion con alias, el lote no se rompe, queda en sync_conflictos', async () => {
    const m1 = nid(1);
    const r = await uno('t1', { tabla: 'marcas', id: m1, datos: { id: m1, nombre: ` marca  PRUEBA ${RUN} `, activo: 1, eliminado: 0 } });
    esperar(r, 'conflicto', 'fusionado');
    assert.equal(num(r.alias_id), S.marca0);
    assert.equal((await be.leer('marcas', { id: m1 })).length, 0);
    assert.ok((await be.leer('sync_conflictos', { fila_id: m1 })).some((c) => c.tipo === 'nombre_duplicado_fusionado'));
    // una familia de T1 que usa su id perdedor queda apuntando a la marca canonica
    const famT1 = nid(1);
    esperar(await uno('t1', evFamilia(famT1, { nombre: 'Familia de T1', marca_id: m1 })), 'ok');
    assert.equal(num((await unica('productos_familia', { id: famT1 })).marca_id), S.marca0);
    // T1 aprende el alias en su siguiente sync_pull
    const pull = await pullTodo('t1', seq0);
    const alias = pull.cambios.find((c) => c.tabla === 'sync_alias' && num(c.fila.alias_id) === m1);
    assert.ok(alias && num(alias.fila.canonico_id) === S.marca0, 'sync_pull no entrego el alias');
    S.famT1 = famT1;
  });
  await paso('mismo codigo de barras en T0 y T1: gana el primero, el perdedor queda desactivado y en conflictos', async () => {
    const barras = `7501${RUN}`;
    const pa = nid(0), pb = nid(1), ca = nid(0), cb = nid(1);
    const cod = (id, prod) => ({ id, producto_id: prod, codigo_barras: barras, descripcion_presentacion: 'Pieza', factor_conversion: 1, precio_venta_centavos: null, es_principal: 1, eliminado: 0 });
    esperar(await uno('t0', evProducto(pa, S.fam1, 'CodigoA', { hijos: { codigos: [cod(ca, pa)] } })), 'ok');
    const r = await uno('t1', evProducto(pb, S.famT1, 'CodigoB', { hijos: { codigos: [cod(cb, pb)] } }));
    esperar(r, 'ok');
    const ganador = await unica('producto_codigos', { id: ca });
    const perdedor = await unica('producto_codigos', { id: cb });
    assert.equal(ganador.eliminado, false); assert.equal(perdedor.eliminado, true);
    assert.equal((await be.leer('producto_codigos', { codigo_barras: barras, eliminado: false })).length, 1);
    assert.ok((await be.leer('sync_conflictos', { fila_id: cb })).some((c) => c.tipo === 'codigo_barras_duplicado'));
    S.pb = pb;
  });
  await paso('variante repetida (familia+presentacion+sabor): devuelve conflicto sin tumbar el lote y registra ambos', async () => {
    const dup = nid(1);
    const lote = await push('t1', [evProducto(dup, S.fam1, 'Cola', { presentacion_cantidad: 1, presentacion_unidad: 'L', presentacion: '1 L' }),
                                   { tabla: 'ajustes', clave: 'negocio_prueba_lote', datos: { clave: 'negocio_prueba_lote', valor: 'sigue' } }]);
    esperar(lote.resultados[0], 'conflicto', 'variante_duplicada');
    esperar(lote.resultados[1], 'ok');                                                       // el resto del lote siguio
    assert.equal((await be.leer('productos', { id: dup })).length, 0);
    const c = await be.leer('sync_conflictos', { tipo: 'variante_duplicada' });
    assert.ok(c.some((x) => num(x.fila_id) === dup) && c.some((x) => num(x.fila_id) === S.p1));
  });
  await paso('moverAFamilia desde T1 hacia una familia que T0 dio de baja por vacia: la familia revive', async () => {
    esperar(await uno('t0', evFamilia(S.fam2, { nombre: 'Familia vacia prueba', eliminado: 1, activo: 0 })), 'ok');
    assert.equal((await unica('productos_familia', { id: S.fam2 })).eliminado, true);
    const r = await uno('t1', evProducto(S.pb, S.fam2, 'CodigoB', { alcance: 'ficha', base: 1 }));
    esperar(r, 'ok');
    const f = await unica('productos_familia', { id: S.fam2 });
    assert.equal(f.eliminado, false); assert.equal(f.activo, true);
    assert.ok((await be.leer('sync_conflictos', { fila_id: S.fam2 })).some((c) => c.tipo === 'familia_revivida'));
    assert.equal(num((await unica('productos', { id: S.pb })).familia_id), S.fam2);
  });
  await paso('doble devolucion de la misma linea desde dos cajas: ambas se aceptan y se anota el exceso', async () => {
    const d0 = nid(0), d1 = nid(1);
    esperar(await uno('t0', evDevolucion({ id: d0, ticket: S.ticketA, turno: S.turno0, detalles: [{ id: nid(0), linea: S.lineaA1, cantidad: 3, monto: 4400 }] })), 'ok');
    const r = await uno('t1', evDevolucion({ id: d1, ticket: S.ticketA, turno: S.turno1, detalles: [{ id: nid(1), linea: S.lineaA1, cantidad: 1, monto: 1467 }] }));
    esperar(r, 'ok');
    assert.equal((await be.leer('devolucion_detalles', { ticket_detalle_id: S.lineaA1 })).length, 2);
    assert.ok((await be.leer('sync_conflictos', { fila_id: d1 })).some((c) => c.tipo === 'devolucion_excedida'));
    assert.equal(num((await unica('resumen_ventas_dia', { caja_id: CAJA[0], fecha: HOY })).devoluciones_centavos), 4400);
    assert.equal(num((await unica('resumen_ventas_dia', { caja_id: CAJA[1], fecha: HOY })).devoluciones_centavos), 1467);
    const rp = await unica('resumen_producto_dia', { producto_id: S.p1, fecha: HOY });
    casi(rp.num_devueltos, 4); assert.equal(num(rp.devuelto_centavos), 5867);
    // reenviar no duplica
    esperar(await uno('t0', evDevolucion({ id: d0, ticket: S.ticketA, turno: S.turno0, detalles: [{ id: S.devDet0 ??= (await be.leer('devolucion_detalles', { devolucion_id: d0 }))[0].id, linea: S.lineaA1, cantidad: 3, monto: 4400 }] })), 'duplicado_ok');
    assert.equal(num((await unica('resumen_ventas_dia', { caja_id: CAJA[0], fecha: HOY })).devoluciones_centavos), 4400);
  });

  // -------------------------------------------------------------------
  console.log('\n7. Articulo comun y ajustes locales');
  await paso('ticket con producto_id = -1 (articulo comun) se acepta', async () => {
    const id = nid(0), linea = nid(0);
    esperar(await uno('t0', evTicket({ id, folio: ++folioSig, turno: S.turno0, fecha: en(-15),
      lineas: [{ id: linea, producto: -1, cantidad: 1, precio: 500, desc: 'Articulo comun' }], pagos: [{ id: nid(0), metodo: 'efectivo', monto: 500 }] })), 'ok');
    assert.equal(num((await unica('ticket_detalles', { id: linea })).producto_id), -1);
  });
  await paso('ajustes: se rechazan impresora_*/cajon_* y se aceptan las claves negocio_*', async () => {
    const lote = await push('t0', [
      { tabla: 'ajustes', clave: 'impresora_destino', datos: { clave: 'impresora_destino', valor: 'LPT1' } },
      { tabla: 'ajustes', clave: 'cajon_modelo', datos: { clave: 'cajon_modelo', valor: 'x' } },
      { tabla: 'ajustes', clave: 'negocio_prueba_nombre', datos: { clave: 'negocio_prueba_nombre', valor: 'Abarrotes Prueba' } },
      { tabla: 'ajustes', clave: 'negocio.prueba_nombre', datos: { clave: 'negocio.prueba_nombre', valor: 'Abarrotes Punto' } },
    ]);
    esperar(lote.resultados[0], 'error', 'ajuste_local');
    esperar(lote.resultados[1], 'error', 'ajuste_local');
    esperar(lote.resultados[2], 'ok'); esperar(lote.resultados[3], 'ok');
    assert.equal((await be.leer('ajustes', { clave: 'impresora_destino' })).length, 0);
    assert.equal((await unica('ajustes', { clave: 'negocio_prueba_nombre' })).valor, 'Abarrotes Prueba');
  });

  // -------------------------------------------------------------------
  console.log('\n8. sync_pull, sync_estado_terminal y sync_uso_espacio');
  await paso('paginacion de sync_pull: sin huecos en servidor_seq, cursor creciente y sin servidor_seq repetidos', async () => {
    const seqFin = num((await be.leer('sync_secuencia'))[0].ultimo);
    const log = (await be.leer('sync_log', { servidor_seq: { gt: seq0 } }, { orden: 'servidor_seq', limite: 5000 })).map((x) => num(x.servidor_seq));
    assert.equal(log.length, seqFin - seq0, 'hay huecos en sync_log');
    log.forEach((s, i) => assert.equal(s, seq0 + 1 + i, `hueco antes del servidor_seq ${s}`));
    const pull = await pullTodo('t1', seq0, 7, { p_incluir_propios: true });
    assert.ok(pull.paginas.length > 1, 'debia paginar');
    let previo = seq0;
    for (const p of pull.paginas) {
      assert.ok(p.ultimo_seq >= previo); previo = p.ultimo_seq;
      assert.ok(p.cambios.length <= 7);
    }
    assert.equal(pull.ultimo, seqFin);
    const vistos = pull.cambios.map((c) => `${c.tabla}:${c.id ?? c.clave}`);
    assert.equal(new Set(vistos).size, vistos.length, 'la misma fila llego dos veces');
    assert.ok(pull.cambios.every((c) => c.fila && c.servidor_seq > seq0));
    const tk = pull.cambios.find((c) => c.tabla === 'tickets' && num(c.id) === S.ticketA);
    assert.equal(tk.hijos.detalles.length, 3);
    assert.equal(tk.hijos.detalles.find((d) => num(d.id) === S.lineaA1).impuestos.length, 1);
    assert.equal(tk.hijos.pagos.length, 2);
    assert.equal('payload_hash' in tk.fila, false);
  });
  await paso('sync_pull sin propios: T0 no recibe de vuelta sus tickets, pero si existencias y lo que el servidor cambio', async () => {
    const pull = await pullTodo('t0', seq0, 500);
    assert.equal(pull.cambios.some((c) => c.tabla === 'tickets' && num(c.id) === S.ticketA), false);
    assert.ok(pull.cambios.some((c) => c.tabla === 'tickets' && num(c.id) === S.ticketB), 'faltan los tickets de T1');
    assert.ok(pull.cambios.some((c) => c.tabla === 'existencias' && num(c.id) === S.p1));
    const fam2 = pull.cambios.find((c) => c.tabla === 'productos_familia' && num(c.id) === S.fam2);
    assert.ok(fam2 && fam2.modificado_servidor === true, 'la familia revivida debe llegar a T0');
  });
  await paso('sync_pull limita a 500, nunca devuelve service_role y entrega el hash de usuarios solo por este canal', async () => {
    const usr = nid(0);
    esperar(await uno('t0', { tabla: 'usuarios', id: usr, datos: { id: usr, nombre_completo: 'Cajero Prueba', usuario: `cajero_${RUN}`, password_hash: 'scrypt$prueba', telefono: null, correo: null, rol_id: 1, activo: 1, creado_en: en(-200) },
      hijos: { permisos: [{ usuario_id: usr, permiso_id: 1, otorgado: 1 }] } }), 'ok');
    const r = await be.rpc('t1', 'sync_pull', { p_desde_seq: 0, p_limite: 100000 });
    assert.ok(!r.error);
    assert.ok(r.datos.cambios.length <= 500);
    assert.ok(!/service_role/i.test(JSON.stringify(r.datos)));
    const u = r.datos.cambios.find((c) => c.tabla === 'usuarios' && num(c.id) === usr);
    assert.ok(u, 'T1 debe recibir el usuario nuevo'); assert.equal(u.fila.password_hash, 'scrypt$prueba');
    // usuario repetido -> primero gana
    const otro = nid(1);
    esperar(await uno('t1', { tabla: 'usuarios', id: otro, datos: { id: otro, nombre_completo: 'Otro', usuario: `cajero_${RUN}`, password_hash: 'x', rol_id: 1, activo: 1, creado_en: en(-200) } }), 'conflicto', 'usuario_duplicado');
  });
  await paso('conflictos_pendientes llega en sync_pull y sync_resolver_conflicto lo da por atendido', async () => {
    const r = await be.rpc('t1', 'sync_pull', { p_desde_seq: num((await be.leer('sync_secuencia'))[0].ultimo) });
    assert.ok(r.datos.conflictos_pendientes.length > 0, 'debia haber conflictos pendientes de las pruebas anteriores');
    const mio = r.datos.conflictos_pendientes.find((c) => num(c.fila_id) === S.marca0 || num(c.fila_id) === S.p1);
    assert.ok(mio, 'faltan los conflictos de esta corrida');
    assert.equal((await be.rpc('t1', 'sync_resolver_conflicto', { p_id: mio.id })).datos, true);
    assert.equal((await be.rpc('t1', 'sync_resolver_conflicto', { p_id: mio.id })).datos, false);
    const otra = await be.rpc('t1', 'sync_pull', { p_desde_seq: num((await be.leer('sync_secuencia'))[0].ultimo) });
    assert.ok(!otra.datos.conflictos_pendientes.some((c) => c.id === mio.id));
  });
  await paso('sync_estado_terminal devuelve el max(id) de la terminal y la hora del servidor', async () => {
    const r = await be.rpc('t1', 'sync_estado_terminal', {});
    assert.ok(!r.error, JSON.stringify(r.error));
    assert.equal(r.datos.terminal_id, 1);
    assert.ok(Math.abs(new Date(r.datos.ahora).getTime() - Date.now()) < 10 * 60_000 || local, 'ahora del servidor fuera de rango');
    const maxT1 = Math.max(...(await be.leer('productos', { id: { gte: N40, lt: 2 * N40 } })).map((p) => num(p.id)));
    assert.equal(num(r.datos.maximos.productos.max_id), maxT1);
    assert.equal(num(r.datos.maximos.productos.contador), maxT1 - N40);
    assert.ok(num(r.datos.maximos.tickets.max_id) >= S.ticketB);
    const r0 = await be.rpc('t0', 'sync_estado_terminal', {});
    assert.ok(num(r0.datos.maximos.tickets.max_id) < N40, 'T0 no debe ver ids de T1');
    assert.ok(num(r0.datos.maximos.tickets.max_id) >= S.ticketA);
  });
  await paso('sync_uso_espacio informa tamano, limite de 500 MB y alerta al 70 %', async () => {
    const r = await be.rpc('t0', 'sync_uso_espacio', {});
    assert.ok(!r.error, JSON.stringify(r.error));
    assert.ok(num(r.datos.db_bytes) > 0);
    assert.equal(num(r.datos.limite_bytes), 524288000);
    assert.equal(typeof r.datos.alerta_70, 'boolean');
    assert.equal(r.datos.alerta_70, num(r.datos.porcentaje_usado) >= 70);
    assert.ok(r.datos.filas_aprox && typeof r.datos.filas_aprox === 'object');
  });
  await paso('vistas web: ni una caja ni anon ni un usuario sin rol_web las ven; el dueno y el servicio si', async () => {
    const VISTAS = ['v_web_ventas_dia', 'v_web_ventas_hora', 'v_web_cortes', 'v_web_stock_bajo', 'v_web_rotacion_productos'];
    for (const vista of VISTAS) {
      assert.ok((await be.leerComo('anon', vista)).error, `anon debia recibir error en ${vista}`);
      for (const suj of ['t0', 't1', 'sinTerminal']) {                    // llegan a la guarda jwt_es_web(): 0 filas, sin error
        const r = await be.leerComo(suj, vista);
        assert.equal(r.error, null, `${suj} / ${vista}: ${JSON.stringify(r.error)}`);
        assert.equal(r.filas.length, 0, `${suj} vio filas de ${vista}`);
      }
    }
    const columnasVistas = [];                                          // columnas reales de las filas devueltas
    for (const suj of ['servicio', 'dueno']) {
      if (!be.tieneSujeto(suj)) { console.log(`      (omitido ${suj}: faltan sus credenciales en .env.staging.local)`); continue; }
      for (const vista of VISTAS) {
        const r = await be.leerComo(suj, vista, 5);
        assert.equal(r.error, null, `${suj} no pudo leer ${vista}: ${JSON.stringify(r.error)}`);
        assert.ok(r.filas.length > 0, `${suj} debia ver filas en ${vista}`);
        for (const col of Object.keys(r.filas[0])) columnasVistas.push({ vista, columna: col });
      }
    }
    if (be.tieneSujeto('dueno')) {
      // el dueno de la web no es una caja ni toca tablas
      for (const [fn, args] of RPCS) assert.equal((await be.rpc('dueno', fn, args)).error?.code, '42501', `dueno llamo ${fn}`);
      for (const tabla of TABLAS_CERRADAS) assert.ok(sinDatos(await be.leerComo('dueno', tabla)), `dueno leyo ${tabla}`);
      const usuarios = await be.leerComo('dueno', 'v_web_ventas_dia', 50);
      assert.ok(!JSON.stringify(usuarios.filas).match(/password|scrypt/i));
    }
    const cols = [...(await be.columnasVistas()), ...columnasVistas];         // esquema (OpenAPI / catalogo) + filas reales
    assert.ok(new Set(cols.map((c) => c.vista)).size >= 5, `faltan vistas v_web_* (${[...new Set(cols.map((c) => c.vista))]})`);
    const malas = cols.filter((c) => /password|hash|secret|token|service/i.test(c.columna));
    assert.deepEqual(malas, []);
  });

  // -------------------------------------------------------------------
  console.log('\n9. Purga B-12m');
  await paso('ticket de hace 14 meses: la purga borra el detalle, conserva el resumen y no genera eventos', async () => {
    const idViejo = nid(0), lineaV = nid(0), kV = nid(0);
    const fechaVieja = FECHA_VIEJA;
    const lote = await push('t0', [
      evTicket({ id: idViejo, folio: ++folioSig, turno: S.turno0, fecha: fechaVieja,
        lineas: [{ id: lineaV, producto: S.p1, cantidad: 1, precio: 1500 }], pagos: [{ id: nid(0), metodo: 'efectivo', monto: 1500 }] }),
      evKardex(kV, S.p2, 'venta', -1, fechaVieja, { ticket_id: idViejo }),
    ]);
    lote.resultados.forEach((r) => esperar(r, 'ok'));
    const resumenViejo = await unica('resumen_ventas_dia', { caja_id: CAJA[0], fecha: fechaDe(fechaVieja) });
    assert.equal(num(resumenViejo.total_centavos), 1500);
    const existP2 = num((await unica('existencias', { producto_id: S.p2 })).cantidad);

    const cursor = num((await be.leer('sync_secuencia'))[0].ultimo);
    const recientes = (await be.leer('tickets', { id: S.ticketA })).length;
    const pur = await be.rpc('servicio', 'purgar_detalle_antiguo', { p_meses: 12 });
    assert.ok(!pur.error, JSON.stringify(pur.error));
    assert.ok(num(pur.datos.borrados.tickets) >= 1, JSON.stringify(pur.datos));
    assert.equal((await be.leer('tickets', { id: idViejo })).length, 0, 'el ticket viejo debia borrarse');
    assert.equal((await be.leer('ticket_detalles', { id: lineaV })).length, 0);
    assert.equal((await be.leer('historial_inventario', { id: kV })).length, 0);
    assert.equal((await be.leer('tickets', { id: S.ticketA })).length, recientes, 'un ticket reciente no debe tocarse');
    assert.equal(num((await unica('resumen_ventas_dia', { caja_id: CAJA[0], fecha: fechaDe(fechaVieja) })).total_centavos), 1500, 'el resumen debe persistir');
    casi((await unica('existencias', { producto_id: S.p2 })).cantidad, existP2, 'la existencia no cambia');
    assert.equal((await be.leer('productos', { id: S.p1 })).length, 1, 'el catalogo no se toca');

    // la purga no publica eventos
    assert.equal(num((await be.leer('sync_secuencia'))[0].ultimo), cursor, 'la purga no debe asignar servidor_seq');
    const pull = await be.rpc('t1', 'sync_pull', { p_desde_seq: cursor });
    assert.equal(pull.datos.cambios.length, 0);
    assert.equal(pull.datos.ultimo_seq, cursor);
    assert.ok(!pull.datos.requiere_resincronizacion_catalogo);
    // un cursor anterior a la purga ya no es confiable
    const viejo = await be.rpc('t1', 'sync_pull', { p_desde_seq: Math.max(seq0, 1) });
    assert.equal(viejo.datos.requiere_resincronizacion_catalogo, true);
    // un reintento tardio de un dia ya purgado no vuelve a sumar al resumen
    esperar(await uno('t0', evTicket({ id: nid(0), folio: ++folioSig, turno: S.turno0, fecha: fechaVieja,
      lineas: [{ id: nid(0), producto: S.p1, cantidad: 1, precio: 1500 }], pagos: [{ id: nid(0), metodo: 'efectivo', monto: 1500 }] })), 'error', 'fuera_de_retencion');
    assert.equal(num((await unica('resumen_ventas_dia', { caja_id: CAJA[0], fecha: fechaDe(fechaVieja) })).total_centavos), 1500);
    // una segunda corrida no encuentra nada nuevo
    const otra = await be.rpc('servicio', 'purgar_detalle_antiguo', { p_meses: 12 });
    assert.equal(num(otra.datos.borrados.tickets), 0);
  });

  // -------------------------------------------------------------------
  console.log('\n10. Limpieza');
  if (limpiar) {
    await paso('pruebas_limpiar() deja el servidor sin datos de prueba', async () => {
      const r = await be.rpc('servicio', 'pruebas_limpiar', {});
      assert.ok(!r.error, JSON.stringify(r.error) + '  (¿corriste supabase/tests/pruebas_utilidades.sql en el servidor?)');
      for (const [tabla, filtro] of [['tickets', { id: S.ticketA }], ['tickets', { id: S.ticketB }], ['productos', { id: S.p1 }], ['marcas', { id: S.marca0 }],
        ['existencias', { producto_id: S.p1 }], ['resumen_ventas_dia', { caja_id: CAJA[0] }], ['resumen_ventas_dia', { caja_id: CAJA[1] }],
        ['resumen_producto_dia', { producto_id: S.p1 }], ['turnos_caja', { id: S.turno0 }], ['productos_familia', { id: S.fam1 }]]) {
        assert.equal((await be.leer(tabla, filtro)).length, 0, `quedaron filas de ${tabla}`);
      }
      assert.equal((await be.leer('ajustes', { clave: 'negocio_prueba_nombre' })).length, 0);
      const mant = (await be.leer('sync_mantenimiento'))[0];
      assert.equal(mant.horizonte_purga, null);
    });
  } else {
    console.log('  (limpieza omitida por --sin-limpieza; corre select pruebas_limpiar() con service_role cuando termines)');
  }

  await be.cerrar();
  const fallos = resultados.filter((r) => !r.ok);
  console.log(`\n${resultados.length - fallos.length}/${resultados.length} pruebas pasaron${fallos.length ? ` · ${fallos.length} FALLARON` : ''}\n`);
  process.exit(fallos.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
