// Registro de handlers IPC con:
//  - verificacion del frame emisor (solo la UI propia puede invocar),
//  - respuesta uniforme {ok, data | error} (ipcRenderer.invoke desfigura los
//    mensajes de excepcion; asi el cajero ve el texto original),
//  - validadores de argumentos (el renderer se trata como no confiable).
import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { notificarCambioSync } from '../sync/servicio';

export type Respuesta<T> = { ok: true; data: T } | { ok: false; error: string };

let origenPermitido: (url: string) => boolean = () => false;

export function configurarOrigen(fn: (url: string) => boolean): void {
  origenPermitido = fn;
}

export function manejar<A extends unknown[], R>(canal: string, fn: (...args: A) => R | Promise<R>): void {
  ipcMain.handle(canal, async (evento: IpcMainInvokeEvent, ...args: unknown[]): Promise<Respuesta<R>> => {
    const url = evento.senderFrame?.url ?? '';
    if (!origenPermitido(url)) {
      return { ok: false, error: 'Origen no autorizado' };
    }
    try {
      const data = await fn(...(args as A));
      // Cualquier operacion exitosa puede haber dejado algo en la cola: el motor empuja unos segundos despues
      // (una sola vez por rafaga; con la cola vacia no hace nada ni toca la red)
      if (!canal.startsWith('sync:')) notificarCambioSync();
      return { ok: true, data };
    } catch (error) {
      const mensaje = error instanceof Error ? error.message : String(error);
      if (!(error instanceof Error) || error.name !== 'ErrorNegocio') {
        console.error(`[IPC ${canal}]`, error);
      }
      return { ok: false, error: mensaje };
    }
  });
}

// ---------------------------------------------------------------------
// Validadores
// ---------------------------------------------------------------------
export function entero(v: unknown, campo: string): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) throw new Error(`${campo}: se esperaba un entero`);
  return v;
}

export function enteroONulo(v: unknown, campo: string): number | null {
  return v === null || v === undefined ? null : entero(v, campo);
}

export function numero(v: unknown, campo: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${campo}: se esperaba un numero`);
  return v;
}

export function texto(v: unknown, campo: string, max = 500): string {
  if (typeof v !== 'string') throw new Error(`${campo}: se esperaba texto`);
  if (v.length > max) throw new Error(`${campo}: texto demasiado largo`);
  return v;
}

export function objeto<T>(v: unknown, campo: string): T {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error(`${campo}: se esperaba un objeto`);
  return v as T;
}
