// =====================================================================
// Respaldos de la base de datos: un archivo por dia (respaldo_DDMMAA.db, con
// la fecha LOCAL), retencion de los 7 mas recientes y restauracion de un
// respaldo (de la carpeta o de un archivo externo). El del cierre lo lanza cierre.ts.
// =====================================================================
import { app, BrowserWindow, dialog, shell } from 'electron';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { closeDatabase, getDb, rutaBaseDatos, VERSION_ESQUEMA } from '../db/connection';
import { rotarEpocaEnArchivo } from '../db/epoca';
import { CODIGO_ARTICULO_COMUN, ErrorNegocio } from '../db/repositories/comun';
import { ventanaPrincipal } from './ventanaPrincipal';
import type { ListadoRespaldos, Respaldo, RespaldoCreado, ResumenRespaldo } from '../../src/types/pos';

const PATRON = /^respaldo_(\d{2})(\d{2})(\d{2})\.db$/;
const CONSERVAR = 7;
const TABLAS_ESENCIALES = ['usuarios', 'productos', 'productos_familia', 'tickets', 'turnos_caja'];
/** Codigo de salida con el que scripts/dev.mjs vuelve a abrir Electron (en desarrollo app.relaunch pierde Vite). */
const CODIGO_REINICIO = 75;
const PAGINAS_POR_PASO = 100;
/** Una copia que no avanza en este tiempo (base bloqueada por otro programa) se da por fallida */
const SIN_AVANCE_MS = 30_000;

function asegurarCarpeta(): string {
  const carpeta = path.join(app.getPath('userData'), 'respaldos');
  fs.mkdirSync(carpeta, { recursive: true });
  return carpeta;
}

/** Fecha local del equipo (no UTC: en Mexico despues de las 18:00 ya seria "manana"). */
function nombreRespaldo(fecha: Date): string {
  const dos = (n: number) => String(n).padStart(2, '0');
  return `respaldo_${dos(fecha.getDate())}${dos(fecha.getMonth() + 1)}${dos(fecha.getFullYear() % 100)}.db`;
}

/** 'respaldo_161226.db' -> '2026-12-16'. null si no es un respaldo nuestro. */
function fechaDeNombre(nombre: string): string | null {
  const m = PATRON.exec(nombre);
  if (!m) return null;
  const [, dia, mes, anio] = m;
  const fecha = new Date(2000 + Number(anio), Number(mes) - 1, Number(dia));
  if (fecha.getMonth() !== Number(mes) - 1 || fecha.getDate() !== Number(dia)) return null;
  return `20${anio}-${mes}-${dia}`;
}

/** Respaldos de la carpeta, del mas reciente al mas antiguo por fecha real (no por nombre). */
function leerRespaldos(carpeta: string): Respaldo[] {
  return fs
    .readdirSync(carpeta, { withFileTypes: true })
    .flatMap((e) => {
      const fecha = e.isFile() ? fechaDeNombre(e.name) : null;
      if (!fecha) return [];
      return [{ nombre: e.name, fecha, tamanoBytes: fs.statSync(path.join(carpeta, e.name)).size }];
    })
    .sort((a, b) => (a.fecha < b.fecha ? 1 : -1));
}

function borrar(ruta: string): void {
  for (const sufijo of ['', '-wal', '-shm', '-journal']) fs.rmSync(ruta + sufijo, { force: true });
}

/**
 * Deja los CONSERVAR mas recientes. El recien creado nunca se borra: con el reloj
 * del equipo atrasado (pila CMOS agotada) pareceria el mas antiguo.
 */
function depurar(carpeta: string, recienCreado: string): void {
  const otros = leerRespaldos(carpeta).filter((r) => r.nombre !== recienCreado);
  for (const viejo of otros.slice(CONSERVAR - 1)) {
    try {
      borrar(path.join(carpeta, viejo.nombre));
    } catch (error) {
      registrarError(`No se pudo borrar ${viejo.nombre}`, error);
    }
  }
}

