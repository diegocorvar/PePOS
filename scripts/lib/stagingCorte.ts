// Prueba REAL contra `pepos-staging` de la rama corte-seguido-promos: dos cajas (T0 = A, T1 = B, las cuentas de staging)
// con el motor de sync de verdad (MotorSync, fetch nativo) y los repositorios reales.
//  1. Promociones: alta y edicion en A, B las baja y las aplica en F1; dos promociones intercambian su «desde» y la
//     bajada no choca con UNIQUE(producto_id, cantidad_desde); la baja logica viaja.
//  2. Corte compartido: B sigue a A, fondo unico, mismo resumen en las dos, A corta, B rota sola; el cierre sube antes
//     que la apertura y nadie registra pull_choque_local; el historial coincide.
//  3. B vuelve a corte propio: el historial se conserva y su turno pasa a ser independiente.
//
// SOLO staging y SOLO si la nube esta vacia: siembra una base demo nueva (la herramienta oficial de carga inicial) y al
// terminar la vacia otra vez (limpiarTodo) y repone las filas previas de sync_terminales. Nunca lee pos.db real ni
// data/pos_eleventa.db. Uso: npm run test:staging:corte
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDatabase, getDb, initDatabase } from '../../electron/db/connection';
import { identidadActual } from '../../electron/db/identidad';
import { abrirTurnoConAviso, cerrarTurno, listarCortesCerrados, turnoAbierto } from '../../electron/db/repositories/turnos';
import { configurarCorteGrupo, estadoCorteGrupo, resumenActual } from '../../electron/db/repositories/corteGrupo';
import { guardarPromocion, listarPromociones, eliminarPromocion } from '../../electron/db/repositories/promociones';
import { agregarPorCodigo, cobrarTicket, obtenerTicket } from '../../electron/db/repositories/tickets';
import { autenticar, permisosDe } from '../../electron/db/repositories/usuarios';
import { cargarIdentidadTerminal } from '../../electron/main/terminal';
import { cerrarSesion, iniciarSesion } from '../../electron/main/session';
import { evaluarRotacion, reiniciarRotacion } from '../../electron/main/rotacionTurno';
import type { ConfigSync } from '../../electron/main/configSync';
import { SesionSync, type AlmacenSesion } from '../../electron/main/sync/authSync';
import type { TokensAuth } from '../../electron/main/sync/clienteSupabase';
import { contarPendientes } from '../../electron/main/sync/armarLote';
import { MotorSync } from '../../electron/main/sync/motor';
import { abrirSoloLectura, sembrar } from './seedSupabase';
import { marcarBaseline } from './baseline';
import { DestinoHttp } from './destinoHttp';
import { prepararCaja } from './prepararCaja';

const RAIZ = process.env.PEPOS_RAIZ ?? process.cwd();
const BOLILLO = '2000000000039';
const REFRESCO = '2000000000053';
const ID_REFRESCO = 5;

interface Caja {
  nombre: string;
  cajaId: number;
  ruta: string;
  userData: string;
  correo: string;
  password: string;
  sesion: SesionSync;
  motor: MotorSync;
  usuarioId: number;
}

const resultados: { escenario: string; ok: boolean }[] = [];
let actual: { escenario: string; ok: boolean } | null = null;
const escenario = (nombre: string): void => {
  actual = { escenario: nombre, ok: true };
  resultados.push(actual);
  console.log(`\n=== ${nombre}`);
};
const verificar = (cond: boolean, texto: string): void => {
  console.log(`  ${cond ? '✓' : '✗'} ${texto}`);
  if (!cond && actual) actual.ok = false;
};
const igual = <T>(a: T, b: T, texto: string): void => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  verificar(ok, ok ? texto : `${texto} (obtenido ${JSON.stringify(a)}, esperado ${JSON.stringify(b)})`);
};
const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

