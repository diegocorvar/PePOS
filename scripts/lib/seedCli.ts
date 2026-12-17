// =====================================================================
// CLI de la carga inicial (lo lanza scripts/seed-supabase.mjs dentro del Node de Electron, que es contra el que
// esta compilado better-sqlite3).
//
//   npm run sync:seed -- --entorno staging|prod --db <ruta> [--meses 12] [--dry-run] [--confirmar-prod] [--forzar]
//                        [--manifiesto <ruta.json>]
//   npm run sync:seed -- --marcar-baseline <manifiesto.json> --db <pos.db> --confirmar   (PePOS CERRADO)
//   npm run sync:seed -- --limpiar-staging --entorno staging                              (vacia la nube de pruebas)
//   npm run sync:preparar-copia -- --origen <pos.db> --destino <copia.db>                 (copia v5 de una base vieja)
//
// La base indicada se abre SOLO LECTURA (la unica excepcion es --marcar-baseline, que actua sobre la base real
// a proposito y hace antes un respaldo VACUUM INTO). Las llaves salen de .env.staging.local / .env.prod.local
// (ignorados por git); la service_role no sale de esta PC.
// =====================================================================
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import Database from 'better-sqlite3';
import { closeDatabase, initDatabase } from '../../electron/db/connection';
import { formatoCantidad, formatoMoneda, formatoPorcentaje, formatoTamano } from '../../src/utils/format';
import { marcarBaseline, validarManifiesto } from './baseline';
import { DestinoHttp } from './destinoHttp';
import { abrirSoloLectura, armarManifiesto, calcularPlan, fechaCorte, sembrar, verificar, type Plan } from './seedSupabase';

// El lanzador (scripts/seed-supabase.mjs) corre desde la raiz del repositorio
const RAIZ = process.env.PEPOS_RAIZ ?? process.cwd();

interface Args {
  [clave: string]: string | boolean;
}

function leerArgs(argv: string[]): Args {
  const a: Args = {};
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith('--')) throw new Error(`Argumento inesperado: ${t}`);
    const clave = t.slice(2);
    const sig = argv[i + 1];
    if (sig !== undefined && !sig.startsWith('--')) {
      a[clave] = sig;
      i++;
    } else a[clave] = true;
  }
  return a;
}

const texto = (a: Args, k: string): string | undefined => (typeof a[k] === 'string' ? (a[k] as string) : undefined);

function imprimirPlan(plan: Plan): void {
  console.log(`\nBase en esquema v${plan.version}. Ventana de detalle: desde ${plan.corte.slice(0, 10)} (${plan.meses} meses).`);
  console.log(`Historial: ${formatoCantidad(plan.historico.ticketsCerrados)} tickets cobrados y ${formatoCantidad(plan.historico.ticketsCancelados)} cancelados`);
  console.log(`           del ${plan.historico.desde ?? '-'} al ${plan.historico.hasta ?? '-'}`);
  console.log(`           ventas históricas ${formatoMoneda(plan.historico.ventasCentavos)} · devoluciones ${formatoMoneda(plan.historico.devolucionesCentavos)}`);
  console.log(`Ventana:   ${formatoCantidad(plan.ventana.tickets)} tickets, ${formatoCantidad(plan.ventana.lineas)} líneas, ${formatoCantidad(plan.ventana.devoluciones)} devoluciones, ${formatoCantidad(plan.ventana.kardex)} movimientos de kardex`);
  console.log(`Resúmenes: ${formatoCantidad(plan.resumenes.ventasDia)} filas de ventas por día y ${formatoCantidad(plan.resumenes.productoDia)} de producto por día (todo el historial)`);
  console.log(`Cola local (sync_pendiente): ${formatoCantidad(plan.pendientesEnCola)} entradas`);
  console.log(`\n  ${'Tabla'.padEnd(32)}${'Filas'.padStart(12)}${'JSON'.padStart(12)}`);
  for (const t of plan.tablas) if (t.filas > 0) console.log(`  ${t.tabla.padEnd(32)}${formatoCantidad(t.filas).padStart(12)}${formatoTamano(t.bytesJson).padStart(12)}`);
  console.log(`\nPeso estimado en la nube: ${formatoTamano(plan.bytesEstimados)} (límite del plan: 500 MB)`);
  if (plan.colisiones.length > 0) {
    console.log(`\n⚠ ${plan.colisiones.length} colisión(es) que Postgres rechazaría (unicidad normalizada):`);
    for (const c of plan.colisiones) console.log(`  - ${c.tabla}: ${c.detalle}`);
  }
}