/** En el programa instalado no hay consola: los fallos tambien quedan en respaldos/errores.log. */
export function registrarError(contexto: string, error: unknown): void {
  const mensaje = error instanceof Error ? error.message : String(error);
  console.error(`[respaldo] ${contexto}: ${mensaje}`);
  try {
    fs.appendFileSync(path.join(asegurarCarpeta(), 'errores.log'), `${new Date().toISOString()} ${contexto}: ${mensaje}\n`);
  } catch {
    // sin disco o sin permisos: no hay donde anotarlo
  }
}

export function nombreRespaldoDeHoy(): string {
  return nombreRespaldo(new Date());
}

/** Porcentaje de paginas copiadas; nunca 100: eso solo lo confirma la copia terminada. */
type AlAvanzar = (porcentaje: number) => void;

function seguirCopia(alAvanzar?: AlAvanzar): Database.BackupOptions {
  let pendientes = -1;
  let ultimoAvance = Date.now();
  return {
    progress: ({ totalPages, remainingPages }) => {
      if (remainingPages !== pendientes) {
        pendientes = remainingPages;
        ultimoAvance = Date.now();
      } else if (Date.now() - ultimoAvance > SIN_AVANCE_MS) {
        throw new Error('la copia dejó de avanzar (¿otro programa tiene abierta la base?)');
      }
      if (totalPages > 0) alAvanzar?.(Math.min(99, Math.floor(((totalPages - remainingPages) * 100) / totalPages)));
      return PAGINAS_POR_PASO;
    },
  };
}

/** Copia en caliente a un .tmp y, solo si quedo completa, la renombra sobre el respaldo del dia. */
async function respaldar(alAvanzar?: AlAvanzar): Promise<RespaldoCreado> {
  let temporal = '';
  try {
    const carpeta = asegurarCarpeta();
    const nombre = nombreRespaldo(new Date());
    const ruta = path.join(carpeta, nombre);
    temporal = path.join(carpeta, `.${nombre}.tmp`);
    borrar(temporal);
    await getDb().backup(temporal, seguirCopia(alAvanzar));
    const tamanoBytes = fs.statSync(temporal).size;
    if (tamanoBytes <= 0) throw new Error('el archivo quedó vacío');
    fs.renameSync(temporal, ruta);
    depurar(carpeta, nombre);
    return { nombre, ruta, fecha: fechaDeNombre(nombre) as string, tamanoBytes };
  } catch (error) {
    if (temporal) {
      try {
        borrar(temporal);
      } catch {
        // se sobrescribe en el siguiente intento
      }
    }
    registrarError('No se pudo crear el respaldo', error);
    throw new ErrorNegocio(`No se pudo crear el respaldo: ${error instanceof Error ? error.message : String(error)}`);
  }
}

// Uno a la vez: el manual y el de salida comparten el archivo temporal
let cola: Promise<unknown> = Promise.resolve();

export function crearRespaldo(alAvanzar?: AlAvanzar): Promise<RespaldoCreado> {
  const siguiente = cola.then(() => respaldar(alAvanzar));
  cola = siguiente.catch(() => undefined);
  return siguiente;
}

export function listarRespaldos(): ListadoRespaldos {
  const carpeta = asegurarCarpeta();
  return { carpeta, archivos: leerRespaldos(carpeta) };
}

export async function abrirCarpetaRespaldos(): Promise<void> {
  const error = await shell.openPath(asegurarCarpeta());
  if (error) throw new ErrorNegocio(`No se pudo abrir la carpeta: ${error}`);
}

// ---------------------------------------------------------------------
// Restauracion
// ---------------------------------------------------------------------

// Solo se abren rutas externas que el usuario eligio en el dialogo nativo: el renderer no manda rutas arbitrarias
const elegidos = new Set<string>();
/** La restauracion reinicia el programa: el respaldo de salida no debe pisar el del dia con la base recien restaurada */
let omitirRespaldoSalida = false;
let restaurando = false;

export function omiteRespaldoDeSalida(): boolean {
  return omitirRespaldoSalida;
}

export function restauracionEnCurso(): boolean {
  return restaurando;
}

