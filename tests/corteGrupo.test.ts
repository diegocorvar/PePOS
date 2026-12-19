// Corte compartido entre cajas ("Seguir el corte de Caja A"): calculo puro de periodos, tres cajas reales (A, B, C)
// sincronizando contra Postgres en WASM (PGlite con las migraciones de supabase/), rotacion automatica de turnos y el
// orden cierre -> apertura en armarLote / aplicarPull.
//
// Las horas se fijan a mano (`hora`) antes de subir cada cambio: dentro de una prueba todo ocurre en el mismo segundo y
// los periodos dependen de la hora. Las horas fijadas son de 2026-01-10, anteriores a la hora real, asi lo que el
// codigo escribe con datetime('now') (rotaciones) siempre queda despues.
process.env.TZ = 'America/Mexico_City';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { closeDatabase, getDb } from '../electron/db/connection';
import { fijarIdentidad, identidadActual } from '../electron/db/identidad';
import { abrirTurno, abrirTurnoConAviso, cerrarTurno, listarCortesCerrados, registrarMovimientoCaja, turnoAbierto, ultimoCorteCerrado } from '../electron/db/repositories/turnos';
import {
  configurarCorteGrupo,
  estadoCorteGrupo,
  efectivoDisponible,
  movimientosActuales,
  resumenActual,
  resumenCorte,
} from '../electron/db/repositories/corteGrupo';
import { agregarPorCodigo, cobrarTicket, nuevoTicket, obtenerTicket } from '../electron/db/repositories/tickets';
import { registrarDevolucion } from '../electron/db/repositories/devoluciones';
import { autenticar, permisosDe } from '../electron/db/repositories/usuarios';
import { cargarIdentidadTerminal, rutaTerminal } from '../electron/main/terminal';
import { cerrarSesion, iniciarSesion } from '../electron/main/session';
import { evaluarRotacion, fijarBorradorActivo, liberarRotacion, marcarCobro, reiniciarRotacion } from '../electron/main/rotacionTurno';
import type { ConfigSync } from '../electron/main/configSync';
import { SesionSync, type AlmacenSesion } from '../electron/main/sync/authSync';
import type { TokensAuth } from '../electron/main/sync/clienteSupabase';
import { armarLote } from '../electron/main/sync/armarLote';
import { aplicarPagina, type PaginaPull } from '../electron/main/sync/aplicarPull';
import { MotorSync } from '../electron/main/sync/motor';
import { prepararCaja } from '../scripts/lib/prepararCaja';
import { CalculoGrupos, leerConfigCorte, motivoNoPuedeSeguir, type ConfigCorteTerminal, type TurnoCorte } from '../src/utils/corteGrupo';
import { construirId } from '../src/utils/idsGlobales';
import { abrir, baseNueva, cerrarYBorrar, TERMINAL_A } from './ayudas';
import { Pg, ServidorSimulado } from './ayudasPg';

const CODIGO_BOLILLO = '2000000000039';
const DIA = '2026-01-10';
/** Hora fija del dia de prueba: 08:00 + `min` minutos (y `seg` segundos). */
const H = (min: number, seg = 0): string => {
  const total = 8 * 60 + min;
  const hh = String(Math.floor(total / 60)).padStart(2, '0');
  const mm = String(total % 60).padStart(2, '0');
  return `${DIA} ${hh}:${mm}:${String(seg).padStart(2, '0')}`;
};

// ---------------------------------------------------------------------
// 1. Calculo puro
// ---------------------------------------------------------------------
const cfg = (entradas: [number, Partial<ConfigCorteTerminal>][]): Map<number, ConfigCorteTerminal> =>
  new Map(entradas.map(([t, c]) => [t, { lider: null, desde: null, ancla: null, historial: [], ...c }]));
const turno = (terminal: number, n: number, abiertoEn: string, cerradoEn: string | null, contado: number | null, fondo = 0): TurnoCorte => ({
  id: construirId(terminal, n),
  terminal,
  abiertoEn,
  cerradoEn,
  contadoCentavos: contado,
  fondoCentavos: fondo,
});

test('calculo: el grupo de A es {A, B, C}; cualquiera corta y cada caja usa su limite (ancla al unirse)', () => {
  const c = cfg([
    [1, { lider: 0, desde: H(5), ancla: H(-60) }],
    [2, { lider: 0, desde: H(6), ancla: null }],
  ]);
  const calc = new CalculoGrupos(c, [
    turno(0, 1, H(-120), H(-1), 1000), // ultimo corte propio de A antes del grupo
    turno(0, 2, H(0), null, null, 50000),
    turno(1, 1, H(-59), null, null, 30000), // B se une con su turno ya abierto (se abrio tras su ancla)
    turno(2, 1, H(7), null, null),
  ]);
  assert.equal(calc.liderEn(1, null), 0);
  assert.equal(calc.liderEn(2, null), 0);
  const p = calc.periodo(0, null);
  assert.deepEqual(
    p.map((s) => [s.terminal, s.desde, s.hasta]),
    [
      [0, H(-1), null],
      [1, H(-60), null],
      [2, null, null],
    ],
  );
  // Fondo: el de A (abierto despues del corte anterior) y el de B, que entra al cajon compartido al unirse
  const f = calc.fondos(p, p[0].desde);
  assert.deepEqual(f.contados.map((t) => t.fondoCentavos).sort(), [30000, 50000]);
  assert.equal(f.duplicados.length, 0);

  // B corta a las 08:20: periodo (anclas, 08:20] y el siguiente empieza ahi para las tres cajas
  const conCorte = new CalculoGrupos(c, [...calc.turnos.filter((t) => t.id !== construirId(1, 1)), turno(1, 1, H(-59), H(20), 1234, 30000), turno(1, 2, H(21), null, null)]);
  const fin = { t: H(20), id: construirId(1, 1) };
  assert.deepEqual(conCorte.periodo(0, fin).map((s) => [s.terminal, s.desde, s.hasta]), [
    [0, H(-1), H(20)],
    [1, H(-60), H(20)],
    [2, null, H(20)],
  ]);
  assert.deepEqual(conCorte.periodo(0, null).map((s) => [s.terminal, s.desde, s.hasta]), [
    [0, H(20), null],
    [1, H(20), null],
    [2, H(20), null],
  ]);
  // A y C deben rotar (el corte lo hizo otra caja despues de que abrieron); B no (es su propio corte)
  assert.equal(conCorte.cortesAjenosDespues(0, H(0)).length, 1);
  assert.equal(conCorte.cortesAjenosDespues(2, H(7)).length, 1);
  assert.equal(conCorte.cortesAjenosDespues(1, H(21)).length, 0);
});

