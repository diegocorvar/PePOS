// =====================================================================
// Coordinador de cierre: todas las vias normales de salida (Cerrar PePOS,
// Alt+F4, cerrar la ventana, app.quit) pasan por aqui. La ventana sigue a la
// vista con la pantalla de respaldo hasta que la copia termina de verdad y,
// como minimo, MINIMO_MS.
//
// No pasan por aqui: la segunda instancia (no llega a registrarlo) y la
// restauracion (reinicia con app.exit y omite el respaldo).
// =====================================================================
import { app, type BrowserWindow, type WebContents } from 'electron';
import { CANAL } from '../canales';
import { closeDatabase, hayBaseAbierta } from '../db/connection';
import { detenerSync } from './sync/servicio';
import { crearRespaldo, nombreRespaldoDeHoy, omiteRespaldoDeSalida, registrarError, restauracionEnCurso } from './backups';

/** Lo minimo que la pantalla de respaldo permanece a la vista */
const MINIMO_MS = 3000;
/** El exito no se anuncia antes, aunque la copia ya este lista */
const RESULTADO_DESDE_MS = 2500;
const EXITO_VISIBLE_MS = 600;
const ERROR_VISIBLE_MS = 3000;
/** Si el renderer no confirma que ya pinto la pantalla, se cuenta desde aqui */
const ESPERA_PANTALLA_MS = 700;
const INTERVALO_PROGRESO_MS = 150;

let ventana: BrowserWindow | null = null;
let cierreEnCurso = false;
let cierreConfirmado = false;
let alPintarPantalla: () => void = () => undefined;

export function hayCierreEnCurso(): boolean {
  return cierreEnCurso;
}

/** El renderer avisa que la pantalla de respaldo ya esta a la vista. */
export function pantallaDeCierrePintada(): void {
  alPintarPantalla();
}

function requiereRespaldo(): boolean {
  return hayBaseAbierta() && !omiteRespaldoDeSalida();
}

/** Detiene el cierre pedido por Electron y lo sustituye por el cierre con respaldo. */
function interceptar(evento: { preventDefault(): void }): void {
  if (cierreConfirmado || !requiereRespaldo()) return;
  evento.preventDefault();
  iniciarCierreConRespaldo();
}

export function iniciarCierreConRespaldo(): void {
  // Repetir Alt+F4 o "Cerrar PePOS" no duplica ni interrumpe el respaldo
  if (cierreEnCurso) return;
  if (cierreConfirmado || !requiereRespaldo()) {
    app.quit();
    return;
  }
  // La restauracion ya termina reiniciando el programa
  if (restauracionEnCurso()) return;
  cierreEnCurso = true;
  detenerSync(); // cancela cualquier envio en vuelo: cerrar nunca espera a la red; lo pendiente queda en la cola
  void cerrarConRespaldo();
}

export function registrarCierre(): void {
  // Red de seguridad: app.quit() desde cualquier parte, sin pasar por 'close'
  app.on('before-quit', interceptar);
}

export function vigilarCierre(nueva: BrowserWindow): void {
  ventana = nueva;
  nueva.on('close', interceptar);
}

/** Hay pantalla que mostrar: la ventana esta a la vista y su pagina, viva. */
function hayPantalla(wc: WebContents | null): boolean {
  return wc !== null && ventana !== null && ventana.isVisible() && !ventana.isMinimized() && !wc.isLoading() && !wc.isCrashed();
}

const hasta = (instante: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, instante - performance.now())));

async function cerrarConRespaldo(): Promise<void> {
  try {
    const wc = ventana && !ventana.isDestroyed() ? ventana.webContents : null;
    const enviar = (canal: string, datos: unknown) => {
      if (wc && !wc.isDestroyed()) wc.send(canal, datos);
    };
    const conPantalla = hayPantalla(wc);

    const pintada = new Promise<number>((resolver) => {
      alPintarPantalla = () => resolver(performance.now());
      if (conPantalla) setTimeout(alPintarPantalla, ESPERA_PANTALLA_MS);
    });
    let archivo = nombreRespaldoDeHoy();
    // Tambien sin pantalla: si la ventana se restaura a media copia, queda bloqueada
    enviar(CANAL.cierreIniciado, { archivo });

    let ultimoEnvio = 0;
    let ok = true;
    try {
      const creado = await crearRespaldo((porcentaje) => {
        const ahora = performance.now();
        if (ahora - ultimoEnvio < INTERVALO_PROGRESO_MS) return;
        ultimoEnvio = ahora;
        enviar(CANAL.cierreProgreso, { porcentaje });
      });
      archivo = creado.nombre;
      enviar(CANAL.cierreProgreso, { porcentaje: 100 });
    } catch {
      ok = false; // ya quedo en respaldos/errores.log
    }

    if (!conPantalla) return;
    const desde = await pintada;
    if (ok) await hasta(desde + RESULTADO_DESDE_MS);
    enviar(CANAL.cierreTerminado, { ok, archivo });
    const anunciado = performance.now();
    await hasta(Math.max(desde + MINIMO_MS, anunciado + (ok ? EXITO_VISIBLE_MS : ERROR_VISIBLE_MS)));
  } catch (error) {
    registrarError('Fallo durante el cierre', error);
  } finally {
    cierreConfirmado = true;
    try {
      closeDatabase();
    } catch (error) {
      registrarError('No se pudo cerrar la base', error);
    }
    app.quit();
  }
}