export async function elegirArchivoRespaldo(): Promise<string | null> {
  const opciones: Electron.OpenDialogOptions = {
    title: 'Elegir respaldo de PePOS',
    properties: ['openFile'],
    filters: [{ name: 'Base de datos de PePOS', extensions: ['db'] }],
  };
  const ventana = BrowserWindow.getFocusedWindow() ?? ventanaPrincipal();
  const r = ventana ? await dialog.showOpenDialog(ventana, opciones) : await dialog.showOpenDialog(opciones);
  const ruta = r.canceled ? undefined : r.filePaths[0];
  if (!ruta) return null;
  elegidos.add(ruta);
  return ruta;
}

/** Nombre de la lista (sin separadores ni '..') o ruta devuelta por elegirArchivoRespaldo. */
function resolverOrigen(origen: string): string {
  const esDeLaLista = path.basename(origen) === origen && fechaDeNombre(origen) !== null;
  if (!esDeLaLista && !elegidos.has(origen)) throw new ErrorNegocio('Archivo de respaldo no válido');
  const ruta = esDeLaLista ? path.join(asegurarCarpeta(), origen) : origen;
  if (!fs.existsSync(ruta)) throw new ErrorNegocio('El archivo de respaldo ya no existe');
  if (path.resolve(ruta).toLowerCase() === path.resolve(rutaBaseDatos()).toLowerCase()) {
    throw new ErrorNegocio('Ese archivo es la base de datos en uso, no un respaldo');
  }
  return ruta;
}

/**
 * Copia el candidato a `temporal` (el original, quiza en una USB, no se toca), comprueba que sea una base de
 * PePOS integra y la deja en un solo archivo (sin -wal): lo validado es exactamente lo que se instala.
 */
function prepararCandidato(origen: string, temporal: string): ResumenRespaldo {
  const ruta = resolverOrigen(origen);
  borrar(temporal);
  try {
    fs.copyFileSync(ruta, temporal);
    // Una base copiada "en caliente" puede traer ventas todavia en su -wal
    if (fs.existsSync(`${ruta}-wal`)) fs.copyFileSync(`${ruta}-wal`, `${temporal}-wal`);
  } catch (error) {
    borrar(temporal); // p. ej. USB retirada a media copia
    throw new ErrorNegocio(`No se pudo leer el archivo: ${error instanceof Error ? error.message : String(error)}`);
  }

  let db: Database.Database | null = null;
  try {
    db = new Database(temporal, { fileMustExist: true });
    if (db.pragma('integrity_check', { simple: true }) !== 'ok') {
      throw new ErrorNegocio('El archivo está dañado: no pasó la revisión de integridad');
    }
    const tablas = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all() as string[]);
    const faltan = TABLAS_ESENCIALES.filter((t) => !tablas.has(t));
    if (faltan.length > 0) throw new ErrorNegocio(`No es un respaldo de PePOS: faltan las tablas ${faltan.join(', ')}`);
    const version = db.pragma('user_version', { simple: true }) as number;
    if (version > VERSION_ESQUEMA) {
      throw new ErrorNegocio('El respaldo es de una versión más nueva de PePOS. Actualiza el programa antes de restaurarlo.');
    }
    const contar = (consulta: string, ...args: unknown[]) => (db as Database.Database).prepare(consulta).pluck().get(...args) as number;
    const resumen: ResumenRespaldo = {
      nombre: path.basename(ruta),
      tamanoBytes: fs.statSync(ruta).size,
      productos: contar(
        'SELECT COUNT(*) FROM productos WHERE id NOT IN (SELECT producto_id FROM producto_codigos WHERE codigo_barras = ?)',
        CODIGO_ARTICULO_COMUN,
      ),
      familias: contar(
        `SELECT COUNT(*) FROM productos_familia WHERE id NOT IN (
           SELECT p.familia_id FROM productos p JOIN producto_codigos c ON c.producto_id = p.id WHERE c.codigo_barras = ?)`,
        CODIGO_ARTICULO_COMUN,
      ),
      tickets: contar("SELECT COUNT(*) FROM tickets WHERE estado = 'cerrado'"),
      ultimoTicketFecha: db.prepare("SELECT MAX(cerrado_en) FROM tickets WHERE estado = 'cerrado'").pluck().get() as string | null,
    };
    db.pragma('journal_mode = DELETE'); // vuelca el -wal; al arrancar la app vuelve a WAL
    db.close();
    return resumen;
  } catch (error) {
    db?.close();
    borrar(temporal);
    if (error instanceof ErrorNegocio) throw error;
    throw new ErrorNegocio('El archivo no es una base de datos válida de PePOS');
  }
}

