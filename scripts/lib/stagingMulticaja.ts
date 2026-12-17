// Prueba REAL de sincronizacion bidireccional entre dos cajas contra `pepos-staging` (Fase 4).
// Dos bases SQLite temporales (caja 0 = serie A, caja 1 = serie B preparada con prepararCaja), el motor de sync de
// verdad (MotorSync, fetch nativo, sesion con las cuentas T0/T1 de staging) y los repositorios reales de ventas e inventario.
// Un solo proceso alterna entre las dos bases (better-sqlite3 es un singleton). Nunca toca produccion: lee SOLO
// `.env.staging.local` y exige PEPOS_ENTORNO_PRUEBAS=staging. Uso: npm run test:staging:multicaja -- --base <copia_v5+.db>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDatabase, getDb, initDatabase } from '../../electron/db/connection';
import { identidadActual } from '../../electron/db/identidad';
import { rotarEpocaEnArchivo } from '../../electron/db/epoca';
import { abrirTurno, turnoAbierto, resumenTurno } from '../../electron/db/repositories/turnos';
import { agregarPorCodigo, cobrarTicket, obtenerTicket } from '../../electron/db/repositories/tickets';
import { autenticar, hashPassword, permisosDe } from '../../electron/db/repositories/usuarios';
import { ajustarInventario, cambiarPrecios, registrarEntradaCompra } from '../../electron/db/repositories/productos';
import { cargarIdentidadTerminal } from '../../electron/main/terminal';
import { cerrarSesion, iniciarSesion } from '../../electron/main/session';
import type { ConfigSync } from '../../electron/main/configSync';
import { SesionSync, type AlmacenSesion } from '../../electron/main/sync/authSync';
import type { TokensAuth } from '../../electron/main/sync/clienteSupabase';
import { contarPendientes } from '../../electron/main/sync/armarLote';
import { MotorSync } from '../../electron/main/sync/motor';
import { contadorLocal, folioMaximo } from '../../electron/main/sync/recuperacion';
import { prepararCaja } from './prepararCaja';

const RAIZ = process.env.PEPOS_RAIZ ?? process.cwd();

interface Caja {
  nombre: string;
  terminalId: number;
  cajaId: number;
  serie: string;
  correo: string;
  password: string;
  ruta: string;
  userData: string;
  almacen: AlmacenSesion & { contenido: TokensAuth | null };
  sesion: SesionSync;
  motor: MotorSync;
  usuarioId: number;
  usuario: string;
}

interface Resultado {
  escenario: string;
  ok: boolean;
  detalle: string[];
}

const resultados: Resultado[] = [];
let actual: Resultado | null = null;

function escenario(nombre: string): void {
  actual = { escenario: nombre, ok: true, detalle: [] };
  resultados.push(actual);
  console.log(`\n=== ${nombre}`);
}
function verificar(cond: boolean, texto: string): void {
  console.log(`  ${cond ? '✓' : '✗'} ${texto}`);
  actual?.detalle.push(`${cond ? '✓' : '✗'} ${texto}`);
  if (!cond && actual) actual.ok = false;
}
function igual<T>(a: T, b: T, texto: string): void {
  verificar(a === b, `${texto}: ${String(a)}${a === b ? '' : ` (esperado ${String(b)})`}`);
}