function cargarEntorno(entorno: string): { archivo: string; existe: boolean } {
  const archivo = path.join(RAIZ, entorno === 'prod' ? '.env.prod.local' : '.env.staging.local');
  const existe = fs.existsSync(archivo);
  if (existe) process.loadEnvFile(archivo);
  return { archivo, existe };
}

function destinoDe(entorno: string): DestinoHttp {
  const url = process.env.SUPABASE_URL ?? '';
  const llave = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
  if (!url || !llave) throw new Error('Faltan SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY en el archivo de entorno');
  if (!/^https:\/\//.test(url)) throw new Error('SUPABASE_URL debe empezar con https://');
  if (entorno === 'prod' && process.env.PEPOS_ENTORNO_PRUEBAS === 'staging') {
    throw new Error('El archivo de produccion declara PEPOS_ENTORNO_PRUEBAS=staging: revisa que no sea el de staging');
  }
  return new DestinoHttp({
    url,
    serviceRoleKey: llave,
    anonKey: process.env.SUPABASE_ANON_KEY,
    terminalCorreo: process.env.PEPOS_T0_EMAIL,
    terminalPassword: process.env.PEPOS_T0_PASSWORD,
  });
}

async function confirmarProd(destino: DestinoHttp, a: Args): Promise<void> {
  if (a['confirmar-prod'] === true) return;
  if (!process.stdin.isTTY) throw new Error('Para produccion sin terminal interactiva agrega --confirmar-prod');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const r = await rl.question(`\nVas a escribir en PRODUCCIÓN (${destino.etiqueta}). Escribe ese host para confirmar: `);
  rl.close();
  if (r.trim() !== destino.etiqueta) throw new Error('Confirmación incorrecta: no se escribió nada');
}

async function modoSeed(a: Args): Promise<void> {
  const entorno = texto(a, 'entorno');
  if (entorno !== 'staging' && entorno !== 'prod') throw new Error('Indica --entorno staging o --entorno prod');
  const ruta = texto(a, 'db');
  if (!ruta) throw new Error('Indica la base con --db <ruta> (una copia v5; se abre solo lectura)');
  const meses = texto(a, 'meses') ? Number(texto(a, 'meses')) : 12;
  if (!Number.isInteger(meses) || meses < 1 || meses > 60) throw new Error('--meses debe ser un entero de 1 a 60');
  const dry = a['dry-run'] === true;

  const db = abrirSoloLectura(path.resolve(ruta));
  try {
    const env = cargarEntorno(entorno);
    console.log(`PePOS · carga inicial B-${meses}m → ${entorno}${dry ? ' (DRY-RUN: no se escribe nada en la red)' : ''}`);
    console.log(`Base (solo lectura): ${path.resolve(ruta)}`);
    const plan = calcularPlan(db, meses);
    imprimirPlan(plan);
    if (dry) {
      console.log(`\nDry-run terminado. Entorno: ${env.existe ? env.archivo : `${env.archivo} (no existe todavía)`}`);
      return;
    }
    if (!env.existe) throw new Error(`No existe ${env.archivo}. Copia supabase/env.${entorno === 'prod' ? 'prod' : 'staging'}.ejemplo y llena los valores.`);
    if (plan.colisiones.length > 0 && a['ignorar-colisiones'] !== true) {
      throw new Error('Hay colisiones de unicidad (arriba): Postgres rechazaría los lotes. Corrígelas en la copia o usa --ignorar-colisiones bajo tu responsabilidad.');
    }
    const destino = destinoDe(entorno);
    if (entorno === 'prod') await confirmarProd(destino, a);
    if ((await destino.hayActividad()) && a.forzar !== true) {
      throw new Error('La nube ya tiene actividad de sincronización (sync_log): resembrar pisaría los resúmenes de otras cajas. Usa --forzar solo si sabes lo que haces.');
    }

    console.log(`\nSembrando en ${destino.etiqueta}…`);
    const r = await sembrar(db, destino, meses, (m) => console.log(m));
    const manifiesto = path.resolve(texto(a, 'manifiesto') ?? `${path.resolve(ruta)}.seed-baseline.json`);
    fs.writeFileSync(manifiesto, JSON.stringify(r.manifiesto, null, 2), 'utf8');
    console.log(`\nSiembra terminada en ${r.segundos} s. Manifiesto de la cola: ${manifiesto} (${r.manifiesto.items.length} entradas)`);

    console.log('\nVerificación contra SQLite:');
    const v = await verificar(destino, plan);
    for (const c of v.comprobaciones) {
      const fmt = (n: number) => (c.concepto.includes('centavos') ? formatoMoneda(n) : formatoCantidad(n));
      console.log(`  ${c.ok ? '✓' : '✗'} ${c.concepto}: esperado ${fmt(c.esperado)} · nube ${fmt(c.obtenido)}`);
    }
    if (v.uso) {
      console.log(`\nTamaño real en la nube: ${formatoTamano(v.uso.dbBytes)} de ${formatoTamano(v.uso.limiteBytes)} (${formatoPorcentaje(v.uso.porcentaje)}) · estimado antes: ${formatoTamano(plan.bytesEstimados)}`);
    } else {
      console.log('\nTamaño real: sin medir (faltan SUPABASE_ANON_KEY y PEPOS_T0_EMAIL/PEPOS_T0_PASSWORD en el archivo de entorno).');
    }
    if (!v.ok) {
      process.exitCode = 1;
      console.log('\n✗ La verificación NO cuadra: revisa antes de usar esta nube.');
    } else {
      console.log('\n✓ Todo cuadra.');
    }
    console.log('Siguiente paso: cierra PePOS y alinea la cola con  npm run sync:seed -- --marcar-baseline <manifiesto> --db <pos.db> --confirmar');
  } finally {
    db.close();
  }
}

async function modoBaseline(a: Args): Promise<void> {
  const manifiesto = validarManifiesto(JSON.parse(fs.readFileSync(path.resolve(texto(a, 'marcar-baseline') as string), 'utf8')));
  const ruta = texto(a, 'db');
  if (!ruta) throw new Error('Indica la base a alinear con --db <pos.db>');
  if (a.confirmar !== true) {
    throw new Error('Esto MODIFICA la cola de la base indicada. Cierra PePOS y agrega --confirmar (se hace antes un respaldo VACUUM INTO).');
  }
  const absoluta = path.resolve(ruta);
  const db = new Database(absoluta, { fileMustExist: true });
  try {
    if ((db.pragma('user_version', { simple: true }) as number) < 5) throw new Error('La base debe ser v5 o posterior');
    const respaldo = `${absoluta}.antes-baseline-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}.bak`;
    db.prepare('VACUUM INTO ?').run(respaldo);
    console.log(`Respaldo previo: ${respaldo}`);
    const r = marcarBaseline(db, manifiesto);
    console.log(`Cola alineada: ${r.quitadas} entradas ya sembradas quitadas · ${r.cambiadas} cambiaron después de la copia (se conservan) · ${r.ausentes} ya no estaban.`);
    console.log(`Quedan ${r.restantes} en la cola (solo lo posterior a la copia).`);
  } finally {
    db.close();
  }
}

async function modoLimpiar(a: Args): Promise<void> {
  if (texto(a, 'entorno') !== 'staging') throw new Error('--limpiar-staging solo existe para --entorno staging');
  const env = cargarEntorno('staging');
  if (!env.existe) throw new Error(`No existe ${env.archivo}`);
  if (process.env.PEPOS_ENTORNO_PRUEBAS !== 'staging') throw new Error('Falta PEPOS_ENTORNO_PRUEBAS=staging en .env.staging.local');
  const destino = destinoDe('staging');
  console.log(`Vaciando ${destino.etiqueta} (staging)…`);
  await destino.limpiarTodo((m) => console.log(m));
  console.log('Listo: pepos-staging quedó vacío (el contador servidor_seq no retrocede; no importa).');
}

function modoPrepararCopia(a: Args): void {
  const origen = texto(a, 'origen');
  const destino = texto(a, 'destino');
  if (!origen || !destino) throw new Error('Indica --origen <pos.db> y --destino <copia.db>');
  const o = path.resolve(origen);
  const d = path.resolve(destino);
  if (o === d) throw new Error('El destino no puede ser el origen');
  if (fs.existsSync(d)) throw new Error(`Ya existe ${d}: no se sobrescribe`);
  const src = new Database(o, { readonly: true, fileMustExist: true });
  try {
    src.prepare('VACUUM INTO ?').run(d); // copia consistente; el origen no se modifica
  } finally {
    src.close();
  }
  const carpetaSql = path.join(RAIZ, 'electron', 'db');
  initDatabase({ rutaBd: d, carpetaSql, cargarDemo: false });
  closeDatabase();
  const listo = abrirSoloLectura(d);
  const v = listo.pragma('user_version', { simple: true });
  const corte = fechaCorte(12);
  const cola = armarManifiesto(listo, corte).items.length;
  listo.close();
  console.log(`Copia v${v} lista en ${d} (cola local: ${cola} entradas). La base original no se tocó.`);
}

export async function main(argv: string[]): Promise<void> {
  const a = leerArgs(argv);
  if (a['limpiar-staging'] === true) return modoLimpiar(a);
  if (a['marcar-baseline']) return modoBaseline(a);
  if (a['preparar-copia'] === true) return modoPrepararCopia(a);
  return modoSeed(a);
}

main(process.argv.slice(2)).catch((e) => {
  console.error(`\nError: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
