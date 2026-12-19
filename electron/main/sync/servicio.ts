// =====================================================================
// Cableado del motor de subida con Electron: carpeta userData, safeStorage, estado de red y base de datos.
// Un solo servicio por proceso. La logica vive en motor.ts / authSync.ts (probadas sin Electron).
// =====================================================================
import { app, net } from 'electron';
import { getDb } from '../../db/connection';
import { identidadActual } from '../../db/identidad';
import { guardarConfigSync, leerConfigSync, CONFIG_SYNC_VACIA, type ConfigSync } from '../configSync';
import type { EntornoSync } from '../terminal';
import { SesionSync } from './authSync';
import { crearAlmacenArchivo, rutaSesion } from './almacenSesion';
import { cifradoElectron } from './cifradoElectron';
import { CANAL } from '../../canales';
import { ventanaPrincipal } from '../ventanaPrincipal';
import { MotorSync, type DatosActualizados, type EstadoSync, type UsoNube } from './motor';
import { evaluarRotacion, marcarCobro } from '../rotacionTurno';

let config: ConfigSync = { ...CONFIG_SYNC_VACIA };
let errorConfig: string | null = null;
let sesion: SesionSync | null = null;
let motor: MotorSync | null = null;

function recargarConfig(): void {
  try {
    config = leerConfigSync(app.getPath('userData'));
    errorConfig = null;
  } catch (error) {
    // Un sync.json invalido (o con una llave de servicio) deja la nube apagada, nunca la caja
    config = { ...CONFIG_SYNC_VACIA };
    errorConfig = `sync.json invalido: ${error instanceof Error ? error.message : String(error)}`;
  }
}

function construirSesion(): SesionSync {
  return new SesionSync({
    config: () => config,
    almacen: crearAlmacenArchivo(rutaSesion(app.getPath('userData')), cifradoElectron),
    terminalLocal: () => identidadActual()?.terminalId ?? null,
  });
}

/** `sync_pull` cambio datos: la ventana principal recarga en segundo plano lo que le toque (sin interrumpir el cobro). */
function avisarDatosActualizados(info: DatosActualizados): void {
  // Corte compartido: un corte de otra caja (turnos) o un cambio de grupo (ajustes) puede rotar el turno propio
  if (info.categorias.includes('caja') || info.categorias.includes('ajustes')) evaluarRotacion();
  const ventana = ventanaPrincipal();
  if (!ventana || ventana.isDestroyed()) return;
  ventana.webContents.send(CANAL.syncDatosActualizados, info);
}

/** Arranca el motor (despues de abrir la base y cargar la identidad de la terminal). */
export function iniciarSync(): void {
  if (motor) return;
  recargarConfig();
  sesion = construirSesion();
  motor = new MotorSync({
    db: getDb,
    config: () => config,
    sesion: () => sesion,
    identidad: identidadActual,
    enLinea: () => net.isOnline(),
    alActualizarDatos: avisarDatosActualizados,
  });
  motor.iniciar();
}

/** Cierre de PePOS: cancela lo que viaja, sin esperar a la red. Lo pendiente queda en la cola de pos.db. */
export function detenerSync(): void {
  motor?.detener();
}

export function notificarCambioSync(): void {
  motor?.notificarCambio();
}

export function pausarSyncPorCobro(abierto: boolean): void {
  motor?.pausarPorCobro(abierto);
  marcarCobro(abierto);
}

function requerirMotor(): MotorSync {
  if (!motor) throw new Error('La sincronizacion no esta iniciada');
  return motor;
}

export function estadoSync(): EstadoSync & { errorConfig: string | null } {
  return { ...requerirMotor().estado(), errorConfig };
}

export interface EntradaConfigSync {
  habilitado: boolean;
  entorno: EntornoSync;
  url: string;
  publishableKey: string;
  correo: string;
}

/** Guarda sync.json (validado: https, sin llaves de servicio). Cambiar de cuenta o proyecto cierra la sesion anterior. */
export function guardarConfiguracionSync(e: EntradaConfigSync): EstadoSync {
  const anterior = config;
  const nueva = guardarConfigSync(app.getPath('userData'), {
    habilitado: e.habilitado,
    entorno: e.entorno,
    url: e.url,
    // Llave vacia = conservar la que ya esta guardada (la interfaz no la vuelve a mostrar)
    publishable_key: e.publishableKey || (e.url === anterior.url ? anterior.publishable_key : ''),
    correo: e.correo,
  });
  config = nueva;
  errorConfig = null;
  if (anterior.url !== nueva.url || anterior.correo !== nueva.correo || anterior.publishable_key !== nueva.publishable_key) {
    sesion?.cerrar();
    requerirMotor().reiniciarSesion();
  }
  return requerirMotor().estado();
}

/** Inicia sesion con la cuenta de la terminal. La contrasena solo se usa aqui y no se guarda. */
export async function conectarSync(password: string): Promise<EstadoSync> {
  const m = requerirMotor();
  if (!sesion) throw new Error('La sincronizacion no esta iniciada');
  await sesion.iniciar(config.correo, password);
  m.reiniciarSesion();
  await m.consultarUso();
  void m.sincronizarAhora();
  return m.estado();
}

export function cerrarSesionSync(): EstadoSync {
  sesion?.cerrar();
  const m = requerirMotor();
  m.reiniciarSesion();
  return m.estado();
}

export async function sincronizarAhoraSync(): Promise<EstadoSync> {
  const m = requerirMotor();
  await m.sincronizarAhora();
  return m.estado();
}

export async function consultarUsoSync(): Promise<UsoNube | null> {
  return requerirMotor().consultarUso();
}

export function marcarConflictoSync(id: number): EstadoSync {
  const m = requerirMotor();
  m.marcarConflictoRevisado(id);
  return m.estado();
}

export function descartarAvisoSync(): void {
  requerirMotor().descartarAviso();
}