test('calculo: empate al segundo, cortes del mismo segundo y salida de un grupo', () => {
  const c = cfg([[1, { lider: 0, desde: H(1), ancla: H(0) }]]);
  // A y B cortan en el MISMO segundo: el segundo periodo (ordenado por id) queda vacio, nada se cuenta dos veces
  const calc = new CalculoGrupos(c, [turno(0, 1, H(0), H(10), 0), turno(1, 1, H(0), H(10), 0)]);
  const p1 = calc.periodo(0, { t: H(10), id: construirId(0, 1) });
  const p2 = calc.periodo(0, { t: H(10), id: construirId(1, 1) });
  assert.deepEqual(p1.map((s) => [s.desde, s.hasta]), [
    [null, H(10)],
    [H(0), H(10)],
  ]);
  assert.ok(p2.every((s) => s.desde === H(10) && s.hasta === H(10)), 'el segundo corte del mismo segundo no repite nada');

  // B deja el grupo a las 08:30: lo suyo hasta 08:30 cuenta en el siguiente corte de A; despues es propio
  const salida = cfg([[1, { lider: null, desde: H(30), historial: [{ lider: 0, desde: H(1), ancla: H(0), hasta: H(30) }] }]]);
  const calc2 = new CalculoGrupos(salida, [turno(0, 1, H(0), H(10), 0), turno(0, 2, H(11), null, null), turno(1, 1, H(0), null, null)]);
  assert.deepEqual(calc2.periodo(0, null).map((s) => [s.terminal, s.desde, s.hasta]), [
    [0, H(10), null],
    [1, H(10), H(30)],
  ]);
  assert.deepEqual(calc2.periodo(1, null).map((s) => [s.terminal, s.desde, s.hasta]), [[1, H(30), null]]);
  assert.equal(calc2.liderEn(1, null), 1);
});

test('calculo: sin cadenas ni ciclos y fondo duplicado de dos cajas sin red', () => {
  const c = cfg([
    [1, { lider: 0, desde: H(1) }],
    [2, { lider: 1, desde: H(1) }], // C sigue a B, que sigue a A: el vinculo de C no vale
  ]);
  const calc = new CalculoGrupos(c, []);
  assert.equal(calc.liderEn(2, null), 2);
  assert.match(motivoNoPuedeSeguir(c, 2, 1) ?? '', /ya sigue/);
  assert.match(motivoNoPuedeSeguir(c, 0, 3) ?? '', /siguen el corte de esta/);
  assert.equal(motivoNoPuedeSeguir(c, 2, 0), null);

  const c2 = cfg([[1, { lider: 0, desde: H(1), ancla: H(0) }]]);
  const calc2 = new CalculoGrupos(c2, [turno(0, 1, H(0), H(10), 100), turno(0, 2, H(11), null, null, 70000), turno(1, 1, H(12), null, null, 90000)]);
  const p = calc2.periodo(0, null);
  const f = calc2.fondos(p, p[0].desde);
  assert.deepEqual(f.contados.map((t) => t.fondoCentavos), [70000], 'el primero por hora de apertura');
  assert.deepEqual(f.duplicados.map((t) => t.fondoCentavos), [90000]);
  // Una clave danada deja corte propio
  assert.equal(leerConfigCorte('{no json').lider, null);
  assert.equal(leerConfigCorte(JSON.stringify({ lider: 0, desde: 'ayer' })).lider, null);
});

// ---------------------------------------------------------------------
// 2. Tres cajas reales contra PGlite
// ---------------------------------------------------------------------
interface Caja {
  nombre: 'A' | 'B' | 'C';
  terminalId: number;
  cajaId: number;
  ruta: string;
  userData: string;
  correo: string;
  sesion: SesionSync;
  motor: MotorSync;
  usuarioId: number;
}