function entorno(): { url: string; anon: string; servicio: string; t0: [string, string]; t1: [string, string] } {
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
    url: g('SUPABASE_URL'),
    anon: g('SUPABASE_ANON_KEY'),
    servicio: g('SUPABASE_SERVICE_ROLE_KEY'),
    t0: [g('PEPOS_T0_EMAIL'), g('PEPOS_T0_PASSWORD')],
    t1: [g('PEPOS_T1_EMAIL'), g('PEPOS_T1_PASSWORD')],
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
  const args = process.argv.slice(2);
  const iBase = args.indexOf('--base');
  if (iBase < 0 || !args[iBase + 1]) throw new Error('Uso: --base <copia_v5+.db> (una COPIA; nunca la base real)');
  const base = path.resolve(args[iBase + 1]);
  const env = entorno();
  const rest = async (ruta: string): Promise<any> => {
    const r = await fetch(`${env.url}/rest/v1/${ruta}`, { headers: { apikey: env.servicio, Authorization: `Bearer ${env.servicio}` } });
    if (!r.ok) throw new Error(`GET ${ruta.split('?')[0]}: HTTP ${r.status}`);
    return r.json();
  };

  const carpeta = fs.mkdtempSync(path.join(process.env.PEPOS_PRUEBAS_TMP ?? os.tmpdir(), 'pepos-staging-mc-'));
  console.log(`Carpeta temporal: ${carpeta}`);
  const carpetaSql = path.join(RAIZ, 'electron', 'db');

  // ---- Bases: A = copia de la base sembrada; B = prepararCaja sobre esa misma copia
  const dirA = path.join(carpeta, 'A');
  fs.mkdirSync(dirA, { recursive: true });
  const rutaA = path.join(dirA, 'pos.db');
  fs.copyFileSync(base, rutaA);
  fs.writeFileSync(path.join(dirA, 'terminal.json'), JSON.stringify({ terminal_id: 0, caja_id: 1, serie: 'A', entorno: 'staging' }));
  const prep = prepararCaja({ origen: base, destinoDir: path.join(carpeta, 'B'), terminalId: 1, serie: 'B', entorno: 'staging' });
  console.log(`Caja B preparada: terminal 1, caja ${prep.cajaId}, serie B`);

  const cajas: Caja[] = [];
  let activa: Caja | null = null;
  const armar = (nombre: string, terminalId: number, cajaId: number, serie: string, cred: [string, string], ruta: string, userData: string): Caja => {
    const cfg: ConfigSync = { habilitado: true, entorno: 'staging', url: env.url, publishable_key: env.anon, correo: cred[0] };
    const almacen = almacenEnMemoria();
    const sesion = new SesionSync({ config: () => cfg, almacen, terminalLocal: () => identidadActual()?.terminalId ?? null });
    const motor = new MotorSync({ db: getDb, config: () => cfg, sesion: () => sesion, identidad: identidadActual });
    const c: Caja = { nombre, terminalId, cajaId, serie, correo: cred[0], password: cred[1], ruta, userData, almacen, sesion, motor, usuarioId: 0, usuario: '' };
    cajas.push(c);
    return c;
  };
  const A = armar('A', 0, 1, 'A', env.t0, rutaA, dirA);
  const B = armar('B', 1, prep.cajaId, 'B', env.t1, prep.rutaBd, path.dirname(prep.rutaBd));

  function activar(c: Caja): Caja {
    if (activa === c) return c;
    if (activa) {
      cerrarSesion();
      closeDatabase();
    }
    initDatabase({ rutaBd: c.ruta, carpetaSql, cargarDemo: false });
    const e = cargarIdentidadTerminal(c.userData);
    if (e.error) throw new Error(`identidad de ${c.nombre}: ${e.error}`);
    const u = autenticar(c.usuario, 'Pruebas-1234');
    iniciarSesion(u, permisosDe(u.id));
    c.usuarioId = u.id;
    activa = c;
    return c;
  }
  // Usuario de la copia con la contraseña conocida (solo en las copias temporales); la cola se vacia para no subirlo
  const preparaUsuario = (c: Caja): void => {
    initDatabase({ rutaBd: c.ruta, carpetaSql, cargarDemo: false });
    const u = getDb()
      .prepare("SELECT u.id, u.usuario FROM usuarios u JOIN roles r ON r.id = u.rol_id WHERE u.activo = 1 ORDER BY r.id, u.id LIMIT 1")
      .get() as { id: number; usuario: string } | undefined;
    if (!u) throw new Error('La copia no tiene usuarios activos');
    getDb().prepare('UPDATE usuarios SET password_hash = ? WHERE id = ?').run(hashPassword('Pruebas-1234'), u.id);
    getDb().exec('DELETE FROM sync_pendiente');
    c.usuario = u.usuario;
    closeDatabase();
  };
  preparaUsuario(A);
  preparaUsuario(B);

  const ciclo = async (c: Caja): Promise<void> => {
    activar(c);
    await c.motor.ciclo(true);
    const est = c.motor.estado();
    console.log(`    [${c.nombre}] ${est.fase}${est.mensaje ? ` · ${est.mensaje}` : ''} · ${est.resumen?.texto ?? ''}`);
  };
  const ctx = (c: Caja): { turnoId: number; usuarioId: number } => {
    activar(c);
    const t = turnoAbierto(c.cajaId) ?? abrirTurno(c.cajaId, c.usuarioId, 1_000_000);
    return { turnoId: t.id, usuarioId: c.usuarioId };
  };
  const vender = (c: Caja, codigo: string, cantidad: number): number => {
    const x = ctx(c);
    const r = agregarPorCodigo(null, codigo, cantidad, x);
    if (r.tipo !== 'agregado') throw new Error(`no se pudo agregar ${codigo}: ${r.tipo}`);
    const total = obtenerTicket(r.ticket.id).totales.totalCentavos;
    cobrarTicket({ ticketId: r.ticket.id, pagos: [{ metodo: 'efectivo', montoCentavos: total, recibidoCentavos: total }], clienteId: null }, x);
    return total;
  };
  const existencia = (c: Caja, id: number): number => {
    activar(c);
    return getDb().prepare('SELECT inventario_actual FROM productos WHERE id = ?').pluck().get(id) as number;
  };
  const nube = async (id: number): Promise<number> => Number((await rest(`existencias?producto_id=eq.${id}&select=cantidad`))[0]?.cantidad ?? Number.NaN);
  const pendientes = (c: Caja): number => {
    activar(c);
    return contarPendientes(getDb());
  };
  const conflictosNube = async (): Promise<number> => (await rest('sync_conflictos?select=id,tipo&resuelto=is.false')).length;

  // ---- Productos de prueba (de la propia copia): 3 con existencia, sin granel ni combos
  activar(A);
  const prods = getDb()
    .prepare(
      `SELECT p.id, c.codigo_barras AS codigo, p.inventario_actual AS existencia, p.precio_venta_centavos AS precio
       FROM productos p JOIN productos_familia f ON f.id = p.familia_id
       JOIN producto_codigos c ON c.producto_id = p.id AND c.eliminado = 0 AND c.es_principal = 1
       WHERE p.activo = 1 AND p.eliminado = 0 AND f.activo = 1 AND f.eliminado = 0 AND f.controla_inventario = 1 AND f.tipo_venta = 'unidad'
         AND p.inventario_actual >= 40 AND p.precio_venta_centavos > 0 AND c.codigo_barras NOT LIKE '%*%' AND length(c.codigo_barras) >= 8
       ORDER BY p.id LIMIT 3`,
    )
    .all() as { id: number; codigo: string; existencia: number; precio: number }[];
  if (prods.length < 3) throw new Error('La copia no tiene 3 productos con existencia suficiente');
  const [P1, P2, P3] = prods;
  console.log(`Productos: P1=${P1.id} (${P1.existencia}), P2=${P2.id} (${P2.existencia}), P3=${P3.id} (precio ${P3.precio})`);

  const hoy = new Date();
  const fechaHoy = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}-${String(hoy.getDate()).padStart(2, '0')}`;
  const t0 = Date.now();
  let usoAntes: unknown = null;

  try {
    // ---- Inicio de sesion real (cuentas T0/T1 de staging)
    activar(A);
    await A.sesion.iniciar(A.correo, A.password);
    activar(B);
    await B.sesion.iniciar(B.correo, B.password);

    // ======================= Escenario 1: A -> B =======================
    escenario('1. Caja A vende; caja B baja el ticket, el stock y conserva su propio turno');
    await ciclo(A); // primer ciclo: verifica estado, registra epoca, baja referencia
    await ciclo(B);
    const e1A = existencia(A, P1.id);
    const e1B = existencia(B, P1.id);
    igual(e1B, e1A, 'existencia inicial P1 igual en A y B');
    igual(await nube(P1.id), e1A, 'existencia inicial P1 en la nube');
    const ctxA = ctx(A);
    vender(A, P1.codigo, 2);
    vender(A, P2.codigo, 1);
    const folioA = folioMaximo(getDb(), 'A');
    await ciclo(A);
    igual(pendientes(A), 0, 'cola de A vacia tras subir');
    const ctxB = ctx(B);
    await ciclo(B);
    igual(existencia(B, P1.id), e1A - 2, 'B bajo la existencia de P1 (-2)');
    igual(getDb().prepare("SELECT COUNT(*) FROM tickets WHERE serie = 'A' AND folio = ? AND estado = 'cerrado'").pluck().get(folioA), 1, `el ticket A-${folioA} existe en B`);
    igual(pendientes(B), 0, 'anti-eco: lo bajado no volvio a la cola de B');
    verificar(turnoAbierto(B.cajaId)?.id === ctxB.turnoId, 'B conserva su turno abierto');
    igual(await nube(P1.id), e1A - 2, 'existencia P1 en la nube');

    // ======================= Escenario 2: B -> A =======================
    escenario('2. Turnos simultaneos; B: entrada +10, cambio de precio y venta; A los recibe sin tocar su turno');
    const antesTurnoA = resumenTurno(ctxA.turnoId);
    activar(A);
    const efectivoAntes = antesTurnoA.ventasEfectivoCentavos;
    const e2P2 = existencia(B, P2.id);
    activar(B);
    registrarEntradaCompra(P2.id, 10, null, 'compra', B.usuarioId);
    cambiarPrecios(P3.id, 100, P3.precio + 250);
    const totalVentaB = vender(B, P1.codigo, 1);
    await ciclo(B);
    igual(pendientes(B), 0, 'cola de B vacia');
    await ciclo(A);
    igual(existencia(A, P2.id), e2P2 + 10, 'la entrada de B (+10) llego exacta a A');
    igual(getDb().prepare('SELECT precio_venta_centavos FROM productos WHERE id = ?').pluck().get(P3.id), P3.precio + 250, 'el nuevo precio llego a A');
    igual(getDb().prepare("SELECT COUNT(*) FROM tickets WHERE serie = 'B' AND estado = 'cerrado'").pluck().get(), 1, 'la venta B-1 llego a A');
    igual(turnoAbierto(A.cajaId)?.id, ctxA.turnoId, 'A conserva su turno abierto');
    igual(resumenTurno(ctxA.turnoId).ventasEfectivoCentavos, efectivoAntes, `el corte de A no incluye la venta de B ($${(totalVentaB / 100).toFixed(2)})`);
    igual(pendientes(A), 0, 'cola de A vacia');
    igual(await nube(P2.id), e2P2 + 10, 'existencia P2 en la nube');

    // ======================= Escenario 3: offline concurrente =======================
    escenario('3. Mismo producto vendido sin conexion en A (2) y en B (3): todas convergen en -5 desde 0');
    activar(A);
    ajustarInventario(P1.id, 0, 'conteo de prueba', A.usuarioId);
    await ciclo(A);
    await ciclo(B);
    igual(existencia(B, P1.id), 0, 'B ve el conteo en 0');
    vender(A, P1.codigo, 2); // sin sincronizar
    vender(B, P1.codigo, 3); // sin sincronizar
    igual(existencia(A, P1.id), -2, 'A offline: -2');
    igual(existencia(B, P1.id), -3, 'B offline: -3');
    for (let i = 0; i < 2; i++) {
      await ciclo(A);
      await ciclo(B);
    }
    igual(existencia(A, P1.id), -5, 'A converge en -5');
    igual(existencia(B, P1.id), -5, 'B converge en -5');
    igual(await nube(P1.id), -5, 'la nube converge en -5');
    igual(pendientes(A) + pendientes(B), 0, 'colas vacias');
    const ticketsB_enA = (activar(A), getDb().prepare("SELECT COUNT(*) FROM tickets WHERE serie = 'B' AND estado = 'cerrado'").pluck().get() as number);
    const ticketsB_enB = (activar(B), getDb().prepare("SELECT COUNT(*) FROM tickets WHERE serie = 'B' AND estado = 'cerrado'").pluck().get() as number);
    igual(ticketsB_enA, ticketsB_enB, 'A y B tienen los mismos tickets de la serie B');

    // ======================= Escenario 4: respaldo viejo =======================
    escenario('4. Respaldo viejo restaurado en A: adelanta contadores, recupera lo propio, folio siguiente sin repetir');
    activar(A);
    const respaldo = path.join(carpeta, 'respaldo_viejo.db');
    getDb().prepare('VACUUM INTO ?').run(respaldo);
    const folioRespaldo = folioMaximo(getDb(), 'A');
    for (let i = 0; i < 3; i++) vender(A, P2.codigo, 1);
    await ciclo(A);
    vender(B, P2.codigo, 2);
    await ciclo(B);
    await ciclo(A);
    const folioNube = folioMaximo(getDb(), 'A');
    const contadorNube = contadorLocal(getDb(), 'tickets', 0);
    igual(folioNube, folioRespaldo + 3, 'A habia llegado a 3 folios mas que el respaldo');
    const existenciaP2 = existencia(A, P2.id);
    // Restaurar (misma mecanica que la app: archivo nuevo + epoca rotada + reinicio)
    cerrarSesion();
    closeDatabase();
    activa = null;
    fs.copyFileSync(respaldo, A.ruta);
    for (const s of ['-wal', '-shm']) fs.rmSync(A.ruta + s, { force: true });
    rotarEpocaEnArchivo(A.ruta);
    activar(A);
    igual(folioMaximo(getDb(), 'A'), folioRespaldo, 'tras restaurar, A solo conoce hasta el folio del respaldo');
    verificar(contadorLocal(getDb(), 'tickets', 0) < contadorNube, 'el contador local de ids quedo atras de la nube');
    A.motor.reiniciarSesion();
    await ciclo(A);
    igual(folioMaximo(getDb(), 'A'), folioNube, 'los tickets propios se recuperaron de la nube');
    verificar(contadorLocal(getDb(), 'tickets', 0) >= contadorNube, 'contador de ids adelantado al de la nube');
    igual(existencia(A, P2.id), existenciaP2, 'la existencia de P2 coincide con la de antes de restaurar');
    const aviso = A.motor.estado().aviso ?? '';
    verificar(new RegExp(`A-${folioNube + 1}\\b`).test(aviso), `aviso visible con el siguiente folio (A-${folioNube + 1})`);
    vender(A, P2.codigo, 1);
    igual(folioMaximo(getDb(), 'A'), folioNube + 1, 'la siguiente venta usa el folio siguiente, sin repetir');
    await ciclo(A);
    igual(pendientes(A), 0, 'la nueva venta subio sin choques');
    const dup = (await rest('sync_conflictos?select=tipo&tipo=like.id_duplicado*')).length;
    igual(dup, 0, 'cero conflictos id_duplicado en la nube');
    igual(A.motor.estado().recuperando, false, 'el motor ya no esta en recuperacion');
    await ciclo(B);

    // ======================= Escenario 5: reconciliacion final =======================
    escenario('5. Reconciliacion final: resumen_ventas_dia y existencias de la nube = las dos cajas, al centavo y a la pieza');
    await ciclo(A);
    await ciclo(B);
    await ciclo(A);
    for (const serie of ['A', 'B']) {
      const filas = (await rest(`resumen_ventas_dia?fecha=eq.${fechaHoy}&serie=eq.${serie}&select=num_tickets,total_centavos`)) as { num_tickets: number; total_centavos: number }[];
      const nubeTk = filas.reduce((s, f) => s + Number(f.num_tickets), 0);
      const nubeTot = filas.reduce((s, f) => s + Number(f.total_centavos), 0);
      for (const c of [A, B]) {
        activar(c);
        const l = getDb()
          .prepare(
            `SELECT COUNT(*) AS n, COALESCE(SUM(vt.total_centavos),0) AS total FROM tickets t JOIN v_tickets_totales vt ON vt.ticket_id = t.id
             WHERE t.serie = ? AND t.estado = 'cerrado' AND date(t.cerrado_en) = ?`,
          )
          .get(serie, fechaHoy) as { n: number; total: number };
        igual(l.n, nubeTk, `serie ${serie}: tickets del dia en ${c.nombre} = nube`);
        igual(l.total, nubeTot, `serie ${serie}: importe del dia en ${c.nombre} = nube ($${(nubeTot / 100).toFixed(2)})`);
      }
    }
    for (const [etq, p] of [['P1', P1], ['P2', P2], ['P3', P3]] as const) {
      const n = await nube(p.id);
      igual(existencia(A, p.id), n, `${etq} (${p.id}): existencia en A = nube`);
      igual(existencia(B, p.id), n, `${etq} (${p.id}): existencia en B = nube`);
    }
    // Todas las existencias de la copia (4022 productos) coinciden entre A, B y la nube
    const filasNube = (await rest('existencias?select=producto_id,cantidad&limit=10000')) as { producto_id: number; cantidad: number }[];
    const mapaNube = new Map(filasNube.map((f) => [Number(f.producto_id), Number(f.cantidad)]));
    for (const c of [A, B]) {
      activar(c);
      const locales = getDb().prepare('SELECT id, inventario_actual AS q FROM productos WHERE id > 0').all() as { id: number; q: number }[];
      let dif = 0;
      for (const l of locales) if (mapaNube.has(l.id) && Math.abs((mapaNube.get(l.id) ?? 0) - l.q) > 1e-9) dif++;
      igual(dif, 0, `${c.nombre}: productos con existencia distinta a la nube (de ${locales.length})`);
    }
    const abiertos = await conflictosNube();
    console.log(`  (conflictos abiertos en la nube: ${abiertos})`);
    activar(A);
    igual(getDb().prepare('SELECT COUNT(*) FROM sync_conflictos WHERE resuelto = 0 AND tipo NOT LIKE ?').pluck().get('epoca%'), 0, 'A: sin conflictos locales sin revisar');
    activar(B);
    igual(getDb().prepare('SELECT COUNT(*) FROM sync_conflictos WHERE resuelto = 0').pluck().get(), 0, 'B: sin conflictos locales sin revisar');
    // Tamaño real
    const login = await fetch(`${env.url}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { apikey: env.anon, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: env.t0[0], password: env.t0[1] }),
    });
    const tok = (await login.json()) as { access_token?: string };
    if (tok.access_token) {
      const r = await fetch(`${env.url}/rest/v1/rpc/sync_uso_espacio`, { method: 'POST', headers: { apikey: env.anon, Authorization: `Bearer ${tok.access_token}`, 'Content-Type': 'application/json' }, body: '{}' });
      usoAntes = await r.json();
      const u = usoAntes as { db_bytes: number; limite_bytes: number; porcentaje_usado: number };
      console.log(`  sync_uso_espacio: ${(u.db_bytes / 1048576).toFixed(1)} MB de ${(u.limite_bytes / 1048576).toFixed(0)} MB (${u.porcentaje_usado}%)`);
    }
  } finally {
    for (const c of cajas) c.motor.detener();
    cerrarSesion();
    try {
      closeDatabase();
    } catch {
      // ya cerrada
    }
    fs.rmSync(carpeta, { recursive: true, force: true });
  }
  console.log(`\nDuracion: ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  console.log('\n===== RESUMEN =====');
  for (const r of resultados) console.log(`${r.ok ? 'OK ' : 'FALLA'}  ${r.escenario}`);
  if (usoAntes) console.log(`uso: ${JSON.stringify(usoAntes)}`);
  process.exit(resultados.every((r) => r.ok) ? 0 : 1);
}

main().catch((e) => {
  console.error('ERROR:', e instanceof Error ? e.stack : e);
  process.exit(2);
});