function entorno() {
  const archivo = path.join(RAIZ, '.env.staging.local');
  if (!fs.existsSync(archivo)) throw new Error('Falta .env.staging.local (esta prueba solo corre contra pepos-staging)');
  process.loadEnvFile(archivo);
  if (process.env.PEPOS_ENTORNO_PRUEBAS !== 'staging') throw new Error('PEPOS_ENTORNO_PRUEBAS debe ser staging');
  const g = (k: string): string => {
    const v = process.env[k];
    if (!v) throw new Error(`Falta ${k} en .env.staging.local`);
    return v;
  };
  return {
    url: g('SUPABASE_URL').replace(/\/+$/, ''),
    anon: g('SUPABASE_ANON_KEY'),
    servicio: g('SUPABASE_SERVICE_ROLE_KEY'),
    t0: [g('PEPOS_T0_EMAIL'), g('PEPOS_T0_PASSWORD')] as const,
    t1: [g('PEPOS_T1_EMAIL'), g('PEPOS_T1_PASSWORD')] as const,
  };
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

async function main(): Promise<void> {
  const env = entorno();
  const encabezados = { apikey: env.servicio, Authorization: `Bearer ${env.servicio}`, 'Content-Type': 'application/json' };
  const rest = async (ruta: string, init: RequestInit = {}): Promise<any> => {
    const r = await fetch(`${env.url}/rest/v1/${ruta}`, { ...init, headers: { ...encabezados, ...(init.headers ?? {}) } });
    const texto = await r.text();
    if (!r.ok) throw new Error(`${init.method ?? 'GET'} ${ruta.split('?')[0]}: HTTP ${r.status} ${texto.slice(0, 200)}`);
    return texto ? JSON.parse(texto) : null;
  };
  const destino = new DestinoHttp({ url: env.url, serviceRoleKey: env.servicio });

  // ---- La nube debe estar vacia: esta prueba la siembra y la vacia al final (nunca pisa datos ajenos)
  if (await destino.hayActividad()) throw new Error('pepos-staging tiene actividad (sync_log): esta prueba solo corre sobre una nube vacia');
  if ((await rest('productos?select=id&limit=1')).length > 0) throw new Error('pepos-staging tiene productos: esta prueba solo corre sobre una nube vacia');
  const terminalesAntes = (await rest('sync_terminales?select=*')) as Record<string, unknown>[];
  console.log(`Nube vacia. sync_terminales previas: ${terminalesAntes.length} fila(s) (se reponen al final)`);

  const carpeta = fs.mkdtempSync(path.join(process.env.PEPOS_PRUEBAS_TMP ?? os.tmpdir(), 'pepos-staging-corte-'));
  const carpetaSql = path.join(RAIZ, 'electron', 'db');
  const cajas: Caja[] = [];
  let activa: Caja | null = null;
  const t0 = Date.now();
  try {
    // ---- Base demo nueva (terminal 0) sembrada con la herramienta oficial de carga inicial
    const dirA = path.join(carpeta, 'A');
    fs.mkdirSync(dirA, { recursive: true });
    const semilla = path.join(carpeta, 'semilla.db');
    fs.writeFileSync(path.join(dirA, 'terminal.json'), JSON.stringify({ terminal_id: 0, caja_id: 1, serie: 'A', entorno: 'staging' }));
    initDatabase({ rutaBd: semilla, carpetaSql, cargarDemo: true });
    closeDatabase();
    const ro = abrirSoloLectura(semilla);
    const r = await sembrar(ro, destino, 12, () => undefined);
    ro.close();
    const rw = new Database(semilla);
    const b = marcarBaseline(rw, r.manifiesto);
    rw.close();
    console.log(`Siembra: ${r.segundos} s · cola alineada (quedan ${b.restantes})`);
    const rutaA = path.join(dirA, 'pos.db');
    fs.copyFileSync(semilla, rutaA);
    const prep = prepararCaja({ origen: semilla, destinoDir: path.join(carpeta, 'B'), terminalId: 1, serie: 'B', entorno: 'staging' });

    const armar = (nombre: string, cajaId: number, cred: readonly [string, string], ruta: string, userData: string): Caja => {
      const cfg: ConfigSync = { habilitado: true, entorno: 'staging', url: env.url, publishable_key: env.anon, correo: cred[0] };
      const sesion = new SesionSync({ config: () => cfg, almacen: almacenEnMemoria(), terminalLocal: () => identidadActual()?.terminalId ?? null });
      const motor = new MotorSync({ db: getDb, config: () => cfg, sesion: () => sesion, identidad: identidadActual });
      const c: Caja = { nombre, cajaId, ruta, userData, correo: cred[0], password: cred[1], sesion, motor, usuarioId: 0 };
      cajas.push(c);
      return c;
    };
    const A = armar('A', 1, env.t0, rutaA, dirA);
    const B = armar('B', prep.cajaId, env.t1, prep.rutaBd, path.dirname(prep.rutaBd));
    const activar = (c: Caja): Caja => {
      if (activa === c) return c;
      if (activa) {
        cerrarSesion();
        closeDatabase();
      }
      initDatabase({ rutaBd: c.ruta, carpetaSql, cargarDemo: false });
      const e = cargarIdentidadTerminal(c.userData);
      if (e.error) throw new Error(`identidad de ${c.nombre}: ${e.error}`);
      reiniciarRotacion();
      const u = autenticar('admin', 'admin123');
      iniciarSesion(u, permisosDe(u.id));
      c.usuarioId = u.id;
      activa = c;
      return c;
    };
    const ciclo = async (c: Caja): Promise<void> => {
      activar(c);
      await c.motor.ciclo(true);
      evaluarRotacion(); // lo que hace servicio.ts al bajar datos de caja
      const est = c.motor.estado();
      console.log(`    [${c.nombre}] ${est.fase}${est.mensaje ? ` · ${est.mensaje}` : ''} · ${est.resumen?.texto ?? ''}`);
    };
    const vender = (c: Caja, codigo: string, cantidad: number): number => {
      activar(c);
      const ctx = { turnoId: turnoAbierto(c.cajaId)!.id, usuarioId: c.usuarioId };
      const ag = agregarPorCodigo(null, codigo, cantidad, ctx);
      if (ag.tipo !== 'agregado') throw new Error(`no se agrego ${codigo}: ${ag.tipo}`);
      const total = obtenerTicket(ag.ticket.id).totales.totalCentavos;
      cobrarTicket({ ticketId: ag.ticket.id, pagos: [{ metodo: 'efectivo', montoCentavos: total, recibidoCentavos: total }], clienteId: null }, ctx);
      return total;
    };
    const conflictosLocales = (c: Caja): number => (activar(c), getDb().prepare('SELECT COUNT(*) FROM sync_conflictos').pluck().get() as number);
    const choques = (c: Caja): number =>
      (activar(c), getDb().prepare("SELECT COUNT(*) FROM sync_conflictos WHERE tipo = 'pull_choque_local'").pluck().get() as number);
    const pendientes = (c: Caja): number => (activar(c), contarPendientes(getDb()));

    for (const c of [A, B]) {
      activar(c);
      await c.sesion.iniciar(c.correo, c.password);
    }
    await ciclo(A);
    await ciclo(B);

    // ======================= 1. Promociones =======================
    escenario('1. Promociones: A las administra, B las baja y las aplica; el intercambio de «desde» no choca');
    activar(A);
    const demo = listarPromociones().find((p) => p.productoId === ID_REFRESCO)!;
    const p1 = guardarPromocion({ id: demo.id, nombre: 'Tres a cinco', productoId: ID_REFRESCO, desde: 3, hasta: 5, precioCentavos: 1700 });
    const p2 = guardarPromocion({ nombre: 'Media caja', productoId: ID_REFRESCO, desde: 6, hasta: null, precioCentavos: 1600 });
    await ciclo(A);
    igual(pendientes(A), 0, 'A subio sus promociones');
    await ciclo(B);
    activar(B);
    const enB = () => listarPromociones().filter((p) => p.productoId === ID_REFRESCO).map((p) => [p.id, p.desde, p.hasta, p.precioCentavos]);
    igual(enB(), [[p1.id, 3, 5, 1700], [p2.id, 6, null, 1600]], 'B tiene las dos promociones');
    const ctxB0 = { turnoId: (turnoAbierto(B.cajaId) ?? abrirTurnoConAviso(B.cajaId, B.usuarioId, 0).turno).id, usuarioId: B.usuarioId };
    const ag = agregarPorCodigo(null, REFRESCO, 3, ctxB0);
    const l = ag.tipo === 'agregado' ? obtenerTicket(ag.ticket.id).lineas[0] : null;
    igual([l?.tipoPrecio, l?.precioUnitarioCentavos], ['promocion', 1700], 'F1 en B: 3 refrescos a precio de promocion');
    if (ag.tipo === 'agregado') {
      const total = obtenerTicket(ag.ticket.id).totales.totalCentavos;
      cobrarTicket({ ticketId: ag.ticket.id, pagos: [{ metodo: 'efectivo', montoCentavos: total, recibidoCentavos: total }], clienteId: null }, ctxB0);
    }
    // Intercambio de «desde» en A, sin traslapes en ningun paso: p1 queda 6+ y p2 3–5
    activar(A);
    guardarPromocion({ id: p2.id, nombre: 'Media caja', productoId: ID_REFRESCO, desde: 6, hasta: 9, precioCentavos: 1600 });
    guardarPromocion({ id: p1.id, nombre: 'Tres a cinco', productoId: ID_REFRESCO, desde: 10, hasta: null, precioCentavos: 1700 });
    guardarPromocion({ id: p2.id, nombre: 'Media caja', productoId: ID_REFRESCO, desde: 3, hasta: 5, precioCentavos: 1600 });
    guardarPromocion({ id: p1.id, nombre: 'Tres a cinco', productoId: ID_REFRESCO, desde: 6, hasta: null, precioCentavos: 1700 });
    await ciclo(A);
    await ciclo(B);
    igual(enB(), [[p2.id, 3, 5, 1600], [p1.id, 6, null, 1700]], 'B aplico el intercambio');
    igual(conflictosLocales(B), 0, 'B sin conflictos (ni pull_choque_local) al bajar la ficha');
    activar(A);
    eliminarPromocion(p1.id);
    await ciclo(A);
    await ciclo(B);
    igual(enB(), [[p2.id, 3, 5, 1600]], 'la baja logica llego a B');
    igual(
      (await rest(`promociones_cantidad?select=id,activa&producto_id=eq.${ID_REFRESCO}&order=id`)).map((x: { id: number; activa: number | boolean }) => [x.id, Number(x.activa)]),
      [[p1.id, 0], [p2.id, 1]].sort((x, y) => x[0] - y[0]),
      'la nube tiene las mismas filas (la eliminada con activa = 0)',
    );

    // ======================= 2. Corte compartido =======================
    escenario('2. B sigue el corte de A: fondo unico, mismo resumen, A corta y B rota sola sin choques');
    // B cierra su turno propio de la venta anterior antes de unirse (corte normal)
    activar(B);
    const tB0 = turnoAbierto(B.cajaId)!;
    cerrarTurno(tB0.id, B.usuarioId, resumenActual(tB0.id).efectivoEsperadoCentavos);
    configurarCorteGrupo(0);
    await ciclo(B);
    await ciclo(A);
    activar(A);
    igual(estadoCorteGrupo().grupo, ['A', 'B'], 'A ve el grupo A+B');
    await dormir(1100);
    const apA = abrirTurnoConAviso(A.cajaId, A.usuarioId, 100_000);
    igual(apA.avisoFondo, null, 'A abre con su fondo sin aviso');
    const ventaA = vender(A, BOLILLO, 2);
    await ciclo(A);
    await ciclo(B);
    activar(B);
    const apB = abrirTurnoConAviso(B.cajaId, B.usuarioId, 50_000);
    igual(apB.turno.fondoInicialCentavos, 0, 'B abre con fondo 0: el fondo ya lo registro A');
    verificar(/caja A/.test(apB.avisoFondo ?? ''), `aviso de fondo en B: «${apB.avisoFondo}»`);
    const ventaB = vender(B, BOLILLO, 4);
    await ciclo(B);
    await ciclo(A);
    await ciclo(B);
    const esperado = 100_000 + ventaA + ventaB;
    const vista = (c: Caja) => {
      activar(c);
      const rr = resumenActual(turnoAbierto(c.cajaId)!.id);
      return { esperado: rr.efectivoEsperadoCentavos, fondo: rr.fondoInicialCentavos, tickets: rr.numeroTickets, cajas: rr.grupo?.cajas, porCaja: rr.grupo?.porCaja.map((p) => [p.caja, p.efectivoCentavos]) };
    };
    const vA = vista(A);
    const vB = vista(B);
    igual(vA, vB, 'A y B calculan el mismo resumen del grupo');
    igual(vA.esperado, esperado, `efectivo esperado del grupo $${(esperado / 100).toFixed(2)}`);
    igual(vA.porCaja, [['A', 100_000 + ventaA], ['B', ventaB]], 'efectivo por caja');
    await dormir(1100);
    activar(A);
    const turnoA = turnoAbierto(A.cajaId)!.id;
    const corte = cerrarTurno(turnoA, A.usuarioId, esperado);
    igual(corte.diferenciaCentavos, 0, 'A corta el grupo y cuadra');
    await ciclo(A);
    await dormir(1100);
    activar(B);
    const turnoB = turnoAbierto(B.cajaId)!.id;
    await ciclo(B); // baja el corte de A y rota
    activar(B);
    const nuevoB = turnoAbierto(B.cajaId)!;
    verificar(nuevoB.id !== turnoB, 'B roto su turno al recibir el corte de A');
    const viejoB = getDb().prepare('SELECT estado, efectivo_contado_centavos FROM turnos_caja WHERE id = ?').get(turnoB) as { estado: string; efectivo_contado_centavos: number | null };
    igual([viejoB.estado, viejoB.efectivo_contado_centavos, nuevoB.fondoInicialCentavos], ['cerrado', null, 0], 'cierre sin conteo y turno nuevo con fondo 0');
    await ciclo(B);
    igual(pendientes(B), 0, 'B subio el cierre y la apertura');
    const nubeB = (await rest(`turnos_caja?select=id,estado&id=in.(${turnoB},${nuevoB.id})&order=id`)) as { id: number; estado: string }[];
    igual(nubeB.map((x) => x.estado), ['cerrado', 'abierto'], 'en la nube: el viejo cerrado y el nuevo abierto');
    await ciclo(A);
    igual([choques(A), choques(B)], [0, 0], 'ninguna caja registro pull_choque_local');
    const historial = (c: Caja) => (activar(c), listarCortesCerrados(c.cajaId, { limite: 5 })[0]);
    const hA = historial(A);
    const hB = historial(B);
    igual([hA.caja, hA.efectivoEsperadoCentavos, hA.diferenciaCentavos], ['A', esperado, 0], 'historial de A: el corte del grupo');
    igual([hB.caja, hB.efectivoEsperadoCentavos, hB.diferenciaCentavos], ['A', esperado, 0], 'historial de B: el mismo corte');
    activar(A);
    const apA2 = abrirTurnoConAviso(A.cajaId, A.usuarioId, esperado);
    igual([apA2.turno.fondoInicialCentavos, apA2.avisoFondo], [esperado, null], 'A abre el periodo siguiente con su fondo (el 0 de la rotacion no cuenta)');
    await ciclo(A);
    await ciclo(B);

    // ======================= 3. B vuelve a corte propio =======================
    escenario('3. B vuelve a corte propio: conserva el historial y su turno pasa a ser independiente');
    activar(B);
    configurarCorteGrupo(null);
    evaluarRotacion();
    await ciclo(B);
    await ciclo(A);
    activar(A);
    igual(estadoCorteGrupo().grupo ?? [], [], 'A ya no tiene grupo');
    activar(B);
    const rB = resumenActual(turnoAbierto(B.cajaId)!.id);
    igual(rB.grupo ?? null, null, 'el turno de B es independiente');
    igual(historial(B).efectivoEsperadoCentavos, esperado, 'B conserva el corte del grupo en su historial');
    await ciclo(B);
    await ciclo(A);
    igual([conflictosLocales(A), conflictosLocales(B)], [0, 0], 'sin conflictos locales en A ni en B');
    igual((await rest('sync_conflictos?select=id')).length, 0, 'sin conflictos en la nube');
    igual([pendientes(A), pendientes(B)], [0, 0], 'colas vacias');
  } finally {
    for (const c of cajas) c.motor.detener();
    try {
      cerrarSesion();
      closeDatabase();
    } catch {
      // ya cerrada
    }
    // ---- Limpieza: la nube vuelve a quedar vacia y con las mismas filas de sync_terminales
    console.log('\nLimpieza de pepos-staging…');
    await destino.limpiarTodo(() => undefined);
    if (terminalesAntes.length > 0) {
      await rest('sync_terminales', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(terminalesAntes) });
    }
    const quedan = {
      sync_log: await destino.hayActividad(),
      productos: (await rest('productos?select=id&limit=1')).length,
      turnos: (await rest('turnos_caja?select=id&limit=1')).length,
      ajustes: (await rest('ajustes?select=clave&limit=1')).length,
      terminales: JSON.stringify(await rest('sync_terminales?select=*')) === JSON.stringify(terminalesAntes),
    };
    console.log(`  despues de limpiar: ${JSON.stringify(quedan)}`);
    fs.rmSync(carpeta, { recursive: true, force: true });
  }
  console.log(`\nDuracion: ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  console.log('\n===== RESUMEN =====');
  for (const r of resultados) console.log(`${r.ok ? 'OK ' : 'FALLA'}  ${r.escenario}`);
  process.exit(resultados.length > 0 && resultados.every((r) => r.ok) ? 0 : 1);
}

main().catch((e) => {
  console.error('ERROR:', e instanceof Error ? e.stack : e);
  process.exit(2);
});
