// Entradas, salidas y pagos a proveedor mueven efectivo: al registrarlos se abre el cajon.
// El movimiento se confirma primero; el cajon es un efecto posterior que nunca lo revierte.
import { ajustesCajon } from './cajon';
import { abrirCajon } from './impresion';
import { registrarMovimientoCaja } from '../db/repositories/turnos';

/**
 * Registra el movimiento (lanza si no es valido, sin tocar el cajon) y despues abre el cajon.
 * No depende del modo de apertura al vender ni pide `caja.abrir_cajon`: es parte del movimiento.
 * Devuelve el motivo si el cajon no se pudo abrir; null si abrio o no hay cajon.
 */
export async function registrarMovimientoConCajon(...movimiento: Parameters<typeof registrarMovimientoCaja>): Promise<string | null> {
  registrarMovimientoCaja(...movimiento);
  try {
    if (ajustesCajon().modelo === 'ninguno') {
      console.info('[cajon] movimiento registrado sin cajón configurado');
      return null;
    }
    await abrirCajon();
    return null;
  } catch (error) {
    console.error('[cajon] el movimiento quedó registrado, pero el cajón no abrió', error);
    return error instanceof Error ? error.message : String(error);
  }
}
