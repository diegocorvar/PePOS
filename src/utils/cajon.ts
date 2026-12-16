// Apertura manual del cajon: la misma para el boton de Ventas y el atajo configurable.
import { mensajeError } from './ui';

export interface AvisoCajon {
  tipo: 'aviso' | 'error';
  texto: string;
}

/** Null si el pulso se envio; si no, el aviso que hay que mostrar. */
export async function abrirCajonManual(permitido: boolean): Promise<AvisoCajon | null> {
  if (!permitido) return { tipo: 'aviso', texto: 'No tienes permiso para abrir el cajón.' };
  try {
    await window.posAPI.caja.abrirCajon();
    return null;
  } catch (e) {
    return { tipo: 'error', texto: mensajeError(e) };
  }
}
