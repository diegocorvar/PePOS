// =====================================================================
// Respaldos de la base de datos: un archivo por dia (respaldo_DDMMAA.db, con
// la fecha LOCAL), retencion de los 7 mas recientes y respaldo al cerrar.
// =====================================================================
import { app, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { closeDatabase, getDb, hayBaseAbierta } from '../db/connection';
import { ErrorNegocio } from '../db/repositories/comun';
import type { ListadoRespaldos, Respaldo, RespaldoCreado } from '../../src/types/pos';

const PATRON = /^respaldo_(\d{2})(\d{2})(\d{2})\.db$/;
const CONSERVAR = 7;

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
function registrarError(contexto: string, error: unknown): void {
  const mensaje = error instanceof Error ? error.message : String(error);
  console.error(`[respaldo] ${contexto}: ${mensaje}`);
  try {
    fs.appendFileSync(path.join(asegurarCarpeta(), 'errores.log'), `${new Date().toISOString()} ${contexto}: ${mensaje}\n`);
  } catch {
    // sin disco o sin permisos: no hay donde anotarlo
  }
}

/** Copia en caliente a un .tmp y, solo si quedo completa, la renombra sobre el respaldo del dia. */
async function respaldar(): Promise<RespaldoCreado> {
  let temporal = '';
  try {
    const carpeta = asegurarCarpeta();
    const nombre = nombreRespaldo(new Date());
    const ruta = path.join(carpeta, nombre);
    temporal = path.join(carpeta, `.${nombre}.tmp`);
    borrar(temporal);
    await getDb().backup(temporal);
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

export function crearRespaldo(): Promise<RespaldoCreado> {
  const siguiente = cola.then(respaldar);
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

/**
 * Al cerrar (Salir, Alt+F4 o la ventana) respalda antes de terminar. El cierre
 * se detiene hasta que acaba; un fallo se registra y no impide salir.
 */
export function respaldarAlSalir(): void {
  let respaldoSalidaListo = false;
  let enCurso = false;

  app.on('before-quit', (evento) => {
    if (respaldoSalidaListo || !hayBaseAbierta()) return;
    evento.preventDefault();
    if (enCurso) return;
    enCurso = true;
    void crearRespaldo()
      .catch(() => undefined) // ya quedo registrado
      .finally(() => {
        try {
          closeDatabase();
        } catch (error) {
          registrarError('No se pudo cerrar la base', error);
        }
        respaldoSalidaListo = true;
        app.quit();
      });
  });
}