export function inspeccionarRespaldo(origen: string): ResumenRespaldo {
  const temporal = `${rutaBaseDatos()}.inspeccion.tmp`;
  const resumen = prepararCandidato(origen, temporal);
  borrar(temporal);
  return resumen;
}

/** Copia del estado actual antes de reemplazarlo. Fuera del patron diario: la rotacion de 7 dias no la toca. */
async function respaldoDeEmergencia(): Promise<void> {
  const carpeta = asegurarCarpeta();
  const ahora = new Date();
  const dos = (n: number) => String(n).padStart(2, '0');
  const sello = `${dos(ahora.getDate())}${dos(ahora.getMonth() + 1)}${dos(ahora.getFullYear() % 100)}_${dos(ahora.getHours())}${dos(ahora.getMinutes())}`;
  let nombre = `previo_restauracion_${sello}.db`;
  for (let i = 2; fs.existsSync(path.join(carpeta, nombre)); i++) nombre = `previo_restauracion_${sello}_${i}.db`;
  const temporal = path.join(carpeta, `.${nombre}.tmp`);
  borrar(temporal);
  await getDb().backup(temporal);
  if (fs.statSync(temporal).size <= 0) throw new Error('el archivo quedó vacío');
  fs.renameSync(temporal, path.join(carpeta, nombre));
}

function reiniciar(): void {
  if (process.env.VITE_DEV_SERVER_URL) {
    app.exit(CODIGO_REINICIO);
    return;
  }
  // Se suelta el candado antes de relanzar para que la instancia nueva no se tome por duplicada
  app.releaseSingleInstanceLock();
  app.relaunch();
  app.exit(0);
}

async function restaurar(origen: string): Promise<void> {
  const rutaBd = rutaBaseDatos();
  const temporal = `${rutaBd}.restauracion.tmp`;
  prepararCandidato(origen, temporal);
  try {
    // El respaldo puede traer contadores y cursor de sincronizacion atrasados: se marca una epoca nueva. La identidad
    // de esta PC (terminal.json) vive fuera de la base y no se toca, asi un respaldo de otra caja nunca la cambia.
    rotarEpocaEnArchivo(temporal);
  } catch (error) {
    borrar(temporal);
    registrarError('No se pudo marcar la epoca de sincronizacion al restaurar', error);
    throw new ErrorNegocio('No se pudo preparar el respaldo para restaurarlo. No se restauró nada.');
  }
  try {
    await respaldoDeEmergencia();
  } catch (error) {
    borrar(temporal);
    registrarError('No se pudo guardar la copia previa a restaurar', error);
    throw new ErrorNegocio('No se pudo guardar la copia de seguridad del estado actual. No se restauró nada.');
  }

  omitirRespaldoSalida = true;
  // A partir de aqui la base queda cerrada: pase lo que pase hay que reiniciar
  try {
    closeDatabase();
    // Un -wal / -shm de la base anterior corromperia la restaurada
    for (const sufijo of ['-wal', '-shm', '-journal']) fs.rmSync(rutaBd + sufijo, { force: true });
    fs.renameSync(temporal, rutaBd);
  } catch (error) {
    registrarError('No se pudo reemplazar la base al restaurar', error);
    dialog.showErrorBox('PePOS', 'No se pudo restaurar el respaldo. PePOS se reiniciará con la base de datos anterior.');
  }
  reiniciar();
}

export function restaurarRespaldo(origen: string): Promise<void> {
  if (restaurando) return Promise.reject(new ErrorNegocio('Ya hay una restauración en curso'));
  restaurando = true;
  // En la misma cola que los respaldos: no se cierra la base con una copia a medias
  const siguiente = cola.then(() => restaurar(origen)).finally(() => (restaurando = false));
  cola = siguiente.catch(() => undefined);
  return siguiente;
}