interface Tres {
  carpeta: string;
  pg: Pg;
  A: Caja;
  B: Caja;
  C: Caja;
  activar(c: Caja): Caja;
  /** Sube y baja; despues revisa la rotacion como lo hace la app al bajar cambios de caja */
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

async function montarTres(): Promise<Tres> {
  const { carpeta, ruta } = baseNueva(true);
  const userDataA = path.join(carpeta, 'A');
  fs.mkdirSync(userDataA, { recursive: true });
  fs.writeFileSync(rutaTerminal(userDataA), JSON.stringify({ terminal_id: 0, caja_id: 1, serie: 'A' }));
  cargarIdentidadTerminal(userDataA);
  getDb().prepare('UPDATE productos SET inventario_actual = 100 WHERE id = 3').run();
  getDb().exec('DELETE FROM sync_pendiente');
  closeDatabase();
  const prepB = prepararCaja({ origen: ruta, destinoDir: path.join(carpeta, 'B'), terminalId: 1, serie: 'B', entorno: 'staging' });
  const prepC = prepararCaja({ origen: ruta, destinoDir: path.join(carpeta, 'C'), terminalId: 2, serie: 'C', entorno: 'staging' });

  const pg = await Pg.crear();
  const srv = new ServidorSimulado(pg, {
    'caja0@ejemplo.mx': { password: 'clave', terminalId: 0 },
    'caja1@ejemplo.mx': { password: 'clave', terminalId: 1 },
    'caja2@ejemplo.mx': { password: 'clave', terminalId: 2 },
  });
  const armar = (nombre: Caja['nombre'], terminalId: number, cajaId: number, rutaBd: string, userData: string): Caja => {
    const correo = `caja${terminalId}@ejemplo.mx`;
    const cfgSync: ConfigSync = { habilitado: true, entorno: 'staging', url: srv.url, publishable_key: 'p'.repeat(40), correo };
    const sesion = new SesionSync({ config: () => cfgSync, almacen: almacenEnMemoria(), terminalLocal: () => identidadActual()?.terminalId ?? null, fetchFn: srv.fetch as typeof fetch });
    const motor = new MotorSync({ db: getDb, config: () => cfgSync, sesion: () => sesion, identidad: identidadActual, fetchFn: srv.fetch as typeof fetch, aleatorio: () => 0.5 });
    return { nombre, terminalId, cajaId, ruta: rutaBd, userData, correo, sesion, motor, usuarioId: 0 };
  };
  const A = armar('A', 0, 1, ruta, userDataA);
  const B = armar('B', 1, prepB.cajaId, prepB.rutaBd, path.join(carpeta, 'B'));
  const C = armar('C', 2, prepC.cajaId, prepC.rutaBd, path.join(carpeta, 'C'));
  let activa: Caja | null = null;
  const t: Tres = {
    carpeta,
    pg,
    A,
    B,
    C,
    activar(c) {
      if (activa === c) return c;
      if (activa) {
        cerrarSesion();
        closeDatabase();
      }
      abrir(c.ruta);
      assert.equal(cargarIdentidadTerminal(c.userData).error, null);
      const u = autenticar('admin', 'admin123');
      iniciarSesion(u, permisosDe(u.id));
      c.usuarioId = u.id;
      activa = c;
      return c;
    },
    async ciclo(c) {
      t.activar(c);
      await c.motor.ciclo(true);
      evaluarRotacion();
    },
    async cerrar() {
      for (const c of [A, B, C]) c.motor.detener();
      cerrarSesion();
      reiniciarRotacion();
      await pg.cerrar();
      cerrarYBorrar(carpeta);
    },
  };
  for (const c of [A, B, C]) {
    t.activar(c);
    await c.sesion.iniciar(c.correo, 'clave');
  }
  return t;
}

/** Fija la hora de una fila local (antes de subirla). */
function hora(tabla: string, id: number, columna: string, valor: string): void {
  getDb().prepare(`UPDATE ${tabla} SET ${columna} = ? WHERE id = ?`).run(valor, id);
}

/** Corrige la fecha `desde` del vinculo de esta terminal (configurarCorteGrupo usa la hora real). */
function desdeVinculo(terminal: number, valor: string): void {
  const db = getDb();
  const clave = `negocio_corte_terminal_${terminal}`;
  const c = JSON.parse(db.prepare('SELECT valor FROM ajustes WHERE clave = ?').pluck().get(clave) as string) as Record<string, unknown>;
  c.desde = valor;
  db.prepare('UPDATE ajustes SET valor = ? WHERE clave = ?').run(JSON.stringify(c), clave);
}

function abrirEn(c: Caja, fondo: number, cuando: string): number {
  const t = abrirTurno(c.cajaId, c.usuarioId, fondo);
  hora('turnos_caja', t.id, 'abierto_en', cuando);
  return t.id;
}

/** Vende `cantidad` bolillos en efectivo y fija la hora del cobro. Devuelve el total. */
function vender(c: Caja, cantidad: number, cuando: string): { ticketId: number; total: number } {
  const turnoId = turnoAbierto(c.cajaId)!.id;
  const ctx = { turnoId, usuarioId: c.usuarioId };
  const r = agregarPorCodigo(null, CODIGO_BOLILLO, cantidad, ctx);
  if (r.tipo !== 'agregado') throw new Error('no se agrego');
  const total = obtenerTicket(r.ticket.id).totales.totalCentavos;
  cobrarTicket({ ticketId: r.ticket.id, pagos: [{ metodo: 'efectivo', montoCentavos: total, recibidoCentavos: total }], clienteId: null }, ctx);
  hora('tickets', r.ticket.id, 'creado_en', cuando);
  hora('tickets', r.ticket.id, 'cerrado_en', cuando);
  return { ticketId: r.ticket.id, total };
}

/** Fija la hora de la rotacion que acaba de ocurrir (cierre del viejo y apertura del nuevo) */
function horaRotacion(c: Caja, cuando: string): void {
  const db = getDb();
  const nuevo = turnoAbierto(c.cajaId)!;
  const viejo = db.prepare("SELECT id FROM turnos_caja WHERE caja_id = ? AND estado = 'cerrado' ORDER BY id DESC LIMIT 1").pluck().get(c.cajaId) as number;
  hora('turnos_caja', viejo, 'cerrado_en', cuando);
  hora('turnos_caja', nuevo.id, 'abierto_en', cuando);
}

const choques = (): number => getDb().prepare("SELECT COUNT(*) FROM sync_conflictos WHERE tipo = 'pull_choque_local'").pluck().get() as number;

async function convergir(t: Tres, vueltas = 2): Promise<void> {
  for (let i = 0; i < vueltas; i++) for (const c of [t.A, t.B, t.C]) await t.ciclo(c);
}

/** B y C siguen a A; A abre con fondo $1,000 y las tres venden. */
async function escenarioBase(t: Tres): Promise<{ precio: number }> {
  t.activar(t.A);
  abrirEn(t.A, 100_000, H(0));
  const { total } = vender(t.A, 2, H(10));
  await t.ciclo(t.A);

  t.activar(t.B);
  configurarCorteGrupo(0);
  desdeVinculo(1, H(1));
  abrirEn(t.B, 0, H(2));
  vender(t.B, 1, H(12));
  await t.ciclo(t.B); // B ya ve el fondo y las ventas de A: la salida se valida contra el efectivo del grupo
  registrarMovimientoCaja(turnoAbierto(t.B.cajaId)!.id, t.B.usuarioId, 'salida', 5_000, 'Garrafones');
  hora('movimientos_caja', getDb().prepare('SELECT MAX(id) FROM movimientos_caja').pluck().get() as number, 'creado_en', H(13));
  await t.ciclo(t.B);

  t.activar(t.C);
  configurarCorteGrupo(0);
  desdeVinculo(2, H(1));
  abrirEn(t.C, 0, H(3));
  vender(t.C, 3, H(14));
  await t.ciclo(t.C);
  await convergir(t);
  return { precio: total / 2 };
}

test('B y C siguen a A: las tres cajas calculan el mismo resumen, movimientos y etiquetas; el corte de B rota a A y a C', async () => {
  const t = await montarTres();
  try {
    const { precio } = await escenarioBase(t);
    const esperado = 100_000 + 6 * precio - 5_000;
    const vistas = [];
    for (const c of [t.A, t.B, t.C]) {
      t.activar(c);
      const r = resumenActual(turnoAbierto(c.cajaId)!.id);
      assert.ok(r.grupo, `${c.nombre} ve el corte compartido`);
      vistas.push({
        esperado: r.efectivoEsperadoCentavos,
        fondo: r.fondoInicialCentavos,
        tickets: r.numeroTickets,
        cajas: r.grupo!.cajas,
        lider: r.grupo!.lider,
        porCaja: r.grupo!.porCaja,
        movs: movimientosActuales(turnoAbierto(c.cajaId)!.id).map((m) => [m.caja, m.montoCentavos]),
      });
      assert.equal(choques(), 0, `sin choques en ${c.nombre}`);
    }
    assert.deepEqual(vistas[0], vistas[1]);
    assert.deepEqual(vistas[1], vistas[2]);
    assert.equal(vistas[0].esperado, esperado);
    assert.equal(vistas[0].fondo, 100_000);
    assert.equal(vistas[0].tickets, 3);
    assert.deepEqual(vistas[0].cajas, ['A', 'B', 'C']);
    assert.equal(vistas[0].lider, 'A');
    assert.deepEqual(vistas[0].movs, [['B', 5_000]]);
    assert.deepEqual(vistas[0].porCaja.map((p) => [p.caja, p.efectivoCentavos]), [
      ['A', 100_000 + 2 * precio],
      ['B', precio - 5_000],
      ['C', 3 * precio],
    ]);
    // Configuracion vista desde B
    t.activar(t.B);
    const e = estadoCorteGrupo();
    assert.equal(e.sigueAEtiqueta, 'A');
    assert.deepEqual(e.grupo, ['A', 'B', 'C']);
    assert.ok(!e.opciones.find((o) => o.etiqueta === 'C')!.disponible, 'C sigue a A: no puede ser lider');

    // B hace el corte del grupo (no solo A puede)
    const turnoB = turnoAbierto(t.B.cajaId)!.id;
    const corte = cerrarTurno(turnoB, t.B.usuarioId, esperado);
    hora('turnos_caja', turnoB, 'cerrado_en', H(20));
    const corteB = resumenCorte(turnoB);
    assert.equal(corte.diferenciaCentavos, 0);
    assert.equal(corteB.efectivoEsperadoCentavos, esperado);
    assert.equal(corteB.efectivoContadoCentavos, esperado);
    await t.ciclo(t.B);

    // A baja el corte de B y rota su turno: cierre sin conteo + turno nuevo con fondo 0, mismo usuario
    t.activar(t.A);
    const turnoA = turnoAbierto(t.A.cajaId)!.id;
    await t.ciclo(t.A);
    const nuevoA = turnoAbierto(t.A.cajaId)!;
    assert.notEqual(nuevoA.id, turnoA, 'A roto su turno');
    assert.equal(nuevoA.fondoInicialCentavos, 0);
    const viejoA = getDb().prepare('SELECT estado, efectivo_contado_centavos, usuario_apertura_id FROM turnos_caja WHERE id = ?').get(turnoA) as Record<string, unknown>;
    assert.equal(viejoA.estado, 'cerrado');
    assert.equal(viejoA.efectivo_contado_centavos, null);
    assert.equal(nuevoA.usuarioAperturaId, viejoA.usuario_apertura_id);
    horaRotacion(t.A, H(21));

    t.activar(t.C);
    const turnoC = turnoAbierto(t.C.cajaId)!.id;
    await t.ciclo(t.C);
    assert.notEqual(turnoAbierto(t.C.cajaId)!.id, turnoC, 'C roto su turno');
    horaRotacion(t.C, H(22));
    await convergir(t, 3);

    // Cada caja ve las rotaciones de las otras sin choques y su periodo nuevo vacio; el historial lista el corte de B
    for (const c of [t.A, t.B, t.C]) {
      t.activar(c);
      assert.equal(choques(), 0, `sin pull_choque_local en ${c.nombre}`);
      assert.equal(getDb().prepare("SELECT COUNT(*) FROM turnos_caja WHERE estado = 'abierto' GROUP BY caja_id HAVING COUNT(*) > 1").all().length, 0);
      const lista = listarCortesCerrados(c.cajaId, { limite: 50 });
      assert.deepEqual(
        lista.map((l) => [l.caja, l.efectivoEsperadoCentavos, l.diferenciaCentavos, l.numeroTickets]),
        [['B', esperado, 0, 3]],
        `historial de ${c.nombre}`,
      );
    }
    t.activar(t.A);
    const ahoraA = resumenActual(turnoAbierto(t.A.cajaId)!.id);
    assert.equal(ahoraA.efectivoEsperadoCentavos, 0);
    assert.equal(ahoraA.grupo?.desde, H(20));
    assert.equal(ahoraA.grupo?.ultimoCortePor, 'B');
    assert.equal(ultimoCorteCerrado(t.A.cajaId)?.efectivoContadoCentavos, esperado, 'sugerencia de fondo = conteo del grupo');
  } finally {
    await t.cerrar();
  }
});

test('ticket de B que llega tarde cae en el corte ya cerrado; empate al segundo; salidas y reembolsos validan contra el grupo', async () => {
  const t = await montarTres();
  try {
    const { precio } = await escenarioBase(t);
    // B vende a las 08:19 sin subir; A corta a las 08:20 sin verlo
    t.activar(t.B);
    const tarde = vender(t.B, 1, H(19));
    t.activar(t.A);
    const turnoA = turnoAbierto(t.A.cajaId)!.id;
    // Empate: lo cobrado por A en el MISMO segundo del corte entra en ese corte
    vender(t.A, 1, H(20));
    const visto = resumenActual(turnoA).efectivoEsperadoCentavos;
    cerrarTurno(turnoA, t.A.usuarioId, visto);
    hora('turnos_caja', turnoA, 'cerrado_en', H(20));
    assert.equal(resumenCorte(turnoA).diferenciaCentavos, 0);
    await t.ciclo(t.A);

    // B sube su venta y baja el corte de A: rota y su periodo nuevo NO incluye la venta tardia
    t.activar(t.B);
    await t.ciclo(t.B);
    horaRotacion(t.B, H(21));
    assert.equal(resumenActual(turnoAbierto(t.B.cajaId)!.id).numeroTickets, 0);
    await convergir(t, 2);

    // En A, el corte ya cerrado ahora incluye el ticket tardio de B (sobrante: A no lo vio al contar)
    t.activar(t.A);
    const despues = resumenCorte(turnoA);
    assert.equal(despues.efectivoEsperadoCentavos, visto + tarde.total);
    assert.equal(despues.diferenciaCentavos, -tarde.total);
    assert.equal(despues.numeroTickets, 5);

    // Validaciones desde B contra el periodo del grupo: B solo tiene $0 propios, el grupo si tiene efectivo
    abrirEn(t.A, 0, H(21));
    vender(t.A, 4, H(25));
    await t.ciclo(t.A);
    t.activar(t.B);
    await t.ciclo(t.B);
    const turnoB = turnoAbierto(t.B.cajaId)!.id;
    const disponible = efectivoDisponible(turnoB);
    assert.equal(disponible, 4 * precio);
    assert.throws(() => registrarMovimientoCaja(turnoB, t.B.usuarioId, 'salida', disponible + 1, 'De más'), /excede el efectivo/);
    registrarMovimientoCaja(turnoB, t.B.usuarioId, 'salida', precio, 'Hielo');
    // Reembolso en efectivo desde B de un ticket de A: el limite es el efectivo del grupo
    const ticketA = getDb().prepare("SELECT id FROM tickets WHERE serie = 'A' AND estado = 'cerrado' ORDER BY id DESC LIMIT 1").pluck().get() as number;
    const linea = getDb().prepare('SELECT id, cantidad FROM ticket_detalles WHERE ticket_id = ?').get(ticketA) as { id: number; cantidad: number };
    const ctxB = { turnoId: turnoB, usuarioId: t.B.usuarioId };
    const r = registrarDevolucion({ ticketId: ticketA, metodo: 'efectivo', motivo: 'Prueba', lineas: [{ lineaId: linea.id, cantidad: 1 }] }, ctxB);
    assert.equal(r.reembolsoCentavos, precio);
    assert.equal(efectivoDisponible(turnoB), 4 * precio - 2 * precio);
  } finally {
    await t.cerrar();
  }
});

test('fondo unico: la segunda caja que abre con fondo en el mismo periodo queda en $0 con aviso; dos fondos sin red se avisan', async () => {
  const t = await montarTres();
  try {
    await escenarioBase(t);
    // B corta; luego B abre con fondo $800 y C (que ya vio ese fondo) intenta abrir con fondo: queda en 0
    t.activar(t.B);
    const turnoB = turnoAbierto(t.B.cajaId)!.id;
    cerrarTurno(turnoB, t.B.usuarioId, resumenActual(turnoB).efectivoEsperadoCentavos);
    hora('turnos_caja', turnoB, 'cerrado_en', H(20));
    abrirEn(t.B, 80_000, H(23));
    await t.ciclo(t.B);
    await convergir(t, 2);

    t.activar(t.C);
    // C cierra su turno rotado (sin ventas) como si lo cerrara para volver a abrir con fondo
    const turnoC = turnoAbierto(t.C.cajaId)!.id;
    getDb().prepare("UPDATE turnos_caja SET estado = 'cerrado', cerrado_en = ? WHERE id = ?").run(H(24), turnoC);
    const { avisoFondo, turno } = abrirTurnoConAviso(t.C.cajaId, t.C.usuarioId, 50_000);
    assert.match(avisoFondo ?? '', /El fondo ya lo registró la caja B a las/);
    assert.equal(turno.fondoInicialCentavos, 0);
    assert.equal(resumenActual(turno.id).fondoInicialCentavos, 80_000);

    // Sin red: A vuelve a abrir con fondo sin ver el de B (se simula borrando el de B de la base de A)
    t.activar(t.A);
    const turnoA = turnoAbierto(t.A.cajaId)!.id;
    getDb().prepare("UPDATE turnos_caja SET estado = 'cerrado', cerrado_en = ? WHERE id = ?").run(H(22), turnoA);
    const idB = getDb().prepare('SELECT id FROM turnos_caja WHERE fondo_inicial_centavos = 80000').pluck().get() as number;
    getDb().prepare('UPDATE turnos_caja SET fondo_inicial_centavos = 0 WHERE id = ?').run(idB);
    const a = abrirTurnoConAviso(t.A.cajaId, t.A.usuarioId, 60_000);
    hora('turnos_caja', a.turno.id, 'abierto_en', H(25));
    assert.equal(a.avisoFondo, null);
    getDb().prepare('UPDATE turnos_caja SET fondo_inicial_centavos = 80000 WHERE id = ?').run(idB);
    const r = resumenActual(a.turno.id);
    assert.equal(r.fondoInicialCentavos, 80_000, 'cuenta el primero por hora de apertura (B 08:23)');
    assert.deepEqual(r.grupo?.fondosDuplicados.map((d) => [d.caja, d.montoCentavos]), [['A', 60_000]]);
  } finally {
    await t.cerrar();
  }
});

test('C vuelve a corte propio: lo suyo hasta ese momento sigue en el grupo, sus cortes nuevos son propios y A+B no se alteran', async () => {
  const t = await montarTres();
  try {
    const { precio } = await escenarioBase(t);
    t.activar(t.C);
    const turnoC = turnoAbierto(t.C.cajaId)!.id;
    configurarCorteGrupo(null);
    // La salida se fija a las 08:30 (configurar usa la hora real)
    const clave = 'negocio_corte_terminal_2';
    const c = JSON.parse(getDb().prepare('SELECT valor FROM ajustes WHERE clave = ?').pluck().get(clave) as string) as {
      desde: string;
      historial: { hasta: string }[];
    };
    c.desde = H(30);
    c.historial[c.historial.length - 1].hasta = H(30);
    getDb().prepare('UPDATE ajustes SET valor = ? WHERE clave = ?').run(JSON.stringify(c), clave);
    // Volver a corte propio rota el turno de C
    evaluarRotacion();
    assert.notEqual(turnoAbierto(t.C.cajaId)!.id, turnoC);
    horaRotacion(t.C, H(30));
    vender(t.C, 5, H(35));
    const propio = resumenActual(turnoAbierto(t.C.cajaId)!.id);
    assert.equal(propio.grupo ?? null, null, 'C opera como siempre (por turno)');
    assert.equal(propio.efectivoEsperadoCentavos, 5 * precio);
    await convergir(t, 3);

    // A+B: siguen siendo grupo y el periodo conserva las ventas de C anteriores a su salida, no las de despues
    t.activar(t.A);
    const r = resumenActual(turnoAbierto(t.A.cajaId)!.id);
    assert.deepEqual(r.grupo?.cajas, ['A', 'B', 'C']);
    assert.equal(r.efectivoEsperadoCentavos, 100_000 + 6 * precio - 5_000);
    const corte = cerrarTurno(turnoAbierto(t.A.cajaId)!.id, t.A.usuarioId, r.efectivoEsperadoCentavos);
    assert.equal(corte.diferenciaCentavos, 0);
    hora('turnos_caja', corte.turnoId, 'cerrado_en', H(40));
    abrirEn(t.A, 0, H(41));
    const siguiente = resumenActual(turnoAbierto(t.A.cajaId)!.id);
    assert.deepEqual(siguiente.grupo?.cajas, ['A', 'B'], 'C ya no entra en los periodos nuevos');
    assert.equal(choques(), 0);
  } finally {
    await t.cerrar();
  }
});

test('salir del grupo conserva en el historial los cortes del grupo de cuando era miembro, y nada mas', async () => {
  const t = await montarTres();
  try {
    const { precio } = await escenarioBase(t);
    const esperado = 100_000 + 6 * precio - 5_000;
    // B corta el grupo; A y C rotan
    t.activar(t.B);
    const turnoB = turnoAbierto(t.B.cajaId)!.id;
    cerrarTurno(turnoB, t.B.usuarioId, esperado);
    hora('turnos_caja', turnoB, 'cerrado_en', H(20));
    await convergir(t);
    for (const c of [t.A, t.C]) {
      t.activar(c);
      horaRotacion(c, H(21));
    }
    await convergir(t);
    // C vuelve a corte propio a las 08:30 y rota
    t.activar(t.C);
    configurarCorteGrupo(null);
    const clave = 'negocio_corte_terminal_2';
    const cfg = JSON.parse(getDb().prepare('SELECT valor FROM ajustes WHERE clave = ?').pluck().get(clave) as string) as {
      desde: string;
      historial: { hasta: string }[];
    };
    cfg.desde = H(30);
    cfg.historial[cfg.historial.length - 1].hasta = H(30);
    getDb().prepare('UPDATE ajustes SET valor = ? WHERE clave = ?').run(JSON.stringify(cfg), clave);
    evaluarRotacion();
    horaRotacion(t.C, H(30));
    await convergir(t, 3);
    // A corta el grupo A+B despues de la salida de C: ese corte ya no es de C
    t.activar(t.A);
    const turnoA = turnoAbierto(t.A.cajaId)!.id;
    cerrarTurno(turnoA, t.A.usuarioId, resumenActual(turnoA).efectivoEsperadoCentavos);
    hora('turnos_caja', turnoA, 'cerrado_en', H(40));
    await convergir(t, 3);

    t.activar(t.C);
    assert.deepEqual(
      listarCortesCerrados(t.C.cajaId, { limite: 50 }).map((l) => [l.caja, l.efectivoEsperadoCentavos, l.diferenciaCentavos]),
      [['B', esperado, 0]],
      'C ve el corte del grupo de cuando era miembro, sin sus rotaciones ni el corte posterior de A',
    );
    // Su propio corte despues de salir si aparece, con el resumen de su turno
    vender(t.C, 2, H(45));
    const propio = turnoAbierto(t.C.cajaId)!.id;
    cerrarTurno(propio, t.C.usuarioId, resumenActual(propio).efectivoEsperadoCentavos);
    hora('turnos_caja', propio, 'cerrado_en', H(50));
    assert.deepEqual(
      listarCortesCerrados(t.C.cajaId, { limite: 50 }).map((l) => [l.caja, l.efectivoEsperadoCentavos]),
      [['C', 2 * precio], ['B', esperado]],
    );
    // A y B siguen viendo los dos cortes del grupo
    t.activar(t.B);
    assert.deepEqual(
      listarCortesCerrados(t.B.cajaId, { limite: 50 }).map((l) => l.caja),
      ['A', 'B'],
    );
  } finally {
    await t.cerrar();
  }
});

// ---------------------------------------------------------------------
// 3. Rotacion aplazada y orden cierre -> apertura (una sola base)
// ---------------------------------------------------------------------
/** A (terminal 0) con B (terminal 1) siguiendolo; B ya hizo un corte despues de que A abrio su turno. */
function baseConCorteAjeno() {
  const b = baseNueva(true);
  assert.equal(cargarIdentidadTerminal(b.carpeta).error, null); // primera PC: terminal 0, caja 1
  const u = autenticar('admin', 'admin123');
  iniciarSesion(u, permisosDe(u.id));
  const db = getDb();
  const turnoA = abrirTurno(1, u.id, 10_000).id;
  hora('turnos_caja', turnoA, 'abierto_en', H(0));
  db.prepare("INSERT OR IGNORE INTO cajas (id, nombre, activo) VALUES (2, 'Caja B', 1)").run();
  db.prepare("INSERT INTO ajustes (clave, valor) VALUES ('negocio_corte_terminal_1', ?)").run(JSON.stringify({ lider: 0, desde: H(-5), ancla: null, historial: [] }));
  const idB = construirId(1, 1);
  db.prepare(
    `INSERT INTO turnos_caja (id, caja_id, usuario_apertura_id, usuario_cierre_id, fondo_inicial_centavos, efectivo_contado_centavos, abierto_en, cerrado_en, estado)
     VALUES (?, 2, ?, ?, 0, 0, ?, ?, 'cerrado')`,
  ).run(idB, u.id, u.id, H(-4), H(10));
  db.exec('DELETE FROM sync_pendiente');
  return { ...b, turnoA, usuarioId: u.id };
}

test('rotacion aplazada: con el borrador de Ventas activo o un ticket con productos espera; al soltarlo rota en una transaccion', () => {
  const b = baseConCorteAjeno();
  try {
    const ctx = { turnoId: b.turnoA, usuarioId: b.usuarioId };
    const borrador = nuevoTicket(ctx).id;
    fijarBorradorActivo(borrador);
    assert.equal(evaluarRotacion()?.estado, 'aplazada');
    assert.equal(turnoAbierto(1)?.id, b.turnoA);

    // Cobro en curso
    marcarCobro(true);
    assert.equal(liberarRotacion(borrador)?.estado, 'aplazada');
    marcarCobro(false);

    // Ticket con productos en espera: soltar el borrador no basta (y el borrador no se pierde)
    const conLineas = agregarPorCodigo(null, CODIGO_BOLILLO, 1, ctx);
    assert.equal(conLineas.tipo, 'agregado');
    assert.equal(liberarRotacion(borrador)?.estado, 'aplazada');
    assert.equal(getDb().prepare('SELECT COUNT(*) FROM tickets WHERE id = ?').pluck().get(borrador), 1, 'el borrador sigue vivo');
    if (conLineas.tipo !== 'agregado') return;
    const total = obtenerTicket(conLineas.ticket.id).totales.totalCentavos;
    cobrarTicket({ ticketId: conLineas.ticket.id, pagos: [{ metodo: 'efectivo', montoCentavos: total }], clienteId: null }, ctx);

    // Ya libre: rota; el borrador vacio se descarta y el turno nuevo abre con fondo 0
    const r = liberarRotacion(borrador);
    assert.equal(r?.estado, 'rotada');
    assert.match(r?.motivo ?? '', /Corte de la caja B/);
    const nuevo = turnoAbierto(1)!;
    assert.notEqual(nuevo.id, b.turnoA);
    assert.equal(nuevo.fondoInicialCentavos, 0);
    assert.equal(getDb().prepare('SELECT COUNT(*) FROM tickets WHERE id = ?').pluck().get(borrador), 0);
    assert.equal(evaluarRotacion(), null, 'no vuelve a rotar');

    // Cola: el cierre del viejo va antes que la apertura del nuevo, y si el cierre esta en pausa la apertura espera
    const lote = armarLote(getDb());
    const turnos = lote.items.filter((i) => i.tabla === 'turnos_caja').map((i) => i.filaId);
    assert.deepEqual(turnos, [b.turnoA, nuevo.id]);
    assert.equal(lote.eventos.find((e) => e.tabla === 'turnos_caja' && e.id === b.turnoA)?.datos?.estado, 'cerrado');
    const pausado = armarLote(getDb(), { pausadas: new Set([`turnos_caja:${b.turnoA}`]) });
    assert.deepEqual(pausado.items.filter((i) => i.tabla === 'turnos_caja').map((i) => i.filaId), []);
  } finally {
    cerrarSesion();
    reiniciarRotacion();
    cerrarYBorrar(b.carpeta);
  }
});

test('aplicarPull: la apertura del turno nuevo y el cierre del viejo de otra caja en la misma pagina nunca chocan', () => {
  const b = baseNueva(true);
  try {
    fijarIdentidad(TERMINAL_A);
    const db = getDb();
    db.prepare("INSERT OR IGNORE INTO cajas (id, nombre, activo) VALUES (2, 'Caja B', 1)").run();
    const viejo = construirId(1, 1);
    const nuevo = construirId(1, 2);
    db.prepare("INSERT INTO turnos_caja (id, caja_id, usuario_apertura_id, abierto_en) VALUES (?, 2, 1, ?)").run(viejo, H(0));
    db.exec('DELETE FROM sync_pendiente');
    const base = { modificado_servidor: false, origen_terminal: 1 };
    // Peor caso: la apertura viene ANTES que el cierre en servidor_seq (mismo segundo, misma pagina)
    const pagina: PaginaPull = {
      ultimo_seq: 2,
      hay_mas: false,
      cambios: [
        { ...base, servidor_seq: 1, tabla: 'turnos_caja', id: nuevo, fila: { id: nuevo, caja_id: 2, usuario_apertura_id: 1, fondo_inicial_centavos: 0, abierto_en: H(10), estado: 'abierto' } },
        {
          ...base,
          servidor_seq: 2,
          tabla: 'turnos_caja',
          id: viejo,
          fila: { id: viejo, caja_id: 2, usuario_apertura_id: 1, fondo_inicial_centavos: 0, abierto_en: H(0), cerrado_en: H(10), estado: 'cerrado', efectivo_contado_centavos: null },
        },
      ],
    } as unknown as PaginaPull;
    const r = aplicarPagina(db, pagina, { terminalId: 0 });
    assert.equal(r.conflictos, 0);
    assert.equal(db.prepare("SELECT COUNT(*) FROM sync_conflictos WHERE tipo = 'pull_choque_local'").pluck().get(), 0);
    assert.equal(db.prepare('SELECT estado FROM turnos_caja WHERE id = ?').pluck().get(viejo), 'cerrado');
    assert.equal(db.prepare('SELECT estado FROM turnos_caja WHERE id = ?').pluck().get(nuevo), 'abierto');
  } finally {
    cerrarYBorrar(b.carpeta);
  }
});

test('sin vinculos todo sigue igual: el resumen es el del turno y el historial el de la caja', () => {
  const b = baseNueva(true);
  try {
    assert.equal(cargarIdentidadTerminal(b.carpeta).error, null);
    const u = autenticar('admin', 'admin123');
    iniciarSesion(u, permisosDe(u.id));
    const t = abrirTurno(1, u.id, 10_000);
    const r = resumenActual(t.id);
    assert.equal(r.grupo, undefined);
    assert.equal(r.fondoInicialCentavos, 10_000);
    assert.equal(estadoCorteGrupo().sigueA, null);
    assert.deepEqual(estadoCorteGrupo().grupo, []);
  } finally {
    cerrarSesion();
    cerrarYBorrar(b.carpeta);
  }
});
